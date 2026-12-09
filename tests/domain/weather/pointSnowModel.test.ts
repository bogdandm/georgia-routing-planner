import { describe, expect, it } from 'vitest';

import { simulatePointSnowDepth } from '@/domain/weather/pointSnowModel';

/** 10 mm of snow in the first hour at −5 °C, then `hours` more at `temperatureCelsius`. */
function snowfallThen(hours: number, temperatureCelsius: number) {
  return [
    { temperatureCelsius: -5, precipitationMm: 10 },
    ...Array.from({ length: hours }, () => ({
      temperatureCelsius,
      precipitationMm: 0,
    })),
  ];
}

describe('simulatePointSnowDepth', () => {
  it('lays fresh snow 10 cm deep per 10 mm of water and settles it over weeks', () => {
    const depths = simulatePointSnowDepth(snowfallThen(30 * 24, -5), 1_000, 1_000);

    expect(depths[0]).toBeCloseTo(10, 0);
    // After 30 cold dry days the density has covered 1 − 1/e of the way to 300 kg/m³.
    expect(depths.at(-1)).toBeCloseTo(1_000 / (300 - 200 / Math.E), 1);
  });

  it('melts 3 mm of water per degree-day above freezing until no snow is left', () => {
    // At +4 °C, 0.5 mm melts each hour: 10 mm lasts 20 hours.
    const depths = simulatePointSnowDepth(snowfallThen(24, 4), 1_000, 1_000);

    expect(depths[19]).toBeGreaterThan(0);
    expect(depths[20]).toBe(0);
    expect(depths.at(-1)).toBe(0);
  });
});
