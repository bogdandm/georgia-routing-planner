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
  readonly temperatureCelsius: number;
  readonly precipitationMm: number;
  readonly windSpeedMetresPerSecond: number;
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
  const rainRange = parameters.allRainCelsius - parameters.allSnowCelsius;
  // Snow water equivalent in mm, which is also kg per m², and its bulk density.
  let waterMm = 0;
  let density = 0;
  return hours.map(
    ({ temperatureCelsius, precipitationMm, windSpeedMetresPerSecond }) => {
      const temperature = temperatureCelsius + temperatureShift;
      const snowShare = Math.min(
        1,
        Math.max(0, (parameters.allRainCelsius - temperature) / rainRange),
      );
      const snowfallMm = precipitationMm * precipitationFactor * snowShare;
      if (snowfallMm > 0) {
        const freshDensity = Math.min(
          parameters.maximumDensityKgPerM3,
          Math.max(
            parameters.minimumDensityKgPerM3,
            parameters.freshSnowDensityBase +
              parameters.freshSnowDensityPerCelsius * temperature +
              parameters.freshSnowDensityPerSqrtWind *
                Math.sqrt(Math.max(0, windSpeedMetresPerSecond)),
          ),
        );
        // New snow joins the pack at its own density, so the bulk density is volume-weighted.
        const volume =
          (waterMm > 0 ? waterMm / density : 0) + snowfallMm / freshDensity;
        waterMm += snowfallMm;
        density = waterMm / volume;
      }
      if (temperature > 0 && waterMm > 0) {
        const meltMm = Math.min(
          waterMm,
          (parameters.meltMmPerDegreeDay / 24) * temperature,
        );
        // Meltwater held in the pack compacts it by the share of mass that melted.
        density = Math.min(
          parameters.maximumDensityKgPerM3,
          density * (1 + meltMm / waterMm),
        );
        waterMm -= meltMm;
      }
      if (waterMm <= 0) {
        waterMm = 0;
        return 0;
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
      // mm of water over kg/m³ is metres of snow; centimetres are a hundred times that.
      return (waterMm / density) * 100;
    },
  );
}
