import { describe, expect, it, vi } from 'vitest';

import {
  GetPointWeatherForecast,
  modelPointSnowpack,
} from '@/application/weather/GetPointWeatherForecast';
import type {
  DiagnosticInput,
  DiagnosticLogger,
} from '@/application/ports/DiagnosticLogger';
import type { ElevationProvider } from '@/application/ports/ElevationProvider';
import type { ElevationCoordinate } from '@/application/ports/ElevationProvider';
import {
  PointWeatherForecastError,
  type GlacierGateway,
  type SnowForcingGateway,
  type SnowGridGateway,
  type SnowForcingSeries,
  type WeatherForecastData,
  type WeatherForecastGateway,
  type WeatherModel,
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

/**
 * A cell 1,000 m high from `firstDay` of the fixture's July through the 25th; the hour
 * ending at `precipitationIndex` brings `precipitationMm`.
 */
function seasonForcing(
  firstDay: number,
  temperatureCelsius: number,
  precipitationMm: number,
  precipitationIndex = 1,
): SnowForcingSeries {
  return {
    cellElevationMeters: 1_000,
    hours: Array.from({ length: (26 - firstDay) * 24 }, (_, index) => ({
      time: localTimestamp(firstDay + Math.floor(index / 24), index % 24),
      temperatureCelsius,
      precipitationMm: index === precipitationIndex ? precipitationMm : 0,
      relativeHumidityPercent: 90,
      shortwaveRadiationWattsPerSquareMeter: index % 24 === 12 ? 300 : 0,
    })),
  };
}

function withWarmHistory(series: SnowForcingSeries): SnowForcingSeries {
  const start = Date.parse('2026-06-18');
  const hours = Array.from({ length: 30 * 24 }, (_, index) => ({
    time: new Date(start + index * 3_600_000).toISOString().slice(0, 16),
    temperatureCelsius: 25,
    precipitationMm: 0,
    relativeHumidityPercent: 90,
    shortwaveRadiationWattsPerSquareMeter: 0,
  }));
  return { ...series, hours: hours.concat(series.hours) };
}

function createUseCase(
  gateway: WeatherForecastGateway,
  elevationProvider: ElevationProvider | null,
  logger: DiagnosticLogger = {
    log: vi.fn(),
    getEvents: () => [],
    subscribe: () => () => undefined,
  },
  snowForcing: SnowForcingGateway = { fetchSnowForcing: vi.fn() },
  glaciers: GlacierGateway | null = null,
  snowGrid: SnowGridGateway | null = null,
): GetPointWeatherForecast {
  let monotonic = 0;
  return new GetPointWeatherForecast(
    gateway,
    snowForcing,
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
    glaciers,
    snowGrid,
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
        snowDepthMaxCm: null,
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
        snowDepthMaxCm: null,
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

  describe('snow model', () => {
    const quietLogger = (): DiagnosticLogger => ({
      log: vi.fn(),
      getEvents: () => [],
      subscribe: () => () => undefined,
    });

    it('requests no season weather unless asked', async () => {
      const fetchSnowForcing = vi.fn<SnowForcingGateway['fetchSnowForcing']>();

      const result = await createUseCase(
        { fetch: vi.fn().mockResolvedValue(forecastData()) },
        null,
        quietLogger(),
        { fetchSnowForcing },
      ).execute({ coordinate: selectedCoordinate }, new AbortController().signal);

      expect(fetchSnowForcing).not.toHaveBeenCalled();
      expect(result.snowpack).toBeNull();
      expect(result.currentThreeHours.snowDepthMaxCm).toBeNull();
    });

    it("models snow at the point's own height from the cell's season weather", async () => {
      // +3 °C rain at the 1,000 m cell is 0 °C snow at 2,000 m, with 50% more
      // precipitation: 15 mm of water in the hour to 01:00, then dry and cold.
      const fetchSnowForcing = vi
        .fn<SnowForcingGateway['fetchSnowForcing']>()
        .mockResolvedValue([withWarmHistory(seasonForcing(18, 3, 10))]);

      const result = await createUseCase(
        { fetch: vi.fn().mockResolvedValue(forecastData()) },
        null,
        quietLogger(),
        { fetchSnowForcing },
      ).execute(
        { coordinate: selectedCoordinate, elevationMeters: 2_000, snowpack: true },
        new AbortController().signal,
      );

      // Warm weather clears the seeded column in the initial month.
      expect(fetchSnowForcing).toHaveBeenCalledTimes(1);
      expect(fetchSnowForcing.mock.calls[0]?.[0]).toEqual({
        coordinates: [selectedCoordinate],
        model: 'ecmwf_ifs',
        startDate: '2026-06-18',
        endDate: '2026-07-25',
      });
      expect(result.snowpack).toMatchObject({
        cellElevationMeters: 1_000,
        temperatureShiftMinCelsius: -5,
        temperatureShiftMaxCelsius: -3,
        precipitationFactor: 1.5,
        current: { waterMm: 0, densityKgPerM3: null },
      });
      const firstDay = result.snowpack?.days.at(-8);
      expect(result.snowpack?.cover).toBe('seasonal');
      expect(firstDay).toMatchObject({
        date: '2026-07-18',
        waterMm: 15,
        snowfallMm: 15,
        meltMm: 0,
        temperatureMinCelsius: -2,
        temperatureMaxCelsius: 0,
        endTime: '2026-07-19T00:00',
      });
      expect(firstDay?.layers).toEqual([
        { thicknessCm: firstDay?.depthCm, densityKgPerM3: firstDay?.densityKgPerM3 },
      ]);
      expect(result.snowpack?.days.at(-1)?.depthCm).toBe(
        result.hourly.at(-1)?.snowDepthCm,
      );
      expect(firstDay?.densityKgPerM3).toBeGreaterThan(50);
      expect(firstDay?.depthCm).toBeCloseTo(
        (15 / (firstDay?.densityKgPerM3 ?? 1)) * 100,
      );
      // The pack settles, so the daytime card shows its depth at sunrise.
      expect(result.days[0]?.day.snowDepthMaxCm).toBe(result.hourly[6]?.snowDepthCm);
      expect(result.hourly[6]?.snowDepthCm).toBeGreaterThan(
        result.hourly[19]?.snowDepthCm ?? Infinity,
      );
    });

    it('reports retained fresh snow instead of a total on mapped ice', async () => {
      const series = withWarmHistory(seasonForcing(18, -5, 10, 0));
      const fetchSnowForcing = vi
        .fn<SnowForcingGateway['fetchSnowForcing']>()
        .mockResolvedValue([series]);
      const result = await createUseCase(
        { fetch: vi.fn().mockResolvedValue(forecastData()) },
        null,
        quietLogger(),
        { fetchSnowForcing },
        { glacierMask: () => Promise.resolve([true]) },
      ).execute(
        { coordinate: selectedCoordinate, elevationMeters: 4200, snowpack: true },
        new AbortController().signal,
      );
      expect(fetchSnowForcing).toHaveBeenCalledTimes(1);
      expect(fetchSnowForcing.mock.calls[0]?.[0].startDate).toBe('2026-06-18');
      expect(result.snowpack).toMatchObject({
        cover: 'glacier',
        days: [],
        current: null,
      });
      const week = result.snowpack?.fresh.find((row) => row.hours === 168);
      expect(week?.retainedCm).toBeGreaterThan(0);
      expect(result.currentThreeHours.snowDepthMaxCm).toBeNull();
      expect(result.currentThreeHours.freshSnowMaxCm).toBe(week?.retainedCm);
      // The first night's snow still counts six days later; a 72 h window lost it.
      expect(result.days[5]?.day.freshSnowMaxCm).toBeGreaterThan(0);
      expect(result.snowpack?.fresh.map((row) => row.hours)).toEqual([
        24, 72, 168, 720,
      ]);
    });

    it('starts a year without melt-out from the IFS depth nine months back', async () => {
      // A cell at the point's height, +3 °C all year: above freezing, never +6 °C.
      const fetchSnowForcing = vi.fn<SnowForcingGateway['fetchSnowForcing']>(
        ({ startDate, endDate }) => {
          const start = Date.parse(startDate);
          const length = (Date.parse(endDate) - start) / 3_600_000 + 24;
          return Promise.resolve([
            {
              cellElevationMeters: 1_000,
              hours: Array.from({ length }, (_, index) => ({
                time: new Date(start + index * 3_600_000).toISOString().slice(0, 16),
                temperatureCelsius: 3,
                precipitationMm: 0,
                relativeHumidityPercent: 90,
                shortwaveRadiationWattsPerSquareMeter: 0,
              })),
            },
          ]);
        },
      );
      const fetchSnowGrid = vi.fn<SnowGridGateway['fetchSnowGrid']>(() =>
        Promise.resolve({
          cellElevationMeters: 1_000,
          depthsCm: new Map([['2025-10-21T00:00', 80]]),
        }),
      );
      const result = await createUseCase(
        { fetch: vi.fn().mockResolvedValue(forecastData()) },
        null,
        quietLogger(),
        { fetchSnowForcing },
        null,
        { fetchSnowGrid },
      ).execute(
        { coordinate: selectedCoordinate, elevationMeters: 1_000, snowpack: true },
        new AbortController().signal,
      );
      expect(result.snowpack).toMatchObject({
        cover: 'seasonal',
        ifsStart: { date: '2025-10-21', depthCm: 80 },
      });
      expect(result.snowpack?.days[0]?.date).toBe('2025-10-21');
      expect(result.snowpack?.days[0]?.depthCm).toBeGreaterThan(60);
      expect(result.snowpack?.days[0]?.depthCm).toBeLessThan(80);
    });

    it('includes the interval ending at 00:30 in the preceding day', () => {
      const series = seasonForcing(18, -5, 10, 24);
      const hours = series.hours.slice(23, 26).map((hour) => ({
        ...hour,
        time: `${hour.time.slice(0, 14)}30`,
      }));
      const { snowpack, depthCm } = modelPointSnowpack(
        { ...series, hours },
        1000,
        '2026-07-19T01:30',
        { cover: 'seasonal', start: null },
        selectedCoordinate,
      );
      expect(snowpack.days).toMatchObject([
        {
          date: '2026-07-18',
          snowfallMm: 10,
          layers: [{ thicknessCm: depthCm.get('2026-07-19T00:30') }],
        },
        { date: '2026-07-19', snowfallMm: 0, waterMm: 10 },
      ]);
    });

    it('closes partial dates without a midnight and keeps the current hour separate', () => {
      const series = seasonForcing(18, -5, 10, 23);
      const hours = series.hours
        .slice(22, 27)
        .filter((hour) => !hour.time.endsWith('T00:00'));
      const { snowpack, depthCm } = modelPointSnowpack(
        { ...series, hours },
        1000,
        '2026-07-18T22:47',
        { cover: 'seasonal', start: null },
        selectedCoordinate,
      );
      expect(snowpack.current).toMatchObject({ depthCm: 0, densityKgPerM3: null });
      expect(snowpack.days).toMatchObject([
        {
          date: '2026-07-18',
          endTime: '2026-07-18T23:00',
          snowfallMm: 10,
          layers: [{ thicknessCm: depthCm.get(localTimestamp(18, 23)) }],
        },
        {
          date: '2026-07-19',
          endTime: '2026-07-19T02:00',
          snowfallMm: 0,
          layers: [{ thicknessCm: depthCm.get(localTimestamp(19, 2)) }],
        },
      ]);
      expect(
        modelPointSnowpack(
          { ...series, hours: [] },
          2000,
          '2026-07-18T22:47',
          { cover: 'seasonal', start: null },
          selectedCoordinate,
        ).snowpack,
      ).toMatchObject({
        current: null,
        days: [],
        temperatureShiftMinCelsius: 0,
        temperatureShiftMaxCelsius: 0,
      });
    });

    it('omits seasonal days before the confirmed bare midnight', () => {
      const series = seasonForcing(18, -5, 10, 1);
      expect(series.hours[48]?.time).toBe('2026-07-20T00:00');
      const { snowpack, depthCm } = modelPointSnowpack(
        series,
        1000,
        '2026-07-21T10:00',
        { cover: 'seasonal', start: { index: 48, depthCm: 0, source: 'melt-out' } },
        selectedCoordinate,
      );
      expect(snowpack.days[0]?.date).toBe('2026-07-20');
      expect(depthCm.has('2026-07-19T12:00')).toBe(false);
      expect(depthCm.has('2026-07-20T01:00')).toBe(true);
    });

    it('counts snowfall in the hour to midnight on the day it fell', async () => {
      // The hour ending at 19 July 00:00 falls on 18 July.
      const result = await createUseCase(
        { fetch: vi.fn().mockResolvedValue(forecastData()) },
        null,
        quietLogger(),
        {
          fetchSnowForcing: vi
            .fn()
            .mockResolvedValue([withWarmHistory(seasonForcing(18, -5, 10, 24))]),
        },
      ).execute(
        { coordinate: selectedCoordinate, elevationMeters: 1_000, snowpack: true },
        new AbortController().signal,
      );

      expect(
        result.snowpack?.days.slice(-8, -6).map(({ date, snowfallMm, waterMm }) => ({
          date,
          snowfallMm,
          waterMm,
        })),
      ).toEqual([
        { date: '2026-07-18', snowfallMm: 10, waterMm: 10 },
        { date: '2026-07-19', snowfallMm: 0, waterMm: 10 },
      ]);
    });

    it('leaves out the hours the season weather does not reach', async () => {
      const result = await createUseCase(
        { fetch: vi.fn().mockResolvedValue(forecastData()) },
        null,
        quietLogger(),
        {
          fetchSnowForcing: vi.fn().mockResolvedValue([seasonForcing(19, -5, 10)]),
        },
      ).execute(
        { coordinate: selectedCoordinate, snowpack: true },
        new AbortController().signal,
      );

      expect(result.snowpack?.current).toBeNull();
      expect(result.currentThreeHours.snowDepthMaxCm).toBeNull();
      expect(result.days[0]?.day.snowDepthMaxCm).toBeNull();
      expect(result.snowpack?.cover).toBe('unknown');
      expect(result.days[1]?.day.snowDepthMaxCm).toBeNull();
      expect(result.days[1]?.day.freshSnowMaxCm).toBeNull();
      // Six days of history never complete a week window, so no day reports zero.
      expect(result.days[6]?.day.freshSnowMaxCm).toBeNull();
    });

    it('keeps the forecast without snow depth when the season weather fails', async () => {
      const log = vi.fn<DiagnosticLogger['log']>();

      const result = await createUseCase(
        { fetch: vi.fn().mockResolvedValue(forecastData()) },
        null,
        { log, getEvents: () => [], subscribe: () => () => undefined },
        {
          fetchSnowForcing: vi
            .fn()
            .mockRejectedValue(
              new PointWeatherForecastError('provider-unavailable', 'Unavailable.'),
            ),
        },
      ).execute(
        { coordinate: selectedCoordinate, snowpack: true },
        new AbortController().signal,
      );

      expect(result.snowpack).toBeNull();
      expect(result.days.every((day) => day.day.snowDepthMaxCm === null)).toBe(true);
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'weather.snowpack.failed',
          data: { operationId: 'weather-operation', code: 'provider-unavailable' },
        }),
      );
    });
  });
});
