import type { Clock } from '@/application/ports/Clock';
import type { DiagnosticLogger } from '@/application/ports/DiagnosticLogger';
import type {
  ElevationCoordinate,
  ElevationProvider,
} from '@/application/ports/ElevationProvider';
import type { IdGenerator } from '@/application/ports/IdGenerator';
import {
  PointWeatherForecastError,
  type CurrentWeatherForecast,
  type GlacierGateway,
  type HourlyWeatherForecast,
  type SnowForcingGateway,
  type SnowForcingSeries,
  type SnowGridGateway,
  type WeatherForecastData,
  type WeatherForecastGateway,
  type WeatherModel,
} from '@/application/ports/WeatherForecastGateway';
import {
  aggregateWeatherPeriodStatus,
  type WeatherPeriodStatus,
  type WeatherPeriodKind,
} from '@/domain/weather/aggregateWeatherPeriodStatus';
import {
  simulatePointSnowpack,
  type FreshSnow,
  type SnowCover,
  type SnowLayer,
} from '@/domain/weather/pointSnowModel';
import {
  loadSnowHistory,
  type SnowClearance,
  type SnowHistory,
} from '@/application/weather/snowHistory';

export const DEFAULT_WEATHER_MODEL: WeatherModel = 'ecmwf_ifs';

export type ForecastElevationSource =
  'provided' | 'trail-planner-dem' | 'open-meteo-dem';

export interface PointWeatherForecastPeriod {
  readonly temperatureMinCelsius: number;
  readonly temperatureMaxCelsius: number;
  readonly windSpeedMinMetresPerSecond: number;
  readonly windSpeedMaxMetresPerSecond: number;
  readonly windGustsMinMetresPerSecond: number;
  readonly windGustsMaxMetresPerSecond: number;
  readonly precipitationMm: number;
  /** Deepest modelled snow cover in the period; null without a snow model run. */
  readonly snowDepthMaxCm: number | null;
  /** Retained snow from the preceding 7 days, instead of an unknown total. */
  readonly freshSnowMaxCm?: number | null;
  readonly status: WeatherPeriodStatus;
}

export interface PointWeatherForecastDay {
  readonly date: string;
  readonly day: PointWeatherForecastPeriod;
  readonly night: PointWeatherForecastPeriod;
}

/** One forecast hour with the snow model's depth at the point. */
export interface PointWeatherHour extends HourlyWeatherForecast {
  /** Modelled snow on the ground; null when the snow model did not reach this hour. */
  readonly snowDepthCm: number | null;
  readonly freshSnowCm?: number | null;
}

/** The modelled snowpack at one moment. */
export interface PointSnowpackState {
  readonly depthCm: number;
  /** Snow water equivalent; mm of water are also kg per m². */
  readonly waterMm: number;
  /** Bulk density; null without snow. */
  readonly densityKgPerM3: number | null;
}

/** One local date of the season; the state is the one after its last modelled hour. */
export interface PointSnowpackDay extends PointSnowpackState {
  readonly date: string;
  readonly layers: readonly SnowLayer[];
  /** Water that fell as snow at the point during the date. */
  readonly snowfallMm: number;
  readonly meltMm: number;
  /** The point's temperature range, after the height adjustment. */
  readonly temperatureMinCelsius: number;
  readonly temperatureMaxCelsius: number;
  /** Timestamp for joining the separately requested IFS reference. */
  readonly endTime: string;
}

/** How the snow model reached the point's depths from the grid cell's season weather. */
export interface PointSnowpack {
  readonly cover: SnowCover;
  /** Set when the season starts from the IFS depth instead of a confirmed melt-out. */
  readonly ifsStart: { readonly date: string; readonly depthCm: number } | null;
  readonly fresh: readonly FreshSnow[];
  readonly gridCoordinate: ElevationCoordinate;
  readonly cellElevationMeters: number;
  /** Range of hourly temperature adjustments over the covered series. */
  readonly temperatureShiftMinCelsius: number;
  readonly temperatureShiftMaxCelsius: number;
  readonly precipitationFactor: number;
  /** The state in the forecast's current hour; null when the history misses it. */
  readonly current: PointSnowpackState | null;
  /** Daily profiles only for a seasonal cover with a known starting state. */
  readonly days: readonly PointSnowpackDay[];
}

export interface PointWeatherForecast {
  readonly selectedCoordinate: ElevationCoordinate;
  readonly forecastCoordinate: ElevationCoordinate;
  readonly elevationMeters: number;
  readonly elevationSource: ForecastElevationSource;
  readonly timezone: string;
  readonly timezoneAbbreviation: string;
  readonly utcOffsetSeconds: number;
  readonly model: WeatherModel;
  readonly modelRunAt: string | null;
  readonly fetchedAt: string;
  readonly current: CurrentWeatherForecast;
  readonly hourly: readonly PointWeatherHour[];
  readonly currentThreeHours: PointWeatherForecastPeriod;
  readonly days: readonly PointWeatherForecastDay[];
  /** Null unless requested, or when the season weather could not be loaded. */
  readonly snowpack: PointSnowpack | null;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function validateCoordinate(coordinate: ElevationCoordinate): void {
  if (
    !Number.isFinite(coordinate.longitude) ||
    coordinate.longitude < -180 ||
    coordinate.longitude > 180 ||
    !Number.isFinite(coordinate.latitude) ||
    coordinate.latitude < -90 ||
    coordinate.latitude > 90
  ) {
    throw new PointWeatherForecastError(
      'invalid-request',
      'The forecast coordinate is outside the supported WGS84 bounds.',
    );
  }
}

function invalidResponse(message: string): PointWeatherForecastError {
  return new PointWeatherForecastError('invalid-response', message);
}

export function summarizeWeatherPeriod(
  hours: readonly PointWeatherHour[],
  kind: WeatherPeriodKind,
): PointWeatherForecastPeriod {
  if (hours.length === 0) {
    throw invalidResponse('The forecast weather period has no hourly samples.');
  }
  const temperatures = hours.map((hour) => hour.temperatureCelsius);
  const windSpeeds = hours.map((hour) => hour.windSpeedMetresPerSecond);
  const windGusts = hours.map((hour) => hour.windGustsMetresPerSecond);
  let snowDepthMaxCm: number | null = null;
  let freshSnowMaxCm: number | null = null;
  for (const { snowDepthCm, freshSnowCm } of hours) {
    if (snowDepthCm !== null)
      snowDepthMaxCm = Math.max(snowDepthMaxCm ?? 0, snowDepthCm);
    if (freshSnowCm != null)
      freshSnowMaxCm = Math.max(freshSnowMaxCm ?? 0, freshSnowCm);
  }
  const status = aggregateWeatherPeriodStatus(hours, kind);
  return {
    temperatureMinCelsius: Math.min(...temperatures),
    temperatureMaxCelsius: Math.max(...temperatures),
    windSpeedMinMetresPerSecond: Math.min(...windSpeeds),
    windSpeedMaxMetresPerSecond: Math.max(...windSpeeds),
    windGustsMinMetresPerSecond: Math.min(...windGusts),
    windGustsMaxMetresPerSecond: Math.max(...windGusts),
    precipitationMm: status.debug.precipTotal,
    snowDepthMaxCm,
    freshSnowMaxCm,
    status,
  };
}

function deriveCurrentThreeHours(
  hourly: readonly PointWeatherHour[],
  currentTime: string,
): PointWeatherForecastPeriod {
  const currentHour = `${currentTime.slice(0, 13)}:00`;
  const hours = hourly.filter((hour) => hour.time >= currentHour).slice(0, 3);
  if (hours.length !== 3) {
    throw invalidResponse(
      'The forecast does not contain the current three-hour period.',
    );
  }
  return summarizeWeatherPeriod(hours, 'current');
}

function deriveDays(
  hourly: readonly PointWeatherHour[],
): readonly PointWeatherForecastDay[] {
  const groups = new Map<string, PointWeatherHour[]>();
  let previousTime: string | null = null;
  for (const hour of hourly) {
    if (previousTime !== null && hour.time <= previousTime) {
      throw invalidResponse('The forecast local hourly samples are not ordered.');
    }
    previousTime = hour.time;
    const date = hour.time.slice(0, 10);
    const group = groups.get(date);
    if (group === undefined) groups.set(date, [hour]);
    else group.push(hour);
  }

  if (groups.size !== 8) {
    throw invalidResponse('The forecast does not contain eight local calendar days.');
  }

  const dates = [...groups.keys()];
  return dates.slice(0, 7).map((date, index) => {
    const group = groups.get(date);
    const nextDate = dates[index + 1];
    const nextGroup = nextDate === undefined ? undefined : groups.get(nextDate);
    if (group === undefined || nextGroup === undefined) {
      throw invalidResponse('The forecast local calendar day is missing.');
    }
    const followingDate = new Date(`${date}T00:00:00.000Z`);
    followingDate.setUTCDate(followingDate.getUTCDate() + 1);
    if (nextDate !== followingDate.toISOString().slice(0, 10)) {
      throw invalidResponse('The forecast local calendar days are not consecutive.');
    }
    const daylight = group.filter((hour) => hour.isDay);
    const nextDaylight = nextGroup.filter((hour) => hour.isDay);
    const firstNextDaylight = nextDaylight[0];
    const lastDaylight = daylight.at(-1);
    if (lastDaylight === undefined || firstNextDaylight === undefined) {
      throw invalidResponse(`The local forecast day ${date} has no daylight hours.`);
    }
    const night = [
      ...group.filter((hour) => !hour.isDay && hour.time > lastDaylight.time),
      ...nextGroup.filter((hour) => !hour.isDay && hour.time < firstNextDaylight.time),
    ];
    if (night.length === 0) {
      throw invalidResponse(`The local forecast night ${date} has no hourly samples.`);
    }
    return {
      date,
      day: summarizeWeatherPeriod(daylight, 'day'),
      night: summarizeWeatherPeriod(night, 'night'),
    };
  });
}

/** Local date of the hour ending at a local `YYYY-MM-DDTHH:mm`. */
function intervalDate(time: string): string {
  return new Date(Date.parse(`${time}:00Z`) - 3_600_000).toISOString().slice(0, 10);
}

/**
 * Runs the snow model at the point on the cell's season weather and summarizes it by
 * local date; `depthCm` maps each modelled local hour to its depth. Provider hours hold
 * the preceding hour's precipitation, so each date covers the hours ending after its
 * midnight through the next midnight, and its state is the one at that next midnight.
 */
export function modelPointSnowpack(
  series: SnowForcingSeries,
  elevationMeters: number,
  currentTime: string,
  clearance: SnowClearance,
  gridCoordinate: ElevationCoordinate,
): {
  readonly depthCm: ReadonlyMap<string, number>;
  readonly freshSnowCm: ReadonlyMap<string, number>;
  readonly snowpack: PointSnowpack;
} {
  const { cover, start } = clearance;
  const currentHour = `${currentTime.slice(0, 13)}:00`;
  const currentIndex = series.hours.findIndex((hour) => hour.time === currentHour);
  const run = simulatePointSnowpack(
    series.hours,
    elevationMeters,
    series.cellElevationMeters,
    currentIndex,
    start ?? undefined,
  );
  const stateAt = (index: number): PointSnowpackState => {
    const waterMm = run.waterMm[index] ?? 0;
    return {
      depthCm: run.depthCm[index] ?? 0,
      waterMm,
      densityKgPerM3: waterMm > 0 ? (run.densityKgPerM3[index] ?? null) : null,
    };
  };
  const depthCm = new Map<string, number>();
  const freshSnowCm = new Map<string, number>();
  const days: PointSnowpackDay[] = [];
  const firstDate = series.hours[0]?.time.slice(0, 10) ?? '';
  const current =
    cover === 'seasonal' && currentIndex >= 0 ? stateAt(currentIndex) : null;
  let temperatureShiftMinCelsius = 0;
  let temperatureShiftMaxCelsius = 0;
  let snowfallMm = 0;
  let meltMm = 0;
  let temperatureMinCelsius = Infinity;
  let temperatureMaxCelsius = -Infinity;
  for (const [index, hour] of series.hours.entries()) {
    const adjusted = run.temperatureCelsius[index] ?? 0;
    const shift = adjusted - hour.temperatureCelsius;
    temperatureShiftMinCelsius =
      index === 0 ? shift : Math.min(temperatureShiftMinCelsius, shift);
    temperatureShiftMaxCelsius =
      index === 0 ? shift : Math.max(temperatureShiftMaxCelsius, shift);
    if (cover !== 'seasonal') {
      const fresh = run.freshWeekCm[index];
      if (fresh !== undefined && Number.isFinite(fresh))
        freshSnowCm.set(hour.time, fresh);
      continue;
    }
    // Nothing is modelled before the season's start.
    if (start !== null && index <= start.index) continue;
    depthCm.set(hour.time, run.depthCm[index] ?? 0);
    // The first midnight closes the day before the history starts.
    if (index === 0 && intervalDate(hour.time) < firstDate) continue;
    snowfallMm += run.snowfallMm[index] ?? 0;
    meltMm += run.meltMm[index] ?? 0;
    temperatureMinCelsius = Math.min(temperatureMinCelsius, adjusted);
    temperatureMaxCelsius = Math.max(temperatureMaxCelsius, adjusted);
    const layers = run.layersByHour.get(index);
    if (layers === undefined) continue;
    days.push({
      date: intervalDate(hour.time),
      ...stateAt(index),
      layers,
      snowfallMm,
      meltMm,
      temperatureMinCelsius,
      temperatureMaxCelsius,
      endTime: hour.time,
    });
    snowfallMm = 0;
    meltMm = 0;
    temperatureMinCelsius = Infinity;
    temperatureMaxCelsius = -Infinity;
  }
  return {
    depthCm,
    freshSnowCm,
    snowpack: {
      cover,
      ifsStart:
        start?.source === 'ifs'
          ? {
              date: series.hours[start.index]?.time.slice(0, 10) ?? '',
              depthCm: start.depthCm,
            }
          : null,
      // The month window stands in for an unknown total, so seasonal points omit it.
      fresh:
        cover === 'seasonal'
          ? run.fresh.filter(({ hours }) => hours !== 720)
          : run.fresh,
      gridCoordinate,
      cellElevationMeters: series.cellElevationMeters,
      temperatureShiftMinCelsius,
      temperatureShiftMaxCelsius,
      precipitationFactor: run.precipitationFactor,
      current,
      days,
    },
  };
}

function toResult(
  data: WeatherForecastData,
  selectedCoordinate: ElevationCoordinate,
  elevationMeters: number | null,
  elevationSource: ForecastElevationSource,
  snowForcing: SnowHistory | null,
): PointWeatherForecast {
  const pointElevationMeters = elevationMeters ?? data.elevationMeters;
  const snow =
    snowForcing === null
      ? null
      : modelPointSnowpack(
          snowForcing,
          pointElevationMeters,
          data.current.time,
          snowForcing,
          selectedCoordinate,
        );
  const hourly = data.hourly.map((hour): PointWeatherHour => ({
    ...hour,
    snowDepthCm: snow?.depthCm.get(hour.time) ?? null,
    freshSnowCm: snow?.freshSnowCm.get(hour.time) ?? null,
  }));
  return {
    selectedCoordinate: { ...selectedCoordinate },
    forecastCoordinate: { ...data.resolvedCoordinate },
    elevationMeters: pointElevationMeters,
    elevationSource,
    timezone: data.timezone,
    timezoneAbbreviation: data.timezoneAbbreviation,
    utcOffsetSeconds: data.utcOffsetSeconds,
    model: data.model,
    modelRunAt: data.modelRunAt,
    fetchedAt: data.fetchedAt,
    current: data.current,
    currentThreeHours: deriveCurrentThreeHours(hourly, data.current.time),
    hourly,
    days: deriveDays(hourly),
    snowpack: snow?.snowpack ?? null,
  };
}

/**
 * Coordinates local terrain sampling with one stateless provider forecast request and,
 * when asked, the season weather that drives the point snow model.
 */
export class GetPointWeatherForecast {
  public constructor(
    private readonly gateway: WeatherForecastGateway,
    private readonly snowForcing: SnowForcingGateway,
    private readonly elevationProvider: ElevationProvider | null,
    private readonly logger: DiagnosticLogger,
    private readonly idGenerator: IdGenerator,
    private readonly clock: Clock,
    private readonly glaciers: GlacierGateway | null = null,
    private readonly snowGrid: SnowGridGateway | null = null,
  ) {}

  /**
   * Only point views ask for additional weather history. Route cards share their
   * chart's history; marker forecasts need none.
   */
  public async execute(
    input: {
      readonly coordinate: ElevationCoordinate;
      readonly elevationMeters?: number;
      readonly model?: WeatherModel;
      readonly snowpack?: boolean;
    },
    signal: AbortSignal,
  ): Promise<PointWeatherForecast> {
    const operationId = this.idGenerator.generate();
    const model = input.model ?? DEFAULT_WEATHER_MODEL;
    const startedAt = this.clock.monotonicNow();
    this.logger.log({
      level: 'info',
      name: 'weather.forecast.started',
      data: { operationId, model },
    });

    try {
      validateCoordinate(input.coordinate);
      signal.throwIfAborted();
      let elevationMeters = input.elevationMeters ?? null;
      let elevationSource: ForecastElevationSource =
        input.elevationMeters === undefined ? 'open-meteo-dem' : 'provided';
      if (
        input.elevationMeters !== undefined &&
        (!Number.isFinite(input.elevationMeters) ||
          input.elevationMeters < -12_000 ||
          input.elevationMeters > 12_000)
      ) {
        throw new PointWeatherForecastError(
          'invalid-request',
          'The forecast elevation is outside the supported range.',
        );
      }
      if (input.elevationMeters === undefined && this.elevationProvider !== null) {
        try {
          const sample = await this.elevationProvider.sample(input.coordinate, signal);
          signal.throwIfAborted();
          if (sample.status === 'available' && Number.isFinite(sample.meters)) {
            elevationMeters = sample.meters;
            elevationSource = 'trail-planner-dem';
          }
        } catch (error) {
          if (signal.aborted || isAbortError(error)) throw error;
        }
      }

      // Resolve mapped ice while the forecast supplies local dates and fallback height.
      const [data, mask] = await Promise.all([
        this.gateway.fetch(
          { coordinate: input.coordinate, elevationMeters, model },
          signal,
        ),
        input.snowpack === true
          ? this.glaciers?.glacierMask([input.coordinate], signal)
          : undefined,
      ]);
      signal.throwIfAborted();
      const forcing =
        input.snowpack === true
          ? await this.fetchSnowForcing(
              input.coordinate,
              mask?.[0] ? null : (elevationMeters ?? data.elevationMeters),
              data,
              operationId,
              signal,
            )
          : null;
      signal.throwIfAborted();
      const result = toResult(
        data,
        input.coordinate,
        elevationMeters,
        elevationSource,
        forcing,
      );
      this.logger.log({
        level: 'info',
        name: 'weather.forecast.completed',
        data: {
          operationId,
          model,
          durationMs: Math.max(0, this.clock.monotonicNow() - startedAt),
          hourlyCount: result.hourly.length,
          dayCount: result.days.length,
          elevationSource: result.elevationSource,
          modelUpdateAvailable: result.modelRunAt !== null,
          snowpack: result.snowpack !== null,
        },
      });
      return result;
    } catch (error) {
      if (signal.aborted || isAbortError(error)) throw error;
      const safeError =
        error instanceof PointWeatherForecastError
          ? error
          : invalidResponse('The forecast response could not be processed.');
      this.logger.log({
        level: 'warn',
        name: 'weather.forecast.failed',
        data: {
          operationId,
          model,
          durationMs: Math.max(0, this.clock.monotonicNow() - startedAt),
          code: safeError.code,
        },
      });
      throw safeError;
    }
  }

  private async fetchSnowForcing(
    coordinate: ElevationCoordinate,
    elevationMeters: number | null,
    data: WeatherForecastData,
    operationId: string,
    signal: AbortSignal,
  ): Promise<SnowHistory | null> {
    const lastHour = data.hourly.at(-1);
    if (!lastHour) return null;
    try {
      const [series] = await loadSnowHistory(
        this.snowForcing,
        this.snowGrid,
        {
          coordinates: [coordinate],
          elevations: [elevationMeters],
          model: data.model,
          firstDate: data.current.time.slice(0, 10),
          endDate: lastHour.time.slice(0, 10),
        },
        signal,
      );
      return series === undefined || series.hours.length === 0 ? null : series;
    } catch (error) {
      if (!signal.aborted && !isAbortError(error)) {
        this.logger.log({
          level: 'warn',
          name: 'weather.snowpack.failed',
          data: {
            operationId,
            code:
              error instanceof PointWeatherForecastError
                ? error.code
                : 'invalid-response',
          },
        });
      }
      return null;
    }
  }
}
