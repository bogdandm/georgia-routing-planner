import { describe, expect, it } from 'vitest';

import {
  simulatePointSnowpack,
  simulateSnowDepth,
  snowSeasonStartDate,
  type PointSnowWeatherHour,
} from '@/domain/weather/pointSnowModel';

/** Synthetic hourly inputs; both consumers must get identical depths at every hour. */
function simulate(
  length: number,
  weather: (index: number) => Partial<PointSnowWeatherHour>,
  rise = 0,
  start = '2026-12-01T00:00',
) {
  const hours = Array.from({ length }, (_, i) => ({
    time: new Date(Date.parse(`${start}:00Z`) + i * 3_600_000)
      .toISOString()
      .slice(0, 16),
    temperatureCelsius: -5,
    precipitationMm: 0,
    relativeHumidityPercent: 90,
    shortwaveRadiationWattsPerSquareMeter: 0,
    ...weather(i),
  }));
  const run = simulatePointSnowpack(hours, 2000 + rise, 2000);
  expect(simulateSnowDepth(hours, 2000 + rise, 2000)).toEqual(run.depthCm);
  for (const [i, layers] of run.layersByHour) {
    const thickness = layers.reduce((sum, layer) => sum + layer.thicknessCm, 0);
    const water = layers.reduce(
      (sum, layer) => sum + (layer.thicknessCm * layer.densityKgPerM3) / 100,
      0,
    );
    expect(run.depthCm[i]).toBeCloseTo(thickness, 8);
    expect(run.waterMm[i]).toBeCloseTo(water, 8);
  }
  return run;
}

describe('simulatePointSnowpack', () => {
  it('warms and drains a cold column faster in strong sunlight, only above +1 °C', () => {
    const thaw = (radiation: number, temperature = 5) =>
      simulate(72, (i) => ({
        precipitationMm: i === 0 ? 50 : 0,
        temperatureCelsius: i < 48 ? -5 : temperature,
        shortwaveRadiationWattsPerSquareMeter: i < 48 ? 0 : radiation,
      }));
    const sunny = thaw(600);
    expect(sunny.depthCm[47]).toBeCloseTo(33.1101552, 5);
    expect(sunny.depthCm[71]).toBeCloseTo(12.0953672, 5);
    expect(sunny.waterMm[71]).toBeCloseTo(34.0270597, 5);
    expect(sunny.densityKgPerM3[71]).toBeCloseTo(281.32308, 5);
    expect(thaw(90).waterMm[71]).toBeCloseTo(49.3645784, 5);
    expect(thaw(600, 1).meltMm.every((melt) => melt === 0)).toBe(true);
  });

  it('merges adjacent layers without losing snow or changing earlier profiles', () => {
    const run = simulate(
      288,
      (i) => ({
        precipitationMm: i % 24 === 1 ? 10 : 0,
        shortwaveRadiationWattsPerSquareMeter: i % 24 === 12 ? 420 : 0,
      }),
      500,
    );
    expect(run.depthCm[287]).toBeCloseTo(81.3251543, 5);
    expect(run.waterMm[287]).toBeCloseTo(150, 5);
    expect(run.densityKgPerM3[287]).toBeCloseTo(184.4447777, 5);
    expect(run.layersByHour.size).toBe(13);
    expect(run.layersByHour.get(24)).toHaveLength(1);
    expect(run.layersByHour.get(287)).toHaveLength(10);
    for (const layers of run.layersByHour.values())
      expect(layers.length).toBeLessThanOrEqual(10);
  });

  it('warms lower terrain more by day without reducing precipitation', () => {
    const run = simulate(
      72,
      (i) => ({
        temperatureCelsius: i < 48 ? -10 : 1,
        precipitationMm: i === 1 || i === 30 ? 12 : 0,
        shortwaveRadiationWattsPerSquareMeter: i % 24 >= 9 && i % 24 <= 17 ? 450 : 0,
      }),
      -1004,
    );
    expect(run.precipitationFactor).toBe(1);
    expect(run.temperatureCelsius[0]).toBeCloseTo(-10 + 4.016, 5);
    expect(run.temperatureCelsius[12]).toBeCloseTo(-10 + 6.024, 5);
    expect(run.depthCm[71]).toBeCloseTo(8.3568464, 5);
    expect(run.waterMm[71]).toBeCloseTo(16.973965, 5);
  });

  it('drains bare rain but deposits snow in drier air at the same temperature', () => {
    const run = simulate(2, (i) => ({
      temperatureCelsius: 1.5,
      precipitationMm: 10,
      relativeHumidityPercent: i === 0 ? 100 : 60,
    }));
    expect([...run.snowfallMm]).toEqual([0, 10]);
    expect([...run.waterMm]).toEqual([0, 10]);
    expect(run.layersByHour.get(0)).toEqual([]);
  });

  it('refreezes rain in cold snow and retains liquid beyond the gross melt', () => {
    const run = simulate(3, (i) => ({
      temperatureCelsius: i === 0 ? -20 : 3,
      precipitationMm: i === 0 ? 50 : i === 1 ? 30 : 0,
    }));
    // Even filling 3% of the entire layer volume cannot explain the gain without freezing.
    expect(run.waterMm[1]).toBeGreaterThan(50 + 0.3 * (run.depthCm[1] ?? 0));
    expect(run.waterMm[1]).toBeLessThan(80);
    expect(run.snowfallMm[1]).toBe(0);
    expect(run.meltMm[1]).toBe(0);
    expect(run.meltMm[2]).toBeCloseTo(0.12);
  });

  it('reports only the remaining ice as gross melt when all layers disappear', () => {
    const run = simulate(
      4,
      (i) => ({
        temperatureCelsius: i < 2 ? -5 : 15,
        precipitationMm: i < 2 ? 0.1 : 0,
      }),
      0,
      '2026-12-01T23:00',
    );
    expect(run.layersByHour.get(1)).toHaveLength(2);
    expect(run.meltMm[2]).toBeCloseTo(0.2);
    expect(run.densityKgPerM3[2]).toBe(0);
    expect(run.layersByHour.get(3)).toEqual([]);
  });

  it('settles a deep pack faster than a shallow one under its own weight', () => {
    const settled = (mm: number) =>
      simulate(241, (i) => ({ precipitationMm: i === 0 ? mm : 0 }));
    const shallow = settled(10);
    const deep = settled(200);
    expect(shallow.depthCm.at(-1)).toBeLessThan(shallow.depthCm[0] ?? 0);
    expect(shallow.waterMm.at(-1)).toBe(10);
    expect((deep.depthCm.at(-1) ?? 0) / (shallow.depthCm.at(-1) ?? 1)).toBeLessThan(20);
  });

  it('resets before processing midnight snowfall on local 1 September', () => {
    const run = simulate(
      4,
      (i) => ({ precipitationMm: i === 0 ? 10 : i === 2 ? 3 : 0 }),
      0,
      '2026-08-31T22:00',
    );
    expect([...run.waterMm]).toEqual([10, 10, 3, 3]);
    expect(run.layersByHour.get(2)).toHaveLength(1);
    expect(run.depthCm[2]).toBe(simulate(1, () => ({ precipitationMm: 3 })).depthCm[0]);
  });
});

describe('snowSeasonStartDate', () => {
  it('starts the snow season on the 1 September before a date', () => {
    expect(snowSeasonStartDate('2026-12-05')).toBe('2026-09-01');
    expect(snowSeasonStartDate('2026-09-01')).toBe('2026-09-01');
    expect(snowSeasonStartDate('2027-03-10')).toBe('2026-09-01');
  });
});
