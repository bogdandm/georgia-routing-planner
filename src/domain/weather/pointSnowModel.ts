/**
 * A single-layer snowpack at one point, driven by the hourly weather of the model grid
 * cell around it. Grid cells average the terrain over kilometres, so a valley and the
 * ridge above it share one cell height; this model moves the cell's weather to the
 * point's own elevation and keeps its own snowpack there.
 *
 * Snow mass gains the solid share of precipitation and loses a degree-day melt. Snow
 * density follows the ECMWF IFS land surface scheme (IFS Cy49r1 documentation, Part IV,
 * section 8.4.3, after Anderson 1976 and Boone and Etchevers 2001): fresh snow density
 * from temperature and wind (Brun et al. 1989), settling under the overlying snow's
 * weight, thermal metamorphism, and compaction by meltwater. Against daily snow depth and
 * water equivalent at 11 SNOTEL stations at US ski areas over the 2024–2026 seasons, on
 * ECMWF IFS forcing, its bulk density is 18 kg/m³ too low on average; model
 * precipitation, not density, leaves the remaining depth error.
 */
export const pointSnowModelParameters = {
  /** Air cools this much per metre of height, as Open-Meteo's own correction. */
  temperatureLapseCelsiusPerMeter: 0.0065,
  /** Precipitation grows by this share per metre above the cell: 5% per 100 m. */
  precipitationGradientPerMeter: 0.0005,
  /** Far below the cell, precipitation shrinks to no less than this share. */
  minimumPrecipitationFactor: 0.3,
  /** Precipitation is all snow at or below this temperature, all rain at or above the next. */
  allSnowCelsius: 0.5,
  allRainCelsius: 2.5,
  /** Water melted per day and degree above freezing. */
  meltMmPerDegreeDay: 3,
  /** Fresh snow density a + b·T + c·√wind, in kg/m³, °C and m/s. */
  freshSnowDensityBase: 109,
  freshSnowDensityPerCelsius: 6,
  freshSnowDensityPerSqrtWind: 26,
  minimumDensityKgPerM3: 50,
  maximumDensityKgPerM3: 500,
  /** Snow viscosity η₀·exp(a·(0 °C − T) + b·ρ), in Pa·s. */
  viscosityPascalSeconds: 3.7e7,
  viscosityPerCelsius: 0.081,
  viscosityPerDensity: 0.018,
  /** Thermal metamorphism a·exp(−b·(0 °C − T) − c·max(0, ρ − ρ₀)), per second. */
  metamorphismPerSecond: 2.8e-6,
  metamorphismPerCelsius: 0.042,
  metamorphismPerDensity: 0.046,
  metamorphismDensityKgPerM3: 150,
} as const;

const gravity = 9.81;
const secondsPerHour = 3_600;

export interface PointSnowWeatherHour {
  /** Local `YYYY-MM-DDTHH:mm`; local 1 September 00:00 starts a new snow season. */
  readonly time: string;
  readonly temperatureCelsius: number;
  /** The hour ending at `time`. */
  readonly precipitationMm: number;
  /** Null where the model omits it; the last known wind stands in. */
  readonly windSpeedMetresPerSecond: number | null;
}

/** The snowpack after each input hour; arrays share the input's indexes. */
export interface PointSnowpackRun {
  /** How the cell's weather was moved to the point. */
  readonly temperatureShiftCelsius: number;
  readonly precipitationFactor: number;
  readonly depthCm: Float64Array;
  /** Snow water equivalent in mm, which is also kg per m². */
  readonly waterMm: Float64Array;
  /** Bulk density; 0 without snow. */
  readonly densityKgPerM3: Float64Array;
  /** Water that fell as snow in the hour, after the height adjustment. */
  readonly snowfallMm: Float64Array;
  readonly meltMm: Float64Array;
}

/**
 * 1 September of the snow season holding a local `YYYY-MM-DD` date, where the snow
 * model starts without snow; perennial snow above it is not modelled.
 */
export function snowSeasonStartDate(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return `${String(month >= 9 ? year : year - 1)}-09-01`;
}

/**
 * The snowpack after each hour, starting without snow and again at each local
 * 1 September, at a point `elevationMeters` high whose weather comes from a cell
 * `cellElevationMeters` high.
 */
export function simulatePointSnowpack(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
): PointSnowpackRun {
  const parameters = pointSnowModelParameters;
  const rise = elevationMeters - cellElevationMeters;
  const temperatureShift = -rise * parameters.temperatureLapseCelsiusPerMeter;
  const precipitationFactor = Math.max(
    parameters.minimumPrecipitationFactor,
    1 + rise * parameters.precipitationGradientPerMeter,
  );
  const rainRange = parameters.allRainCelsius - parameters.allSnowCelsius;
  const run: PointSnowpackRun = {
    temperatureShiftCelsius: temperatureShift,
    precipitationFactor,
    depthCm: new Float64Array(hours.length),
    waterMm: new Float64Array(hours.length),
    densityKgPerM3: new Float64Array(hours.length),
    snowfallMm: new Float64Array(hours.length),
    meltMm: new Float64Array(hours.length),
  };
  let waterMm = 0;
  let density = 0;
  let windSpeed = 0;
  for (const [index, hour] of hours.entries()) {
    if (index > 0 && hour.time.slice(5, 16) === '09-01T00:00') {
      waterMm = 0;
      density = 0;
    }
    windSpeed = hour.windSpeedMetresPerSecond ?? windSpeed;
    const temperature = hour.temperatureCelsius + temperatureShift;
    const snowShare = Math.min(
      1,
      Math.max(0, (parameters.allRainCelsius - temperature) / rainRange),
    );
    const snowfallMm = hour.precipitationMm * precipitationFactor * snowShare;
    run.snowfallMm[index] = snowfallMm;
    if (snowfallMm > 0) {
      const freshDensity = Math.min(
        parameters.maximumDensityKgPerM3,
        Math.max(
          parameters.minimumDensityKgPerM3,
          parameters.freshSnowDensityBase +
            parameters.freshSnowDensityPerCelsius * temperature +
            parameters.freshSnowDensityPerSqrtWind * Math.sqrt(Math.max(0, windSpeed)),
        ),
      );
      // New snow joins the pack at its own density, so the bulk density is volume-weighted.
      const volume = (waterMm > 0 ? waterMm / density : 0) + snowfallMm / freshDensity;
      waterMm += snowfallMm;
      density = waterMm / volume;
    }
    if (temperature > 0 && waterMm > 0) {
      const meltMm = Math.min(
        waterMm,
        (parameters.meltMmPerDegreeDay / 24) * temperature,
      );
      run.meltMm[index] = meltMm;
      // Meltwater held in the pack compacts it by the share of mass that melted.
      density = Math.min(
        parameters.maximumDensityKgPerM3,
        density * (1 + meltMm / waterMm),
      );
      waterMm -= meltMm;
    }
    if (waterMm <= 0) {
      waterMm = 0;
      continue;
    }
    // Overburden from half the pack's weight, and metamorphism, at the snow's
    // temperature, which cannot exceed 0 °C.
    const coldness = -Math.min(0, temperature);
    const viscosity =
      parameters.viscosityPascalSeconds *
      Math.exp(
        parameters.viscosityPerCelsius * coldness +
          parameters.viscosityPerDensity * density,
      );
    const metamorphism =
      parameters.metamorphismPerSecond *
      Math.exp(
        -parameters.metamorphismPerCelsius * coldness -
          parameters.metamorphismPerDensity *
            Math.max(0, density - parameters.metamorphismDensityKgPerM3),
      );
    const overburden = (0.5 * waterMm * gravity) / viscosity;
    density = Math.min(
      parameters.maximumDensityKgPerM3,
      density * Math.exp((overburden + metamorphism) * secondsPerHour),
    );
    run.waterMm[index] = waterMm;
    run.densityKgPerM3[index] = density;
    // mm of water over kg/m³ is metres of snow; centimetres are a hundred times that.
    run.depthCm[index] = (waterMm / density) * 100;
  }
  return run;
}
