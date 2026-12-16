import type { ElevationCoordinate } from '@/application/ports/ElevationProvider';
import type { PointSnowWeatherHour } from '@/domain/weather/pointSnowModel';

export type WeatherModel = 'ecmwf_ifs';

export interface WeatherForecastValues {
  readonly temperatureCelsius: number;
  readonly apparentTemperatureCelsius: number;
  readonly precipitationMm: number;
  readonly rainMm: number;
  readonly showersMm: number;
  readonly snowfallCm: number;
  readonly weatherCode: number;
  readonly cloudCoverPercent: number;
  readonly visibilityMeters: number;
  readonly windSpeedMetresPerSecond: number;
  readonly windGustsMetresPerSecond: number;
  readonly isDay: boolean;
}

export interface CurrentWeatherForecast extends WeatherForecastValues {
  readonly time: string;
}

export interface HourlyWeatherForecast extends WeatherForecastValues {
  readonly time: string;
  readonly precipitationType: number;
}

export interface WeatherForecastData {
  readonly requestedCoordinate: ElevationCoordinate;
  readonly resolvedCoordinate: ElevationCoordinate;
  readonly elevationMeters: number;
  readonly timezone: string;
  readonly timezoneAbbreviation: string;
  readonly utcOffsetSeconds: number;
  readonly model: WeatherModel;
  readonly modelRunAt: string | null;
  readonly fetchedAt: string;
  readonly current: CurrentWeatherForecast;
  readonly hourly: readonly HourlyWeatherForecast[];
}

export type PointWeatherForecastErrorCode =
  | 'invalid-request'
  | 'provider-rate-limited'
  | 'provider-timeout'
  | 'provider-unavailable'
  | 'invalid-response';

/** Safe point-forecast failure contract shared by the provider and presentation. */
export class PointWeatherForecastError extends Error {
  public constructor(
    public readonly code: PointWeatherForecastErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PointWeatherForecastError';
  }
}

/** Fetches one normalized model forecast without exposing provider array schemas. */
export interface WeatherForecastGateway {
  fetch(
    input: {
      readonly coordinate: ElevationCoordinate;
      readonly elevationMeters: number | null;
      readonly model: WeatherModel;
    },
    signal: AbortSignal,
  ): Promise<WeatherForecastData>;
}

/** Weather models whose hourly conditions drive the snow model. */
export type SnowForcingModel = 'ecmwf_ifs' | 'icon_eu';

export interface SnowForcingSeries {
  readonly cellElevationMeters: number;
  /**
   * The latest run of consecutive covered hours, through the last hour the model
   * covers. A gap or a late archive start shortens it from the front; a forecast that
   * ends early shortens it from the back.
   */
  readonly hours: readonly PointSnowWeatherHour[];
}

/** Fetches raw hourly history and forecast of the model cells nearest several points. */
export interface SnowForcingGateway {
  fetchSnowForcing(
    input: {
      readonly coordinates: readonly ElevationCoordinate[];
      readonly model: SnowForcingModel;
      /** Local dates, both included. */
      readonly startDate: string;
      readonly endDate: string;
    },
    signal: AbortSignal,
  ): Promise<readonly SnowForcingSeries[]>;
}

/** The raw depth of the IFS cell nearest a point, at that cell's own elevation. */
export interface SnowGrid {
  readonly cellElevationMeters: number;
  /** Centimetres by local hour; missing values have no entry. */
  readonly depthsCm: ReadonlyMap<string, number>;
}

export interface SnowGridGateway {
  fetchSnowGrid(
    input: {
      readonly coordinate: ElevationCoordinate;
      /** Local dates, both included. */
      readonly startDate: string;
      readonly endDate: string;
    },
    signal: AbortSignal,
  ): Promise<SnowGrid>;
}

/** Glacier membership in input order. Missing tiles yield false; cancellation rejects. */
export interface GlacierGateway {
  glacierMask(
    coordinates: readonly ElevationCoordinate[],
    signal: AbortSignal,
  ): Promise<readonly boolean[]>;
}
