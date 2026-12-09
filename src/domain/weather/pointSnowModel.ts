/**
 * A degree-day snowpack at one point, driven by the hourly weather of the model grid
 * cell around it. Grid cells average the terrain over kilometres, so a valley and the
 * ridge above it share one cell height; this model moves the cell's weather to the
 * point's own elevation and keeps its own snowpack there.
 *
 * Calibrated on one hike from Borjomi on 5 December 2026: 0–15 cm near 940 m,
 * about knee-deep near 1,900 m, and fresh, barely settled snow on top.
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
  freshSnowDensityKgPerM3: 100,
  settledSnowDensityKgPerM3: 300,
  /** The bulk density approaches the settled one with this e-folding time. */
  settlingDays: 30,
} as const;

export interface PointSnowWeatherHour {
  readonly temperatureCelsius: number;
  readonly precipitationMm: number;
}

/**
 * Snow depth in centimetres after each hour, starting without snow, at a point
 * `elevationMeters` high whose weather comes from a cell `cellElevationMeters` high.
 */
export function simulatePointSnowDepth(
  hours: readonly PointSnowWeatherHour[],
  elevationMeters: number,
  cellElevationMeters: number,
): readonly number[] {
  const parameters = pointSnowModelParameters;
  const rise = elevationMeters - cellElevationMeters;
  const temperatureShift = -rise * parameters.temperatureLapseCelsiusPerMeter;
  const precipitationFactor = Math.max(
    parameters.minimumPrecipitationFactor,
    1 + rise * parameters.precipitationGradientPerMeter,
  );
  const settlingPerHour = 1 - Math.exp(-1 / (parameters.settlingDays * 24));
  const rainRange = parameters.allRainCelsius - parameters.allSnowCelsius;
  // Snow water equivalent in mm, which is also kg per m².
  let waterMm = 0;
  let density: number = parameters.freshSnowDensityKgPerM3;
  return hours.map(({ temperatureCelsius, precipitationMm }) => {
    const temperature = temperatureCelsius + temperatureShift;
    const snowShare = Math.min(
      1,
      Math.max(0, (parameters.allRainCelsius - temperature) / rainRange),
    );
    const snowfallMm = precipitationMm * precipitationFactor * snowShare;
    if (snowfallMm > 0) {
      // New snow joins the pack at fresh density, so the bulk density is volume-weighted.
      const volume =
        waterMm / density + snowfallMm / parameters.freshSnowDensityKgPerM3;
      waterMm += snowfallMm;
      density = waterMm / volume;
    }
    if (temperature > 0) {
      waterMm = Math.max(
        0,
        waterMm - (parameters.meltMmPerDegreeDay / 24) * temperature,
      );
    }
    if (waterMm <= 0) {
      density = parameters.freshSnowDensityKgPerM3;
      return 0;
    }
    density += (parameters.settledSnowDensityKgPerM3 - density) * settlingPerHour;
    // mm of water over kg/m³ is metres of snow; centimetres are a hundred times that.
    return (waterMm / density) * 100;
  });
}
