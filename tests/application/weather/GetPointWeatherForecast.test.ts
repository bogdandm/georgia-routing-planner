import { describe, expect, it, vi } from 'vitest';

import { GetPointWeatherForecast } from '@/application/weather/GetPointWeatherForecast';
import type {
  DiagnosticInput,
  DiagnosticLogger,
} from '@/application/ports/DiagnosticLogger';
import type { ElevationProvider } from '@/application/ports/ElevationProvider';
import type { ElevationCoordinate } from '@/application/ports/ElevationProvider';
import type {
  WeatherForecastData,
  WeatherForecastGateway,
  WeatherModel,
} from '@/application/ports/WeatherForecastGateway';

const selectedCoordinate = { longitude: 44.8271, latitude: 41.7151 } as const;

function localTimestamp(day: number, hour: number): string {
  return `2026-07-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00`;
}

function forecastData(
  options: {
    readonly timezone?: string;
    readonly timezoneAbbreviation?: string;
    readonly utcOffsetSeconds?: number;
    readonly model?: WeatherModel;
    readonly coordinate?: ElevationCoordinate;
  } = {},
): WeatherForecastData {
  const hourly = Array.from({ length: 8 * 24 }, (_, index) => {
    const day = 18 + Math.floor(index / 24);
    const hour = index % 24;
    const isDay = hour >= 6 && hour < 20;
    const preDawnExtreme = !isDay && hour === 2;
    const firstDatePreDawn = preDawnExtreme && day === 18;
    const nightFog = !isDay && day === 19 && (hour === 1 || hour === 2);
    return {
      time: localTimestamp(day, hour),
      temperatureCelsius: isDay
        ? 10 + (hour - 6) / 2
        : preDawnExtreme
          ? firstDatePreDawn
            ? -90
            : -40
          : 5,
      apparentTemperatureCelsius: 10,
      precipitationMm: isDay && hour === 12 ? 1 : preDawnExtreme ? 20 : 0,
      rainMm: isDay && hour === 12 ? 1 : preDawnExtreme ? 20 : 0,
      showersMm: 0,
      snowfallCm: 0,
      precipitationType: isDay && hour === 12 ? 1 : preDawnExtreme ? 1 : 0,
      snowDepthCm: day === 18 && hour === 12 ? 40 : day === 19 && hour === 2 ? 55 : 20,
      weatherCode: nightFog ? 45 : 1,
      cloudCoverPercent: nightFog ? 100 : 30,
      visibilityMeters: nightFog ? 500 : 20_000,
      windSpeedMetresPerSecond: isDay ? 5 + (hour - 6) : preDawnExtreme ? 150 : 2,
      windGustsMetresPerSecond: preDawnExtreme ? 180 : 20,
      isDay,
    };
  });
  const first = hourly[0];
  if (first === undefined) throw new Error('Fixture requires an hourly row.');
  return {
    requestedCoordinate: options.coordinate ?? selectedCoordinate,
    resolvedCoordinate: { longitude: 44.83, latitude: 41.72 },
    elevationMeters: 590,
    timezone: options.timezone ?? 'Asia/Tbilisi',
    timezoneAbbreviation: options.timezoneAbbreviation ?? 'GMT+4',
    utcOffsetSeconds: options.utcOffsetSeconds ?? 14_400,
    model: options.model ?? 'ecmwf_ifs',
    modelRunAt: '2026-07-18T00:00:00.000Z',
    fetchedAt: '2026-07-18T00:01:00.000Z',
    current: {
      time: first.time,
      temperatureCelsius: first.temperatureCelsius,
      apparentTemperatureCelsius: first.apparentTemperatureCelsius,
      precipitationMm: first.precipitationMm,
      rainMm: first.rainMm,
      showersMm: first.showersMm,
      snowfallCm: first.snowfallCm,
      weatherCode: first.weatherCode,
      cloudCoverPercent: first.cloudCoverPercent,
      visibilityMeters: first.visibilityMeters,
      windSpeedMetresPerSecond: first.windSpeedMetresPerSecond,
      windGustsMetresPerSecond: first.windGustsMetresPerSecond,
      isDay: first.isDay,
    },
    hourly,
  };
}

function createUseCase(
  gateway: WeatherForecastGateway,
  elevationProvider: ElevationProvider | null,
  logger: DiagnosticLogger = {
    log: vi.fn(),
    getEvents: () => [],
    subscribe: () => () => undefined,
  },
): GetPointWeatherForecast {
  let monotonic = 0;
  return new GetPointWeatherForecast(
    gateway,
    elevationProvider,
    logger,
    { generate: () => 'weather-operation' },
    {
      now: () => new Date('2026-07-18T00:01:00.000Z'),
      monotonicNow: () => {
        monotonic += 5;
        return monotonic;
      },
    },
  );
}

describe('GetPointWeatherForecast', () => {
  it('forwards finite local DEM elevation and identifies its source', async () => {
    const fetch = vi
      .fn<WeatherForecastGateway['fetch']>()
      .mockResolvedValue(forecastData());
    const sample = vi.fn<ElevationProvider['sample']>().mockResolvedValue({
      status: 'available',
      meters: 1_234.4,
    });

    const result = await createUseCase(
      { fetch },
      { sample, sampleMany: vi.fn() },
    ).execute({ coordinate: selectedCoordinate }, new AbortController().signal);

    expect(fetch).toHaveBeenCalledWith(
      {
        coordinate: selectedCoordinate,
        elevationMeters: 1_234.4,
        model: 'ecmwf_ifs',
      },
      expect.any(AbortSignal),
    );
    expect(result).toMatchObject({
      selectedCoordinate,
      forecastCoordinate: { longitude: 44.83, latitude: 41.72 },
      elevationMeters: 1_234.4,
      elevationSource: 'trail-planner-dem',
    });
  });

  it('reuses caller-provided elevation without sampling terrain again', async () => {
    const fetch = vi
      .fn<WeatherForecastGateway['fetch']>()
      .mockResolvedValue(forecastData());
    const sample = vi.fn<ElevationProvider['sample']>();

    const result = await createUseCase(
      { fetch },
      { sample, sampleMany: vi.fn() },
    ).execute(
      { coordinate: selectedCoordinate, elevationMeters: 1_450 },
      new AbortController().signal,
    );

    expect(sample).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({ elevationMeters: 1_450 }),
      expect.any(AbortSignal),
    );
    expect(result).toMatchObject({
      elevationMeters: 1_450,
      elevationSource: 'provided',
    });
  });

  it.each([
    {
      name: 'missing provider',
      elevationProvider: null,
    },
    {
      name: 'unavailable sample',
      elevationProvider: {
        sample: vi.fn().mockResolvedValue({ status: 'unavailable' }),
        sampleMany: vi.fn(),
      } satisfies ElevationProvider,
    },
    {
      name: 'non-abort sampling failure',
      elevationProvider: {
        sample: vi.fn().mockRejectedValue(new Error('DEM unavailable')),
        sampleMany: vi.fn(),
      } satisfies ElevationProvider,
    },
  ])('uses Open-Meteo terrain after $name', async ({ elevationProvider }) => {
    const fetch = vi
      .fn<WeatherForecastGateway['fetch']>()
      .mockResolvedValue(forecastData());

    const result = await createUseCase({ fetch }, elevationProvider).execute(
      { coordinate: selectedCoordinate },
      new AbortController().signal,
    );

    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({ elevationMeters: null }),
      expect.any(AbortSignal),
    );
    expect(result).toMatchObject({
      elevationMeters: 590,
      elevationSource: 'open-meteo-dem',
    });
  });

  it('anchors complete nights to the local date on which they begin', async () => {
    const data = forecastData();
    const result = await createUseCase(
      { fetch: vi.fn().mockResolvedValue(data) },
      null,
    ).execute({ coordinate: selectedCoordinate }, new AbortController().signal);

    expect(result.days).toHaveLength(7);
    expect(result.days.map((day) => day.date)).toEqual([
      '2026-07-18',
      '2026-07-19',
      '2026-07-20',
      '2026-07-21',
      '2026-07-22',
      '2026-07-23',
      '2026-07-24',
    ]);
    expect(result.days[0]).toMatchObject({
      day: {
        temperatureMinCelsius: 10,
        temperatureMaxCelsius: 16.5,
        windSpeedMinMetresPerSecond: 5,
        windSpeedMaxMetresPerSecond: 18,
        windGustsMinMetresPerSecond: 20,
        windGustsMaxMetresPerSecond: 20,
        precipitationMm: 1,
        snowDepthMaxCm: 40,
        status: {
          primary: { precipitation: 'occasional_rain' },
          debug: { periodHours: 14, precipTotal: 1 },
        },
      },
      night: {
        temperatureMinCelsius: -40,
        temperatureMaxCelsius: 5,
        windSpeedMinMetresPerSecond: 2,
        windSpeedMaxMetresPerSecond: 150,
        windGustsMinMetresPerSecond: 20,
        windGustsMaxMetresPerSecond: 180,
        precipitationMm: 20,
        snowDepthMaxCm: 55,
        status: {
          primary: { precipitation: 'occasional_rain' },
          visibility: { level: 'fog', period: 'overnight' },
          debug: { periodHours: 10, precipTotal: 20 },
        },
      },
    });
    expect(result.days[0]?.night.temperatureMinCelsius).not.toBe(-90);
    expect(result.currentThreeHours).toMatchObject({
      temperatureMinCelsius: -90,
      temperatureMaxCelsius: 5,
      precipitationMm: 20,
      windGustsMaxMetresPerSecond: 180,
      status: { primary: { precipitation: 'heavy_rain' } },
    });
  });

  it('preserves the selected location time-zone metadata for independent points', async () => {
    const fetch = vi.fn<WeatherForecastGateway['fetch']>().mockImplementation((input) =>
      Promise.resolve(
        input.coordinate.longitude < 0
          ? forecastData({
              coordinate: { longitude: -74.006, latitude: 40.7128 },
              timezone: 'America/New_York',
              timezoneAbbreviation: 'GMT-4',
              utcOffsetSeconds: -14_400,
            })
          : forecastData(),
      ),
    );
    const useCase = createUseCase({ fetch }, null);

    const [tbilisi, newYork] = await Promise.all([
      useCase.execute({ coordinate: selectedCoordinate }, new AbortController().signal),
      useCase.execute(
        { coordinate: { longitude: -74.006, latitude: 40.7128 } },
        new AbortController().signal,
      ),
    ]);

    expect(tbilisi).toMatchObject({
      timezone: 'Asia/Tbilisi',
      timezoneAbbreviation: 'GMT+4',
      utcOffsetSeconds: 14_400,
    });
    expect(newYork).toMatchObject({
      timezone: 'America/New_York',
      timezoneAbbreviation: 'GMT-4',
      utcOffsetSeconds: -14_400,
    });
  });

  it('forwards the default and explicit model as application inputs', async () => {
    const fetch = vi
      .fn<WeatherForecastGateway['fetch']>()
      .mockResolvedValue(forecastData());
    const useCase = createUseCase({ fetch }, null);

    await useCase.execute(
      { coordinate: selectedCoordinate },
      new AbortController().signal,
    );
    await useCase.execute(
      { coordinate: selectedCoordinate, model: 'ecmwf_ifs' },
      new AbortController().signal,
    );

    expect(fetch.mock.calls.map(([input]) => input.model)).toEqual([
      'ecmwf_ifs',
      'ecmwf_ifs',
    ]);
  });

  it('keeps request cancellation under each caller signal', async () => {
    const fetch = vi
      .fn<WeatherForecastGateway['fetch']>()
      .mockImplementation((input, signal) => {
        if (input.coordinate.longitude < 0) return Promise.resolve(forecastData());
        return new Promise<WeatherForecastData>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new DOMException('cancelled', 'AbortError'));
            },
            { once: true },
          );
        });
      });
    const useCase = createUseCase({ fetch }, null);
    const firstController = new AbortController();
    const secondController = new AbortController();

    const first = useCase.execute(
      { coordinate: selectedCoordinate },
      firstController.signal,
    );
    const second = useCase.execute(
      { coordinate: { longitude: -74.006, latitude: 40.7128 } },
      secondController.signal,
    );
    firstController.abort();

    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(second).resolves.toMatchObject({ timezone: 'Asia/Tbilisi' });
    expect(secondController.signal.aborted).toBe(false);
  });

  it('rejects invalid coordinates before elevation or provider work', async () => {
    const sample = vi.fn();
    const fetch = vi.fn();

    await expect(
      createUseCase({ fetch }, { sample, sampleMany: vi.fn() }).execute(
        { coordinate: { longitude: 181, latitude: 0 } },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'invalid-request' });

    expect(sample).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('logs bounded operation metadata without coordinates or elevations', async () => {
    const log = vi.fn((input: DiagnosticInput): void => {
      void input;
    });
    const logger = {
      log,
      getEvents: () => [],
      subscribe: () => () => undefined,
    } satisfies DiagnosticLogger;

    await createUseCase(
      { fetch: vi.fn().mockResolvedValue(forecastData()) },
      null,
      logger,
    ).execute({ coordinate: selectedCoordinate }, new AbortController().signal);

    const completedEvent = log.mock.calls
      .map(([input]) => input)
      .find((input) => input.name === 'weather.forecast.completed');
    expect(completedEvent?.data).toMatchObject({
      operationId: 'weather-operation',
      model: 'ecmwf_ifs',
      hourlyCount: 192,
      dayCount: 7,
      elevationSource: 'open-meteo-dem',
      modelUpdateAvailable: true,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('44.8271');
    expect(JSON.stringify(log.mock.calls)).not.toContain('590');
  });
});
