import { HttpResponse, delay, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { weatherProviderConfiguration } from '@/bootstrap/configuration/WeatherProviderConfiguration';
import type { WeatherProviderConfiguration } from '@/bootstrap/configuration/WeatherProviderConfiguration';
import { OpenMeteoWeatherForecastGateway } from '@/infrastructure/weather/OpenMeteoWeatherForecastGateway';
import { createTestServices } from '@test/helpers/createTestServices';
import { mswServer } from '@test/setup/mswServer';

const currentFields =
  'temperature_2m,apparent_temperature,precipitation,rain,showers,snowfall,weather_code,cloud_cover,visibility,wind_speed_10m,wind_gusts_10m,is_day';
const hourlyFields =
  'temperature_2m,apparent_temperature,precipitation,rain,showers,snowfall,precipitation_type,weather_code,cloud_cover,visibility,wind_speed_10m,wind_gusts_10m,is_day';

function responseFixture(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const time = Array.from({ length: 192 }, (_, index) => {
    const day = 18 + Math.floor(index / 24);
    const hour = index % 24;
    return `2026-07-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00`;
  });
  const numbers = (value: number) => time.map(() => value);
  return {
    latitude: 40.71,
    longitude: -74.01,
    elevation: 1_234.4,
    utc_offset_seconds: -14_400,
    timezone: 'America/New_York',
    timezone_abbreviation: 'GMT-4',
    current_units: {
      time: 'iso8601',
      temperature_2m: '°C',
      apparent_temperature: '°C',
      precipitation: 'mm',
      rain: 'mm',
      showers: 'mm',
      snowfall: 'cm',
      weather_code: 'wmo code',
      cloud_cover: '%',
      visibility: 'm',
      wind_speed_10m: 'm/s',
      wind_gusts_10m: 'm/s',
      is_day: '',
    },
    current: {
      time: time[0],
      interval: 900,
      temperature_2m: 21.5,
      apparent_temperature: 20.1,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 2,
      cloud_cover: 35,
      visibility: 18_000,
      wind_speed_10m: 12.3,
      wind_gusts_10m: 20.4,
      is_day: 1,
    },
    hourly_units: {
      time: 'iso8601',
      temperature_2m: '°C',
      apparent_temperature: '°C',
      precipitation: 'mm',
      rain: 'mm',
      showers: 'mm',
      snowfall: 'cm',
      precipitation_type: '',
      weather_code: 'wmo code',
      cloud_cover: '%',
      visibility: 'm',
      wind_speed_10m: 'm/s',
      wind_gusts_10m: 'm/s',
      is_day: '',
    },
    hourly: {
      time,
      temperature_2m: numbers(20),
      apparent_temperature: numbers(19),
      precipitation: numbers(0.2),
      rain: numbers(0.2),
      showers: numbers(0),
      snowfall: numbers(0),
      precipitation_type: time.map(() => null),
      weather_code: numbers(2),
      cloud_cover: numbers(35),
      visibility: numbers(18_000),
      wind_speed_10m: numbers(12),
      wind_gusts_10m: numbers(20),
      is_day: time.map((_, index) => (index % 24 >= 6 && index % 24 < 20 ? 1 : 0)),
    },
    ...overrides,
  };
}

function createGateway(
  configuration: WeatherProviderConfiguration = weatherProviderConfiguration,
) {
  const services = createTestServices();
  return {
    services,
    gateway: new OpenMeteoWeatherForecastGateway(
      services.httpClient,
      configuration,
      services.clock,
      services.idGenerator,
    ),
  };
}

function installMetadata(timestamp = 1_752_796_800) {
  const handler = vi.fn(() =>
    HttpResponse.json({ last_run_initialisation_time: timestamp }),
  );
  mswServer.use(
    http.get(weatherProviderConfiguration.models.ecmwf_ifs.metadataUrl, handler),
  );
  return handler;
}

describe('OpenMeteoWeatherForecastGateway', () => {
  it('sends the exact point-model query and normalizes local forecast rows', async () => {
    const requestUrl = vi.fn<(url: URL) => void>();
    mswServer.use(
      http.get(weatherProviderConfiguration.forecastUrl, ({ request }) => {
        requestUrl(new URL(request.url));
        return HttpResponse.json(responseFixture());
      }),
    );
    const metadata = installMetadata();
    const { services, gateway } = createGateway();

    const result = await gateway.fetch(
      {
        coordinate: { longitude: -74.006, latitude: 40.7128 },
        elevationMeters: 1_234.4,
        model: 'ecmwf_ifs',
      },
      new AbortController().signal,
    );

    const url = requestUrl.mock.calls[0]?.[0];
    expect(url).toBeDefined();
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      latitude: '40.71280',
      longitude: '-74.00600',
      models: 'ecmwf_ifs',
      timezone: 'auto',
      forecast_days: '8',
      timeformat: 'iso8601',
      temperature_unit: 'celsius',
      wind_speed_unit: 'ms',
      precipitation_unit: 'mm',
      current: currentFields,
      hourly: hourlyFields,
      elevation: '1234.4',
    });
    expect(url?.searchParams.has('daily')).toBe(false);
    expect(url?.searchParams.has('precipitation_probability')).toBe(false);
    expect(url?.searchParams.toString()).not.toContain('America%2FNew_York');
    expect(url?.searchParams.get('current')).not.toContain('wind_direction_10m');
    expect(url?.searchParams.get('hourly')).not.toContain('wind_direction_10m');
    expect(result).toMatchObject({
      requestedCoordinate: { longitude: -74.006, latitude: 40.7128 },
      resolvedCoordinate: { longitude: -74.01, latitude: 40.71 },
      elevationMeters: 1_234.4,
      timezone: 'America/New_York',
      timezoneAbbreviation: 'GMT-4',
      utcOffsetSeconds: -14_400,
      model: 'ecmwf_ifs',
      modelRunAt: '2025-07-18T00:00:00.000Z',
      current: { temperatureCelsius: 21.5, isDay: true },
    });
    expect(result.hourly).toHaveLength(192);
    expect(result.hourly[0]).toMatchObject({
      time: '2026-07-18T00:00',
      temperatureCelsius: 20,
      precipitationType: 1,
      isDay: false,
    });

    await gateway.fetch(
      {
        coordinate: { longitude: -74.006, latitude: 40.7128 },
        elevationMeters: null,
        model: 'ecmwf_ifs',
      },
      new AbortController().signal,
    );
    expect(metadata).toHaveBeenCalledOnce();
    services.dispose();
  });

  it('omits elevation when local terrain is unavailable', async () => {
    const elevation = vi.fn<(value: string | null) => void>();
    mswServer.use(
      http.get(weatherProviderConfiguration.forecastUrl, ({ request }) => {
        elevation(new URL(request.url).searchParams.get('elevation'));
        return HttpResponse.json(responseFixture());
      }),
    );
    installMetadata();
    const { services, gateway } = createGateway();

    await gateway.fetch(
      {
        coordinate: { longitude: -74.006, latitude: 40.7128 },
        elevationMeters: null,
        model: 'ecmwf_ifs',
      },
      new AbortController().signal,
    );

    expect(elevation).toHaveBeenCalledWith(null);
    services.dispose();
  });

  it('keeps a valid forecast when model metadata fails and does not cache failure', async () => {
    mswServer.use(
      http.get(weatherProviderConfiguration.forecastUrl, () =>
        HttpResponse.json(responseFixture()),
      ),
    );
    const metadata = vi.fn(() => HttpResponse.json({ malformed: true }));
    mswServer.use(
      http.get(weatherProviderConfiguration.models.ecmwf_ifs.metadataUrl, metadata),
    );
    const { services, gateway } = createGateway();
    const input = {
      coordinate: { longitude: -74.006, latitude: 40.7128 },
      elevationMeters: null,
      model: 'ecmwf_ifs' as const,
    };

    await expect(
      gateway.fetch(input, new AbortController().signal),
    ).resolves.toMatchObject({ modelRunAt: null });
    await gateway.fetch(input, new AbortController().signal);

    expect(metadata).toHaveBeenCalledTimes(2);
    services.dispose();
  });

  const fastRetryConfiguration = {
    ...weatherProviderConfiguration,
    requestRetryBaseDelayMs: 1,
  };
  const pointInput = {
    coordinate: { longitude: -74.006, latitude: 40.7128 },
    elevationMeters: null,
    model: 'ecmwf_ifs' as const,
  };

  it.each([429, 500, 503])(
    'recovers after transient HTTP %i responses',
    async (status) => {
      const forecast = vi
        .fn<() => Response>()
        .mockReturnValueOnce(HttpResponse.json({}, { status }))
        .mockReturnValueOnce(HttpResponse.json({}, { status }))
        .mockReturnValue(HttpResponse.json(responseFixture()));
      mswServer.use(http.get(weatherProviderConfiguration.forecastUrl, forecast));
      installMetadata();
      const { services, gateway } = createGateway(fastRetryConfiguration);

      await expect(
        gateway.fetch(pointInput, new AbortController().signal),
      ).resolves.toMatchObject({ timezone: 'America/New_York' });

      expect(forecast).toHaveBeenCalledTimes(3);
      services.dispose();
    },
  );

  it('waits for the provider Retry-After before retrying a rate limit', async () => {
    const forecast = vi
      .fn<() => Response>()
      .mockReturnValueOnce(
        HttpResponse.json({}, { status: 429, headers: { 'Retry-After': '0.05' } }),
      )
      .mockReturnValue(HttpResponse.json(responseFixture()));
    mswServer.use(http.get(weatherProviderConfiguration.forecastUrl, forecast));
    installMetadata();
    const { services, gateway } = createGateway(fastRetryConfiguration);
    const startedAt = performance.now();

    await gateway.fetch(pointInput, new AbortController().signal);

    expect(forecast).toHaveBeenCalledTimes(2);
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(45);
    services.dispose();
  });

  it.each([
    {
      name: 'rate limit',
      response: () => HttpResponse.json({}, { status: 429 }),
      code: 'provider-rate-limited',
      attempts: fastRetryConfiguration.requestRetryLimit + 1,
    },
    {
      name: 'server failure',
      response: () => HttpResponse.json({}, { status: 503 }),
      code: 'provider-unavailable',
      attempts: fastRetryConfiguration.requestRetryLimit + 1,
    },
    {
      name: 'client error',
      response: () => HttpResponse.json({}, { status: 400 }),
      code: 'invalid-request',
      attempts: 1,
    },
    {
      name: 'network failure',
      response: () => HttpResponse.error(),
      code: 'provider-unavailable',
      attempts: 1,
    },
  ])('maps $name after $attempts attempt(s)', async ({ response, code, attempts }) => {
    const forecast = vi.fn(response);
    mswServer.use(http.get(weatherProviderConfiguration.forecastUrl, forecast));
    installMetadata();
    const { services, gateway } = createGateway(fastRetryConfiguration);

    await expect(
      gateway.fetch(pointInput, new AbortController().signal),
    ).rejects.toMatchObject({ code });

    expect(forecast).toHaveBeenCalledTimes(attempts);
    services.dispose();
  });

  it('does not retry after the caller aborts a failed attempt', async () => {
    const controller = new AbortController();
    const forecast = vi.fn(() => {
      queueMicrotask(() => {
        controller.abort();
      });
      return HttpResponse.json({}, { status: 503 });
    });
    mswServer.use(http.get(weatherProviderConfiguration.forecastUrl, forecast));
    installMetadata();
    const { services, gateway } = createGateway();

    await expect(gateway.fetch(pointInput, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });

    expect(forecast).toHaveBeenCalledOnce();
    services.dispose();
  });

  it('maps provider timeout and preserves caller abort', async () => {
    // A real MSW delay is required to exercise Ky's platform timeout boundary.
    mswServer.use(
      http.get(weatherProviderConfiguration.forecastUrl, async () => {
        await delay(100);
        return HttpResponse.json(responseFixture());
      }),
    );
    installMetadata();
    const timeoutConfiguration = {
      ...weatherProviderConfiguration,
      requestTimeoutMs: 5,
    };
    const timeoutGateway = createGateway(timeoutConfiguration);

    await expect(
      timeoutGateway.gateway.fetch(
        {
          coordinate: { longitude: -74.006, latitude: 40.7128 },
          elevationMeters: null,
          model: 'ecmwf_ifs',
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'provider-timeout' });
    timeoutGateway.services.dispose();

    const abortGateway = createGateway();
    const controller = new AbortController();
    controller.abort();
    await expect(
      abortGateway.gateway.fetch(
        {
          coordinate: { longitude: -74.006, latitude: 40.7128 },
          elevationMeters: null,
          model: 'ecmwf_ifs',
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    abortGateway.services.dispose();
  });

  it.each([
    {
      name: 'mismatched arrays',
      mutate: () => {
        const response = responseFixture();
        const hourly = response.hourly as Record<string, unknown[]>;
        hourly.temperature_2m = hourly.temperature_2m?.slice(1) ?? [];
        return response;
      },
    },
    {
      name: 'malformed units',
      mutate: () => {
        const response = responseFixture();
        (response.hourly_units as Record<string, unknown>).temperature_2m = '°F';
        return response;
      },
    },
    {
      name: 'unsupported time zone',
      mutate: () => responseFixture({ timezone: 'Not/A_Zone' }),
    },
    {
      name: 'malformed local timestamp',
      mutate: () => {
        const response = responseFixture();
        const hourly = response.hourly as Record<string, unknown[]>;
        const times = [...(hourly.time ?? [])];
        times[0] = '2026-07-18T99:00';
        hourly.time = times;
        return response;
      },
    },
  ])('rejects $name as an invalid response', async ({ mutate }) => {
    mswServer.use(
      http.get(weatherProviderConfiguration.forecastUrl, () =>
        HttpResponse.json(mutate()),
      ),
    );
    installMetadata();
    const { services, gateway } = createGateway();

    await expect(
      gateway.fetch(
        {
          coordinate: { longitude: -74.006, latitude: 40.7128 },
          elevationMeters: null,
          model: 'ecmwf_ifs',
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    services.dispose();
  });

  describe('snow history', () => {
    /** One location's hourly cell values; null marks hours outside the model's range. */
    function snowLocation(elevation: number, temperatures: readonly (number | null)[]) {
      const time = temperatures.map(
        (_, index) => `2026-12-01T${String(index).padStart(2, '0')}:00`,
      );
      return {
        latitude: 41.84,
        longitude: 43.33,
        elevation,
        timezone: 'Asia/Tbilisi',
        hourly_units: {
          time: 'iso8601',
          temperature_2m: '°C',
          precipitation: 'mm',
          relative_humidity_2m: '%',
          direct_radiation: 'W/m²',
          diffuse_radiation: 'W/m²',
        },
        hourly: {
          time,
          temperature_2m: temperatures,
          precipitation: temperatures.map((value) => (value === null ? null : 1.5)),
          relative_humidity_2m: temperatures.map((): number | null => 90),
          direct_radiation: temperatures.map((_, i): number | null => (i ? 180 : 0)),
          diffuse_radiation: temperatures.map((_, i): number | null => (i ? 40 : 0)),
        },
      };
    }

    it.each(['icon_eu', 'ecmwf_ifs'] as const)(
      'requests raw %s cells and preserves each covered run',
      async (model) => {
        const requestUrl = vi.fn<(url: URL) => void>();
        mswServer.use(
          http.get(
            weatherProviderConfiguration.historicalForecastUrl,
            ({ request }) => {
              requestUrl(new URL(request.url));
              return HttpResponse.json([
                snowLocation(1_260, [-2, -3, -4, -5]),
                // ICON-EU-like: no archive at first, then its forecast ends.
                snowLocation(1_576, [null, -1, -2, null]),
              ]);
            },
          ),
        );
        const { services, gateway } = createGateway();

        const result = await gateway.fetchSnowForcing(
          {
            coordinates: [
              { longitude: 43.332_88, latitude: 41.836_31 },
              { longitude: 43.29, latitude: 41.82 },
            ],
            model,
            startDate: '2026-09-01',
            endDate: '2026-12-17',
          },
          new AbortController().signal,
        );

        expect(
          Object.fromEntries(requestUrl.mock.calls[0]?.[0].searchParams ?? []),
        ).toEqual({
          latitude: '41.83631,41.82000',
          longitude: '43.33288,43.29000',
          elevation: 'nan,nan',
          cell_selection: 'nearest',
          models: model,
          start_date: '2026-09-01',
          end_date: '2026-12-17',
          timezone: 'auto',
          timeformat: 'iso8601',
          temperature_unit: 'celsius',
          precipitation_unit: 'mm',
          hourly:
            'temperature_2m,precipitation,relative_humidity_2m,direct_radiation,diffuse_radiation',
        });
        expect(result.map((series) => series.cellElevationMeters)).toEqual([
          1_260, 1_576,
        ]);
        expect(result[0]?.hours).toHaveLength(4);
        expect(result[0]?.hours[0]).toEqual({
          time: '2026-12-01T00:00',
          temperatureCelsius: -2,
          precipitationMm: 1.5,
          relativeHumidityPercent: 90,
          shortwaveRadiationWattsPerSquareMeter: 0,
        });
        expect(result[0]?.hours[2]?.shortwaveRadiationWattsPerSquareMeter).toBe(220);
        expect(result[1]?.hours.map((hour) => hour.time)).toEqual([
          '2026-12-01T01:00',
          '2026-12-01T02:00',
        ]);
        services.dispose();
      },
    );

    const singleCell = {
      coordinates: [{ longitude: 43.3, latitude: 41.8 }],
      model: 'ecmwf_ifs',
      startDate: '2026-09-01',
      endDate: '2026-12-17',
    } as const;

    const gridInput = {
      coordinate: singleCell.coordinates[0],
      startDate: '2026-12-01',
      endDate: '2026-12-02',
    };

    it('fetches only raw IFS depth and keeps zero and later readings across gaps', async () => {
      const requestUrl = vi.fn<(url: URL) => void>();
      mswServer.use(
        http.get(weatherProviderConfiguration.historicalForecastUrl, ({ request }) => {
          requestUrl(new URL(request.url));
          return HttpResponse.json({
            elevation: 1_534,
            hourly_units: { time: 'iso8601', snow_depth: 'm' },
            hourly: {
              time: ['2026-12-01T23:00', '2026-12-02T00:00', '2026-12-02T01:00'],
              snow_depth: [0, null, 0.125],
            },
          });
        }),
      );
      const { services, gateway } = createGateway();

      const { cellElevationMeters, depthsCm } = await gateway.fetchSnowGrid(
        gridInput,
        new AbortController().signal,
      );

      expect(
        Object.fromEntries(requestUrl.mock.calls[0]?.[0].searchParams ?? []),
      ).toEqual({
        latitude: '41.80000',
        longitude: '43.30000',
        elevation: 'nan',
        cell_selection: 'nearest',
        models: 'ecmwf_ifs',
        start_date: '2026-12-01',
        end_date: '2026-12-02',
        timezone: 'auto',
        timeformat: 'iso8601',
        hourly: 'snow_depth',
      });
      expect(cellElevationMeters).toBe(1_534);
      expect([...depthsCm]).toEqual([
        ['2026-12-01T23:00', 0],
        ['2026-12-02T01:00', 12.5],
      ]);
      services.dispose();
    });

    it.each([
      { unit: 'cm', time: '2026-12-01T00:00', depths: [10] },
      { unit: 'm', time: '2026-12-01T00:00', depths: [] },
      { unit: 'm', time: '2026-12-01T00:00', depths: [-1] },
      { unit: 'm', time: '2026-12-01T99:00', depths: [1] },
    ])(
      'rejects invalid grid data: $depths $unit at $time',
      async ({ unit, time, depths }) => {
        mswServer.use(
          http.get(weatherProviderConfiguration.historicalForecastUrl, () =>
            HttpResponse.json({
              elevation: 1_534,
              hourly_units: { time: 'iso8601', snow_depth: unit },
              hourly: { time: [time], snow_depth: depths },
            }),
          ),
        );
        const { services, gateway } = createGateway();
        await expect(
          gateway.fetchSnowGrid(gridInput, new AbortController().signal),
        ).rejects.toMatchObject({ code: 'invalid-response' });
        services.dispose();
      },
    );

    it('preserves cancellation of the optional IFS comparison', async () => {
      const controller = new AbortController();
      mswServer.use(
        http.get(weatherProviderConfiguration.historicalForecastUrl, () => {
          controller.abort();
          return HttpResponse.json({});
        }),
      );
      const { services, gateway } = createGateway();
      await expect(
        gateway.fetchSnowGrid(gridInput, controller.signal),
      ).rejects.toMatchObject({
        name: 'AbortError',
      });
      services.dispose();
    });

    it.each(['relative_humidity_2m', 'direct_radiation', 'diffuse_radiation'] as const)(
      'keeps the latest contiguous %s coverage and validates its unit and length',
      async (field) => {
        const cell = snowLocation(1456, [-2, -3, -4, -5]);
        mswServer.use(
          http.get(weatherProviderConfiguration.historicalForecastUrl, () =>
            HttpResponse.json(cell),
          ),
        );
        const { services, gateway } = createGateway();
        const fetchCell = () =>
          gateway.fetchSnowForcing(singleCell, new AbortController().signal);
        const values = cell.hourly[field];
        values[0] = null;
        values[2] = null;
        // A gap restarts the run, so the hours after it, up to the forecast, survive.
        expect((await fetchCell())[0]?.hours.map(({ time }) => time)).toEqual([
          '2026-12-01T03:00',
        ]);
        values[2] = 0;
        values[3] = null;
        expect((await fetchCell())[0]?.hours).toHaveLength(2);
        values.fill(null);
        expect((await fetchCell())[0]?.hours).toEqual([]);
        values.pop();
        await expect(fetchCell()).rejects.toMatchObject({ code: 'invalid-response' });
        values.push(0);
        cell.hourly_units[field] = 'm/s';
        await expect(fetchCell()).rejects.toMatchObject({ code: 'invalid-response' });
        services.dispose();
      },
    );

    it('makes one attempt, so an unavailable provider does not hold the forecast', async () => {
      const handler = vi.fn(() => new HttpResponse(null, { status: 503 }));
      mswServer.use(
        http.get(weatherProviderConfiguration.historicalForecastUrl, handler),
      );
      const { services, gateway } = createGateway();

      await expect(
        gateway.fetchSnowForcing(singleCell, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'provider-unavailable' });
      expect(handler).toHaveBeenCalledOnce();
      services.dispose();
    });

    it('accepts the object Open-Meteo returns for one coordinate', async () => {
      mswServer.use(
        http.get(weatherProviderConfiguration.historicalForecastUrl, () =>
          HttpResponse.json(snowLocation(1_456, [-1])),
        ),
      );
      const { services, gateway } = createGateway();

      await expect(
        gateway.fetchSnowForcing(singleCell, new AbortController().signal),
      ).resolves.toMatchObject([{ cellElevationMeters: 1_456 }]);
      services.dispose();
    });

    it('rejects a response for a different number of locations', async () => {
      mswServer.use(
        http.get(weatherProviderConfiguration.historicalForecastUrl, () =>
          HttpResponse.json([snowLocation(1_456, [-1])]),
        ),
      );
      const { services, gateway } = createGateway();

      await expect(
        gateway.fetchSnowForcing(
          {
            coordinates: [
              { longitude: 43.3, latitude: 41.8 },
              { longitude: 43.4, latitude: 41.8 },
            ],
            model: 'ecmwf_ifs',
            startDate: '2026-09-01',
            endDate: '2026-12-17',
          },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'invalid-response' });
      services.dispose();
    });
  });
});
