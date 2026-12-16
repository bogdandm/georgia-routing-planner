export interface PointSnowWeatherHour {
  /** Local `YYYY-MM-DDTHH:mm`, in a contiguous hourly series. */
  readonly time: string;
  readonly temperatureCelsius: number;
  /** The hour ending at `time`. */
  readonly precipitationMm: number;
  readonly relativeHumidityPercent: number;
  /** Global horizontal irradiance, without terrain shading. */
  readonly shortwaveRadiationWattsPerSquareMeter: number;
}

export interface SnowLayer {
  readonly thicknessCm: number;
  /** Includes retained liquid water. */
  readonly densityKgPerM3: number;
}

export type SnowCover = 'seasonal' | 'glacier' | 'unknown';

/** Fresh-only points show this window instead of an unknown total depth. */
const freshWeekHours = 168;

export interface FreshSnow {
  /** The month window serves points whose older snow is unknown. */
  readonly hours: 24 | 72 | 168 | 720;
  /** Depth at deposition, before any settling or melt. */
  readonly fallenCm: number;
  /** Thickness still attributable to this window in the current column. */
  readonly retainedCm: number;
}

/** The snowpack after each input hour; arrays share the input's indexes. */
export interface PointSnowpackRun {
  /** Air temperature at the point after the hourly height adjustment. */
  readonly temperatureCelsius: Float64Array;
  readonly precipitationFactor: number;
  readonly depthCm: Float64Array;
  /** Retained thickness from the last 7 days; NaN until fully covered. */
  readonly freshWeekCm: Float64Array;
  /** Complete windows ending at the requested current hour, shortest first. */
  readonly fresh: readonly FreshSnow[];
  /** Snow water equivalent in mm, which is also kg per m². */
  readonly waterMm: Float64Array;
  /** Bulk density; 0 without snow. */
  readonly densityKgPerM3: Float64Array;
  readonly snowfallMm: Float64Array;
  /** Gross ice melt before refreezing, retention and drainage. */
  readonly meltMm: Float64Array;
  /** Ground first, after the last covered interval of each local day. */
  readonly layersByHour: ReadonlyMap<number, readonly SnowLayer[]>;
}

type SnowRunDetails = Omit<PointSnowpackRun, 'layersByHour' | 'fresh'> & {
  layersByHour: Map<number, readonly SnowLayer[]>;
  fresh: FreshSnow[];
};

function precipitationFactor(riseKm: number): number {
  return 1 + 0.5 * Math.max(0, riseKm);
}

function adjustedTemperature(hour: PointSnowWeatherHour, riseKm: number) {
  const radiation = hour.shortwaveRadiationWattsPerSquareMeter;
  const lapse = (riseKm < 0 ? 5 : 4) + 2 * Math.min(1, radiation / 300) - 1;
  return hour.temperatureCelsius - riseKm * lapse;
}

function snowfallMm(hour: PointSnowWeatherHour, air: number, precipitation: number) {
  // Empirical phase proxy, not a psychrometric wet-bulb calculation.
  const phaseTemperature = air - 0.06 * (100 - hour.relativeHumidityPercent);
  return precipitation * Math.min(1, Math.max(0, (1.5 - phaseTemperature) / 2));
}

function freshHeight(snowfall: number, air: number) {
  return snowfall / (50 + 1.7 * Math.max(0, air + 15) ** 1.5);
}

/**
 * Snow already on the ground at the midnight `hours[index]`, where a run starts
 * instead of at the first hour. It never counts as fresh snow.
 */
export interface SnowStart {
  readonly index: number;
  readonly depthCm: number;
}

export function simulatePointSnowpack(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
  currentIndex = hours.length - 1,
  start?: SnowStart,
): PointSnowpackRun {
  const riseKm = (elevationMeters - cellElevationMeters) / 1000;
  const details: SnowRunDetails = {
    precipitationFactor: precipitationFactor(riseKm),
    depthCm: new Float64Array(hours.length),
    freshWeekCm: new Float64Array(hours.length),
    fresh: [],
    temperatureCelsius: new Float64Array(hours.length),
    waterMm: new Float64Array(hours.length),
    densityKgPerM3: new Float64Array(hours.length),
    snowfallMm: new Float64Array(hours.length),
    meltMm: new Float64Array(hours.length),
    layersByHour: new Map(),
  };
  runSnowColumn(hours, riseKm, details, currentIndex, start);
  return details;
}

/** Route histories need hourly depth, not the diagnostic series or daily profiles. */
export function simulateSnowDepth(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
  start?: SnowStart,
): Float64Array {
  const depthCm = new Float64Array(hours.length);
  runSnowColumn(
    hours,
    (elevationMeters - cellElevationMeters) / 1000,
    { depthCm },
    undefined,
    start,
  );
  return depthCm;
}

export function simulateFreshSnowDepth(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
): Float64Array {
  const freshWeekCm = new Float64Array(hours.length);
  runSnowColumn(hours, (elevationMeters - cellElevationMeters) / 1000, { freshWeekCm });
  return freshWeekCm;
}

const layerLimit = 10;
const iceDensity = 917;
const heatOfFusion = 334_000;

/** Masses in kg/m², height in m. The last three fields are thermal scratch space. */
interface LayerSlot {
  ice: number;
  water: number;
  height: number;
  temperature: number;
  firstSnow: number;
  lastSnow: number;
  resistance: number;
  a: number;
  b: number;
}

interface SnowColumn {
  readonly layers: LayerSlot[];
  readonly shares: Float64Array | null;
  count: number;
  snowfallDate: string | null;
  albedo: number;
}

function createColumn(shares: Float64Array | null): SnowColumn {
  return {
    layers: Array.from({ length: layerLimit }, () => ({
      ice: 0,
      water: 0,
      height: 0,
      temperature: 0,
      firstSnow: 0,
      lastSnow: 0,
      resistance: 0,
      a: 0,
      b: 0,
    })),
    shares,
    count: 0,
    snowfallDate: null,
    albedo: 0.85,
  };
}

/** One old layer at a typical settled density, slightly below freezing. */
function seedColumn(column: SnowColumn, depthCm: number) {
  if (depthCm <= 0) return;
  const old = slot(column.layers, 0);
  old.height = depthCm / 100;
  old.ice = 350 * old.height;
  old.water = 0;
  old.temperature = -2;
  // Older than every deposition hour, so no fresh-snow window includes it.
  old.firstSnow = -Infinity;
  old.lastSnow = -Infinity;
  column.count = 1;
  column.albedo = 0.5;
}

/** Active indices always refer to a preallocated slot, including during a merge. */
function slot(layers: readonly LayerSlot[], index: number): LayerSlot {
  const layer = layers[index];
  if (!layer) throw new RangeError('Invalid snow layer index');
  return layer;
}

/**
 * Each deposition hour belongs to at most one layer. Keep its fraction of that
 * layer's thickness in one rolling buffer for the entire column. Melt, refreezing
 * in the pores and settling change the layer height, not the fractions. Only
 * mixing dilutes them; clear them when the layer disappears.
 */
function scaleShares(
  shares: Float64Array,
  layer: LayerSlot,
  index: number,
  factor: number,
) {
  const start = Math.max(layer.firstSnow, index - shares.length + 1);
  for (let i = start; i <= layer.lastSnow; i++) {
    const offset = i % shares.length;
    shares[offset] = (shares[offset] ?? 0) * factor;
  }
}

function retainedCm(column: SnowColumn, shares: Float64Array, start: number) {
  let height = 0;
  for (let j = column.count - 1; j >= 0; j--) {
    const layer = slot(column.layers, j);
    if (layer.lastSnow < start) break;
    if (layer.firstSnow >= start) {
      height += layer.height;
      continue;
    }
    // At most one layer straddles the cutoff.
    let fraction = 0;
    for (let i = start; i <= layer.lastSnow; i++)
      fraction += shares[i % shares.length] ?? 0;
    height += layer.height * fraction;
    break;
  }
  return 100 * height;
}

function mix(
  layer: LayerSlot,
  ice: number,
  water: number,
  height: number,
  temperature: number,
) {
  layer.temperature =
    (layer.temperature * layer.ice + temperature * ice) / (layer.ice + ice);
  layer.ice += ice;
  layer.water += water;
  layer.height += height;
}

/** Merge the thinnest similar neighbours, penalizing disturbance near the surface. */
function mergeLayers({ layers, shares }: SnowColumn, index: number) {
  let best = 0;
  let minimum = Infinity;
  for (let j = 0; j < layers.length - 1; j++) {
    const lower = slot(layers, j);
    const upper = slot(layers, j + 1);
    const contrast = Math.abs(lower.ice / lower.height - upper.ice / upper.height);
    const cost =
      (lower.height + upper.height) *
      (1 + contrast / 100) *
      (j >= layers.length - 3 ? 5 : 1);
    if (cost < minimum) {
      minimum = cost;
      best = j;
    }
  }
  const lower = slot(layers, best);
  const upper = slot(layers, best + 1);
  if (shares) {
    const height = lower.height + upper.height;
    scaleShares(shares, lower, index, lower.height / height);
    scaleShares(shares, upper, index, upper.height / height);
    lower.lastSnow = upper.lastSnow;
  }
  mix(lower, upper.ice, upper.water, upper.height, upper.temperature);
  layers.copyWithin(best + 1, best + 2);
  layers[layerLimit - 1] = upper;
}

/** Implicit hourly heat conduction between 0 °C ground and the air-capped surface. */
function conductHeat(layers: readonly LayerSlot[], count: number, air: number) {
  for (let j = 0; j < count; j++) {
    const layer = slot(layers, j);
    const conductivity = 2.24 * (layer.ice / layer.height / iceDensity) ** 1.88;
    layer.resistance = (0.5 * layer.height) / conductivity;
  }
  // Eliminate the lower neighbour bottom-up, then solve back down from the top.
  for (let j = 0; j < count; j++) {
    const layer = slot(layers, j);
    const below = layers[j - 1];
    const above = j + 1 < count ? layers[j + 1] : undefined;
    const lo = 1 / (layer.resistance + (below?.resistance ?? 0));
    const hi = 1 / (layer.resistance + (above?.resistance ?? 0.1));
    const capacity = (2100 * layer.ice + 4180 * layer.water) / 3600;
    const diagonal = capacity + lo + hi - lo * (below?.a ?? 0);
    layer.a = hi / diagonal;
    layer.b =
      (capacity * layer.temperature +
        lo * (below?.b ?? 0) +
        (above ? 0 : hi * Math.min(0, air))) /
      diagonal;
  }
  let next = 0;
  for (let j = count - 1; j >= 0; j--) {
    const layer = slot(layers, j);
    layer.temperature = layer.b + layer.a * next;
    next = layer.temperature;
  }
}

/** Advance a single column in place, returning the total thickness in metres. */
function advance(
  column: SnowColumn,
  index: number,
  hour: PointSnowWeatherHour,
  air: number,
  precipitation: number,
  snowfall: number,
  details?: SnowRunDetails,
  snapshot?: SnowLayer[],
) {
  const { layers, shares } = column;
  if (shares) shares[index % shares.length] = 0;
  if (snowfall > 0) {
    const height = freshHeight(snowfall, air);
    const temperature = Math.min(0, air);
    if (
      column.count === 0 ||
      column.snowfallDate === null ||
      !hour.time.startsWith(column.snowfallDate)
    ) {
      if (column.count === 0) column.albedo = 0.85;
      if (column.count === layerLimit) {
        mergeLayers(column, index);
        column.count--;
      }
      const top = slot(layers, column.count);
      top.ice = snowfall;
      top.water = 0;
      top.height = height;
      top.temperature = temperature;
      if (shares) {
        top.firstSnow = index;
        top.lastSnow = index;
        shares[index % shares.length] = 1;
      }
      column.count++;
      column.snowfallDate = hour.time.slice(0, 10);
    } else {
      const top = slot(layers, column.count - 1);
      if (shares) {
        const total = top.height + height;
        scaleShares(shares, top, index, top.height / total);
        top.lastSnow = index;
        shares[index % shares.length] = height / total;
      }
      mix(top, snowfall, 0, height, temperature);
    }
  }
  if (column.count === 0) return 0;
  column.albedo = 0.5 + (column.albedo - 0.5) * Math.exp(-1 / (air > 0 ? 72 : 240));
  column.albedo += (0.85 - column.albedo) * (1 - Math.exp(-snowfall / 5));
  conductHeat(layers, column.count, air);

  // Available heat and cold content are expressed as equivalent mm of melt.
  const radiation = hour.shortwaveRadiationWattsPerSquareMeter;
  let energy = air > 1 ? 0.04 * air + 0.004 * (1 - column.albedo) * radiation : 0;
  let flow = precipitation - snowfall;
  let load = 0;
  let melted = 0;
  let height = 0;
  for (let j = column.count - 1; j >= 0; j--) {
    const layer = slot(layers, j);
    const oldIce = layer.ice;
    let cold =
      (-layer.temperature * (2100 * oldIce + 4180 * layer.water)) / heatOfFusion;
    const warming = Math.min(energy, cold);
    energy -= warming;
    cold -= warming;
    const melt = Math.min(energy, oldIce);
    energy -= melt;
    melted += melt;
    flow += layer.water + melt;
    if (melt === oldIce) {
      if (shares) scaleShares(shares, layer, index, 0);
      column.count--;
      continue;
    }
    const oldDensity = oldIce / layer.height;
    layer.ice = oldIce - melt;
    layer.height = layer.ice / Math.min(600, oldDensity * (1 + melt / oldIce));
    const frozen = Math.min(
      flow,
      cold,
      Math.max(0, iceDensity * layer.height - layer.ice),
    );
    flow -= frozen;
    cold -= frozen;
    layer.ice += frozen;
    layer.temperature = (-cold * heatOfFusion) / (2100 * layer.ice);

    // Wet snow settles faster under the load above. Excess liquid drains down.
    const density = layer.ice / layer.height;
    const stress = 9.81 * (load + 0.5 * layer.ice);
    const wet = Math.min(0.05, flow / (1000 * layer.height));
    const viscosity =
      (7_622_370 *
        (density / 250) *
        Math.exp(-0.1 * layer.temperature + 0.023 * density)) /
      (1 + 60 * wet);
    const settled = Math.min(
      Math.max(550, density),
      density * Math.exp((3600 * stress) / viscosity),
    );
    layer.height = layer.ice / settled;
    layer.water = Math.min(
      flow,
      30 * Math.max(0, layer.height - layer.ice / iceDensity),
    );
    flow -= layer.water;
    load += layer.ice + layer.water;
    height += layer.height;
    if (snapshot)
      snapshot[j] = {
        thicknessCm: 100 * layer.height,
        densityKgPerM3: (layer.ice + layer.water) / layer.height,
      };
  }
  if (details) {
    details.meltMm[index] = melted;
    details.waterMm[index] = load;
    details.densityKgPerM3[index] = height > 0 ? load / height : 0;
  }
  return height;
}

function summarizeFresh(
  details: SnowRunDetails,
  column: SnowColumn,
  shares: Float64Array,
  index: number,
) {
  let fallenCm = 0;
  let i = index;
  for (const hours of [24, 72, freshWeekHours, 720] as const) {
    const start = index - hours + 1;
    if (start < 0) break;
    for (; i >= start; i--) {
      const snowfall = details.snowfallMm[i] ?? 0;
      if (snowfall > 0)
        fallenCm += 100 * freshHeight(snowfall, details.temperatureCelsius[i] ?? 0);
    }
    details.fresh.push({
      hours,
      fallenCm,
      retainedCm: retainedCm(column, shares, start),
    });
  }
}

function runSnowColumn(
  hours: readonly PointSnowWeatherHour[],
  riseKm: number,
  output: SnowRunDetails | { depthCm: Float64Array } | { freshWeekCm: Float64Array },
  currentIndex?: number,
  start?: SnowStart,
) {
  const details = 'fresh' in output ? output : undefined;
  const depthCm = 'depthCm' in output ? output.depthCm : null;
  const freshWeekCm = 'freshWeekCm' in output ? output.freshWeekCm : null;
  // The point report also summarizes the month window.
  const shares = freshWeekCm ? new Float64Array(details ? 720 : freshWeekHours) : null;
  const column = createColumn(shares);
  const factor = details?.precipitationFactor ?? precipitationFactor(riseKm);
  freshWeekCm?.fill(NaN, 0, freshWeekHours - 1);
  let index = 0;
  for (const hour of hours) {
    const air = adjustedTemperature(hour, riseKm);
    const precipitation = hour.precipitationMm * factor;
    const snowfall = snowfallMm(hour, air, precipitation);
    let snapshot: SnowLayer[] | undefined;
    if (details) {
      details.temperatureCelsius[index] = air;
      details.snowfallMm[index] = snowfall;
      const next = hours[index + 1];
      // An hour ending at 00:mm started on the previous date. Also close a
      // partial day when the next date's 00:mm sample is missing.
      if (
        !next ||
        hour.time.startsWith('T00:', 10) ||
        (!next.time.startsWith('T00:', 10) &&
          !next.time.startsWith(hour.time.slice(0, 10)))
      ) {
        snapshot = [];
        details.layersByHour.set(index, snapshot);
      }
    }
    // Before a seeded start nothing is modelled; its midnight holds the seed.
    if (start !== undefined && index <= start.index) {
      if (index === start.index) seedColumn(column, start.depthCm);
      if (depthCm) depthCm[index] = index === start.index ? start.depthCm : NaN;
      if (freshWeekCm) freshWeekCm[index] = NaN;
      // The current hour can be the start's midnight itself.
      if (details && shares && index === currentIndex)
        summarizeFresh(details, column, shares, index);
      index++;
      continue;
    }
    const height = advance(
      column,
      index,
      hour,
      air,
      precipitation,
      snowfall,
      details,
      snapshot,
    );
    if (depthCm) depthCm[index] = 100 * height;
    if (shares && freshWeekCm) {
      if (index >= freshWeekHours - 1)
        freshWeekCm[index] = retainedCm(column, shares, index - freshWeekHours + 1);
      if (details && index === currentIndex)
        summarizeFresh(details, column, shares, index);
    }
    index++;
  }
}

/**
 * The warmest 30-day mean of the point's adjusted temperature in hours ending
 * before `beforeDate`; null with less than 30 days of them.
 */
export function warmestMonthCelsius(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
  beforeDate: string,
): number | null {
  const month = 30 * 24;
  const cutoff = `${beforeDate}T00:00`;
  const riseKm = (elevationMeters - cellElevationMeters) / 1000;
  let sum = 0;
  let warmest = -Infinity;
  for (let index = 0; index < hours.length; index++) {
    const hour = hours[index];
    if (!hour || hour.time > cutoff) break;
    sum += adjustedTemperature(hour, riseKm);
    const expired = hours[index - month];
    if (expired) sum -= adjustedTemperature(expired, riseKm);
    if (index + 1 >= month) warmest = Math.max(warmest, sum / month);
  }
  return Number.isFinite(warmest) ? warmest : null;
}

/**
 * Index of the first confirmed snow-free midnight before `beforeDate`, or null.
 * Never uses that date's forecast: the interval ending at its midnight closes the
 * preceding local day.
 */
export function snowClearedIndex(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
  beforeDate: string,
): number | null {
  const month = 30 * 24;
  if (hours.length < month) return null;
  const cutoff = `${beforeDate}T00:00`;
  const riseKm = (elevationMeters - cellElevationMeters) / 1000;
  const factor = precipitationFactor(riseKm);
  const bare = createColumn(null);
  const seeded = createColumn(null);
  seedColumn(seeded, 100);

  let sum = 0;
  let simulated = 0;
  for (let index = 0; index < hours.length; index++) {
    const hour = hours[index];
    if (!hour || hour.time > cutoff) break;
    sum += adjustedTemperature(hour, riseKm);
    const expired = hours[index - month];
    if (expired) sum -= adjustedTemperature(expired, riseKm);
    if (index + 1 < month || sum < 6 * month || !hour.time.startsWith('T00:', 10))
      continue;

    // No need to run either column until the first warm month. Resume only
    // through the next candidate midnight and stop at the first common zero.
    for (; simulated <= index; simulated++) {
      const sample = hours[simulated];
      if (!sample) return null;
      const air = adjustedTemperature(sample, riseKm);
      const precipitation = sample.precipitationMm * factor;
      const snowfall = snowfallMm(sample, air, precipitation);
      advance(seeded, simulated, sample, air, precipitation, snowfall);
      advance(bare, simulated, sample, air, precipitation, snowfall);
    }
    if (seeded.count === 0 && bare.count === 0) return index;
  }
  return null;
}
