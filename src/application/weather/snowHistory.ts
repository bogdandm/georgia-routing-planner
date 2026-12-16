import type { ElevationCoordinate } from '@/application/ports/ElevationProvider';
import type {
  SnowForcingGateway,
  SnowForcingModel,
  SnowForcingSeries,
  SnowGrid,
  SnowGridGateway,
} from '@/application/ports/WeatherForecastGateway';
import {
  snowClearedIndex,
  warmestMonthCelsius,
  type SnowCover,
  type SnowStart,
} from '@/domain/weather/pointSnowModel';

const dayMs = 86_400_000;
const shortestHistory = 30;
const longestHistory = 365;
/** Without a confirmed melt-out, a season starts this far back from the IFS depth. */
const ifsStartDays = 270;

/**
 * Where a seasonal run starts: a confirmed bare midnight with no snow, or the
 * height-corrected IFS depth nine months back.
 */
export interface SeasonStart extends SnowStart {
  readonly source: 'melt-out' | 'ifs';
}

export interface SnowClearance {
  readonly cover: SnowCover;
  /** Null unless seasonal. */
  readonly start: SeasonStart | null;
}

/** The raw IFS depth at the nine-month start, at the IFS cell's own elevation. */
export interface IfsStart extends SnowStart {
  readonly cellElevationMeters: number;
}

/** Coverage at the highest non-glacier sample sharing this weather cell. */
export interface SnowHistory extends SnowForcingSeries, SnowClearance {
  readonly checkedElevation: number | null;
  /** The raw IFS cell depth at the nine-month start, when a sample needs it. */
  readonly ifsStart: IfsStart | null;
}

const unresolved: SnowClearance = { cover: 'unknown', start: null };

function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(date) - days * dayMs).toISOString().slice(0, 10);
}

/**
 * Only a full year shows whether the point ever had a warm month. Hours are
 * consecutive, so a series reaching back a year and up to `firstDate` covers it all.
 */
function coversYear(series: SnowForcingSeries, firstDate: string): boolean {
  const first = series.hours[0]?.time;
  const last = series.hours.at(-1)?.time;
  return (
    first !== undefined &&
    last !== undefined &&
    first <= `${daysBefore(firstDate, longestHistory)}T00:00` &&
    last >= `${firstDate}T00:00`
  );
}

/**
 * A confirmed melt-out starts the season on bare ground. Otherwise a year without a
 * 30-day mean above 0 °C means permanent snow, shown as fresh snow only; any warmer
 * year starts from the IFS depth nine months back, raised or lowered by half per km
 * between the IFS cell and the point.
 */
function classify(
  series: SnowForcingSeries,
  elevationMeters: number,
  firstDate: string,
  ifsStart: IfsStart | null,
): SnowClearance {
  const { hours, cellElevationMeters } = series;
  const cleared = snowClearedIndex(
    hours,
    elevationMeters,
    cellElevationMeters,
    firstDate,
  );
  if (cleared !== null)
    return {
      cover: 'seasonal',
      start: { index: cleared, depthCm: 0, source: 'melt-out' },
    };
  if (!coversYear(series, firstDate)) return unresolved;
  const warmest = warmestMonthCelsius(
    hours,
    elevationMeters,
    cellElevationMeters,
    firstDate,
  );
  if (warmest !== null && warmest <= 0) return { cover: 'glacier', start: null };
  if (ifsStart === null) return unresolved;
  // The forcing cell can be ICON-EU's; the depth belongs to the IFS cell.
  const riseKm = (elevationMeters - ifsStart.cellElevationMeters) / 1000;
  return {
    cover: 'seasonal',
    start: {
      index: ifsStart.index,
      depthCm: ifsStart.depthCm * Math.max(0, 1 + 0.5 * riseKm),
      source: 'ifs',
    },
  };
}

/** A request-size estimate only. Neither the solstice nor elevation resets snow. */
function initialDays(date: number, latitude: number, meters: number): number {
  const year = new Date(date).getUTCFullYear();
  const solstice = Date.UTC(year, latitude < 0 ? 11 : 5, 21);
  const sinceSummer = ((date - solstice) / dayMs + 365) % 365;
  // Approximate a shorter warm season at higher elevations and latitudes. The
  // rolling temperature and two snow columns below decide whether it was enough.
  const equivalentHeight = meters + 100 * (Math.abs(latitude) - 45);
  const warmth = Math.min(
    120,
    Math.max(30, Math.round((3100 - equivalentHeight) * 0.06)),
  );
  const from = 30 - warmth / 2;
  const to = 35 + warmth;
  if ((sinceSummer >= from && sinceSummer <= to) || sinceSummer - 365 >= from) {
    return shortestHistory;
  }
  const elapsed = (sinceSummer - to + 365) % 365;
  return Math.min(330, Math.ceil((elapsed + 35) / 30) * 30);
}

/** Route samples can share a cell while lying on different surfaces or elevations. */
export function snowClearance(
  series: SnowHistory,
  elevationMeters: number,
  firstDate: string,
  glacier: boolean,
): SnowClearance {
  if (glacier) return { cover: 'glacier', start: null };
  if (series.checkedElevation === elevationMeters)
    return { cover: series.cover, start: series.start };
  return classify(series, elevationMeters, firstDate, series.ifsStart);
}

interface SnowRequest {
  readonly coordinates: readonly ElevationCoordinate[];
  /** Highest non-glacier elevation per cell; null for ice only. */
  readonly elevations: readonly (number | null)[];
  readonly model: SnowForcingModel;
  readonly firstDate: string;
  readonly endDate: string;
}

/**
 * Extend only unresolved cells, never bridging a gap or using forecast warmth. A
 * year without a confirmed melt-out then asks `grid` for the IFS depth to start from;
 * without it the cell stays fresh-only.
 */
export async function loadSnowHistory(
  gateway: SnowForcingGateway,
  grid: SnowGridGateway | null,
  input: SnowRequest,
  signal: AbortSignal,
): Promise<readonly SnowHistory[]> {
  const { coordinates, elevations, firstDate, model } = input;
  const date = Date.parse(firstDate);
  const result = new Array<SnowHistory>(coordinates.length);
  const ice: number[] = [];
  const land: number[] = [];
  let days = shortestHistory;
  for (const [index, coordinate] of coordinates.entries()) {
    const elevation = elevations[index];
    if (elevation === undefined) throw new RangeError('Missing snow sample elevation');
    if (elevation === null) ice.push(index);
    else {
      land.push(index);
      days = Math.max(days, initialDays(date, coordinate.latitude, elevation));
    }
  }

  async function load(indices: number[], lookback: number) {
    let endDate = input.endDate;
    while (indices.length > 0) {
      signal.throwIfAborted();
      const startDate = daysBefore(firstDate, lookback);
      const batch = coordinates.filter((_, index) => indices.includes(index));
      let rows: readonly SnowForcingSeries[];
      try {
        rows = await gateway.fetchSnowForcing(
          { coordinates: batch, model, startDate, endDate },
          signal,
        );
      } catch (error) {
        // Older weather only resolves old cover; keep the recent window as fresh-only.
        if (signal.aborted || endDate === input.endDate) throw error;
        return;
      }
      signal.throwIfAborted();
      const pending: number[] = [];
      for (const [row, index] of indices.entries()) {
        const older = rows[row];
        const elevation = elevations[index];
        if (!older || elevation === undefined)
          throw new RangeError('Missing snow cell');
        const newer = result[index];
        if (newer) {
          const last = older.hours.at(-1);
          if (
            last?.time.slice(0, 13) !== `${endDate}T23` ||
            older.cellElevationMeters !== newer.cellElevationMeters
          )
            continue;
        }
        const hours = newer ? older.hours.concat(newer.hours) : older.hours;
        const series = { cellElevationMeters: older.cellElevationMeters, hours };
        const { cover, start } =
          elevation === null
            ? ({ cover: 'glacier', start: null } as const)
            : classify(series, elevation, firstDate, null);
        result[index] = {
          ...series,
          checkedElevation: elevation,
          cover,
          start,
          ifsStart: null,
        };
        if (
          cover === 'unknown' &&
          lookback < longestHistory &&
          hours[0]?.time.slice(0, 13) === `${startDate}T00`
        )
          pending.push(index);
      }
      indices = pending;
      endDate = daysBefore(firstDate, lookback + 1);
      lookback = lookback < 120 ? 120 : lookback < 240 ? 240 : longestHistory;
    }
  }

  /** Lower samples of a cold cell may still need the IFS start, so ask for any year. */
  async function startFromIfs(index: number, gridGateway: SnowGridGateway) {
    const series = result[index];
    const elevation = elevations[index];
    const coordinate = coordinates[index];
    if (
      !series ||
      elevation == null ||
      !coordinate ||
      series.start !== null ||
      !coversYear(series, firstDate)
    )
      return;
    const startDate = daysBefore(firstDate, ifsStartDays);
    const time = `${startDate}T00:00`;
    const startIndex = series.hours.findIndex((hour) => hour.time === time);
    if (startIndex < 0) return;
    let grid: SnowGrid;
    try {
      grid = await gridGateway.fetchSnowGrid(
        { coordinate, startDate, endDate: startDate },
        signal,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      return;
    }
    const depthCm = grid.depthsCm.get(time);
    if (depthCm === undefined) return;
    const ifsStart = {
      index: startIndex,
      depthCm,
      cellElevationMeters: grid.cellElevationMeters,
    };
    result[index] = {
      ...series,
      ...classify(series, elevation, firstDate, ifsStart),
      ifsStart,
    };
  }

  if (days === shortestHistory)
    await load(
      coordinates.map((_, index) => index),
      days,
    );
  else await Promise.all([load(land, days), load(ice, shortestHistory)]);
  if (grid !== null) await Promise.all(land.map((index) => startFromIfs(index, grid)));
  signal.throwIfAborted();
  return result;
}
