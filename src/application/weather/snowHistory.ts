import type { ElevationCoordinate } from '@/application/ports/ElevationProvider';
import type {
  SnowForcingGateway,
  SnowForcingModel,
  SnowForcingSeries,
} from '@/application/ports/WeatherForecastGateway';
import { snowClearedIndex, type SnowCover } from '@/domain/weather/pointSnowModel';

const dayMs = 86_400_000;
const shortestHistory = 30;
const longestHistory = 365;

export interface SnowClearance {
  readonly cover: SnowCover;
  /** Confirmed bare midnight in `hours`; null unless seasonal. */
  readonly clearedIndex: number | null;
}

/** Coverage at the highest non-glacier sample sharing this weather cell. */
export interface SnowHistory extends SnowForcingSeries, SnowClearance {
  readonly checkedElevation: number | null;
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
  if (glacier) return { cover: 'glacier', clearedIndex: null };
  if (series.checkedElevation === elevationMeters)
    return { cover: series.cover, clearedIndex: series.clearedIndex };
  const clearedIndex = snowClearedIndex(
    series.hours,
    elevationMeters,
    series.cellElevationMeters,
    firstDate,
  );
  return clearedIndex === null
    ? { cover: 'unknown', clearedIndex: null }
    : { cover: 'seasonal', clearedIndex };
}

interface SnowRequest {
  readonly coordinates: readonly ElevationCoordinate[];
  /** Highest non-glacier elevation per cell; null for ice only. */
  readonly elevations: readonly (number | null)[];
  readonly model: SnowForcingModel;
  readonly firstDate: string;
  readonly endDate: string;
}

/** Extend only unresolved cells, never bridging a gap or using forecast warmth. */
export async function loadSnowHistory(
  gateway: SnowForcingGateway,
  input: SnowRequest,
  signal: AbortSignal,
): Promise<readonly SnowHistory[]> {
  const { coordinates, elevations, firstDate, model } = input;
  const date = Date.parse(firstDate);
  const daysBack = (days: number) =>
    new Date(date - days * dayMs).toISOString().slice(0, 10);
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
      const startDate = daysBack(lookback);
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
        const clearedIndex =
          elevation === null
            ? null
            : snowClearedIndex(hours, elevation, older.cellElevationMeters, firstDate);
        const cover =
          elevation === null
            ? 'glacier'
            : clearedIndex === null
              ? 'unknown'
              : 'seasonal';
        result[index] = {
          cellElevationMeters: older.cellElevationMeters,
          hours,
          checkedElevation: elevation,
          cover,
          clearedIndex,
        };
        if (
          cover === 'unknown' &&
          lookback < longestHistory &&
          hours[0]?.time.slice(0, 13) === `${startDate}T00`
        )
          pending.push(index);
      }
      indices = pending;
      endDate = daysBack(lookback + 1);
      lookback = lookback < 120 ? 120 : lookback < 240 ? 240 : longestHistory;
    }
  }

  if (days === shortestHistory)
    await load(
      coordinates.map((_, index) => index),
      days,
    );
  else await Promise.all([load(land, days), load(ice, shortestHistory)]);
  return result;
}
