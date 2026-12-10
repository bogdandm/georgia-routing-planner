import { describe, expect, it } from 'vitest';

import { simulatePointSnowDepth } from '@/domain/weather/pointSnowModel';

/** `waterMm` of snow in the first hour at −5 °C, then `hours` more at `temperatureCelsius`. */
function snowfallThen(
  hours: number,
  temperatureCelsius: number,
  { waterMm = 10, windSpeedMetresPerSecond = 0 } = {},
) {
  return [
    { temperatureCelsius: -5, precipitationMm: waterMm, windSpeedMetresPerSecond },
    ...Array.from({ length: hours }, () => ({
      temperatureCelsius,
      precipitationMm: 0,
      windSpeedMetresPerSecond: 0,
    })),
  ];
}

describe('simulatePointSnowDepth', () => {
  it('lays fresh snow lighter in calm cold air and denser in wind', () => {
    // 109 + 6 · (−5) = 79 kg/m³ calm; 26 · √9 = 78 kg/m³ more in a 9 m/s wind.
    const [calm] = simulatePointSnowDepth(snowfallThen(0, -5), 1_000, 1_000);
    const [windy] = simulatePointSnowDepth(
      snowfallThen(0, -5, { windSpeedMetresPerSecond: 9 }),
      1_000,
      1_000,
    );

    expect(calm).toBeCloseTo(1_000 / 79, 0);
    expect(windy).toBeCloseTo(1_000 / 157, 0);
  });

  it('settles a deep pack faster than a shallow one under its own weight', () => {
    const tenDays = 10 * 24;
    const shallow = simulatePointSnowDepth(snowfallThen(tenDays, -5), 1_000, 1_000);
    const deep = simulatePointSnowDepth(
      snowfallThen(tenDays, -5, { waterMm: 200 }),
      1_000,
      1_000,
    );

    // Both start at 79 kg/m³ and densify; twenty times the water ends up less than
    // twenty times as deep.
    expect(shallow.at(-1)).toBeLessThan(shallow[0] ?? 0);
    expect((deep.at(-1) ?? 0) / (shallow.at(-1) ?? 1)).toBeLessThan(20);
  });

  it('melts 3 mm of water per degree-day above freezing until no snow is left', () => {
    // At +4 °C, 0.5 mm melts each hour: 10 mm lasts 20 hours.
    const depths = simulatePointSnowDepth(snowfallThen(24, 4), 1_000, 1_000);

    expect(depths[19]).toBeGreaterThan(0);
    expect(depths[20]).toBe(0);
    expect(depths.at(-1)).toBe(0);
  });
});
