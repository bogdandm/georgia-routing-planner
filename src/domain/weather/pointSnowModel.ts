export interface PointSnowWeatherHour {
  /** Local `YYYY-MM-DDTHH:mm`; local 1 September 00:00 starts a new snow season. */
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

/** The snowpack after each input hour; arrays share the input's indexes. */
export interface PointSnowpackRun {
  /** Air temperature at the point after the hourly height adjustment. */
  readonly temperatureCelsius: Float64Array;
  readonly precipitationFactor: number;
  readonly depthCm: Float64Array;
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

type SnowRunDetails = Omit<
  PointSnowpackRun,
  'depthCm' | 'precipitationFactor' | 'layersByHour'
> & {
  layersByHour: Map<number, readonly SnowLayer[]>;
};

/**
 * 1 September of the snow season holding a local `YYYY-MM-DD` date, where the snow
 * model starts without snow; perennial snow above it is not modelled.
 */
export function snowSeasonStartDate(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return `${String(month >= 9 ? year : year - 1)}-09-01`;
}

function precipitationFactor(riseKm: number): number {
  return 1 + 0.5 * Math.max(0, riseKm);
}

export function simulatePointSnowpack(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
): PointSnowpackRun {
  const details: SnowRunDetails = {
    temperatureCelsius: new Float64Array(hours.length),
    waterMm: new Float64Array(hours.length),
    densityKgPerM3: new Float64Array(hours.length),
    snowfallMm: new Float64Array(hours.length),
    meltMm: new Float64Array(hours.length),
    layersByHour: new Map(),
  };
  return {
    ...details,
    depthCm: runSnowColumn(hours, elevationMeters, cellElevationMeters, details),
    precipitationFactor: precipitationFactor(
      (elevationMeters - cellElevationMeters) / 1000,
    ),
  };
}

/** Route histories need hourly depth, not the diagnostic series or daily profiles. */
export function simulateSnowDepth(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
): Float64Array {
  return runSnowColumn(hours, elevationMeters, cellElevationMeters, null);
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
  resistance: number;
  a: number;
  b: number;
}

/** Active indices always refer to a preallocated slot, including during a merge. */
function slot(layers: readonly LayerSlot[], index: number): LayerSlot {
  const layer = layers[index];
  if (!layer) throw new RangeError('Invalid snow layer index');
  return layer;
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
function mergeLayers(layers: LayerSlot[]) {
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

function runSnowColumn(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
  details: SnowRunDetails | null,
): Float64Array {
  const depthCm = new Float64Array(hours.length);
  const riseKm = (elevationMeters - cellElevationMeters) / 1000;
  const factor = precipitationFactor(riseKm);
  const layers: LayerSlot[] = Array.from({ length: layerLimit }, () => ({
    ice: 0,
    water: 0,
    height: 0,
    temperature: 0,
    resistance: 0,
    a: 0,
    b: 0,
  }));
  let count = 0;
  let snowfallDate = '';
  let albedo = 0.85;
  for (const [index, hour] of hours.entries()) {
    if (hour.time.endsWith('09-01T00:00')) {
      count = 0;
      snowfallDate = '';
      albedo = 0.85;
    }
    const radiation = hour.shortwaveRadiationWattsPerSquareMeter;
    const lapse = (riseKm < 0 ? 5 : 4) + 2 * Math.min(1, radiation / 300) - 1;
    const air = hour.temperatureCelsius - riseKm * lapse;
    const precipitation = hour.precipitationMm * factor;
    // Empirical phase proxy, not a psychrometric wet-bulb calculation.
    const phaseTemperature = air - 0.06 * (100 - hour.relativeHumidityPercent);
    const snowfall =
      precipitation * Math.min(1, Math.max(0, (1.5 - phaseTemperature) / 2));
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
    if (snowfall > 0) {
      const date = hour.time.slice(0, 10);
      const height = snowfall / (50 + 1.7 * Math.max(0, air + 15) ** 1.5);
      const temperature = Math.min(0, air);
      if (count === 0 || date !== snowfallDate) {
        if (count === 0) albedo = 0.85;
        if (count === layerLimit) {
          mergeLayers(layers);
          count--;
        }
        const top = slot(layers, count);
        top.ice = snowfall;
        top.water = 0;
        top.height = height;
        top.temperature = temperature;
        count++;
        snowfallDate = date;
      } else {
        mix(slot(layers, count - 1), snowfall, 0, height, temperature);
      }
    }
    if (count === 0) continue;
    albedo = 0.5 + (albedo - 0.5) * Math.exp(-1 / (air > 0 ? 72 : 240));
    albedo += (0.85 - albedo) * (1 - Math.exp(-snowfall / 5));
    conductHeat(layers, count, air);

    // Available heat and cold content are expressed as equivalent mm of melt.
    let energy = air > 1 ? 0.04 * air + 0.004 * (1 - albedo) * radiation : 0;
    let flow = precipitation - snowfall;
    let load = 0;
    let melted = 0;
    let height = 0;
    for (let j = count - 1; j >= 0; j--) {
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
        count--;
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
    depthCm[index] = 100 * height;
    if (details) {
      details.meltMm[index] = melted;
      details.waterMm[index] = load;
      details.densityKgPerM3[index] = height > 0 ? load / height : 0;
    }
  }
  return depthCm;
}
