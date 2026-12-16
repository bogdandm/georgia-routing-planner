import { describe, expect, it } from 'vitest';

import {
  simulateFreshSnowDepth,
  simulatePointSnowpack,
  simulateSnowDepth,
  snowClearedIndex,
  type PointSnowWeatherHour,
} from '@/domain/weather/pointSnowModel';

function weatherHours(
  length: number,
  weather: (index: number) => Partial<PointSnowWeatherHour>,
  start = '2026-12-01T00:00',
) {
  const first = Date.parse(`${start}:00Z`);
  return Array.from({ length }, (_, i) => ({
    time: new Date(first + i * 3_600_000).toISOString().slice(0, 16),
    temperatureCelsius: -5,
    precipitationMm: 0,
    relativeHumidityPercent: 90,
    shortwaveRadiationWattsPerSquareMeter: 0,
    ...weather(i),
  }));
}

/** Route and point consumers must get identical depths at every covered hour. */
function simulate(
  length: number,
  weather: (index: number) => Partial<PointSnowWeatherHour>,
  rise = 0,
  start?: string,
) {
  const hours = weatherHours(length, weather, start);
  const run = simulatePointSnowpack(hours, 2000 + rise, 2000);
  expect(simulateSnowDepth(hours, 2000 + rise, 2000)).toEqual(run.depthCm);
  expect(simulateFreshSnowDepth(hours, 2000 + rise, 2000)).toEqual(run.freshWeekCm);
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

  it('keeps the August pack beneath new September snow', () => {
    const run = simulate(
      4,
      (i) => ({ precipitationMm: i === 0 ? 10 : i === 2 ? 3 : 0 }),
      0,
      '2026-08-31T22:00',
    );
    expect([...run.waterMm]).toEqual([10, 10, 13, 13]);
    expect(run.layersByHour.get(2)).toHaveLength(2);
  });
});

describe('fresh snow', () => {
  it('uses fresh density and the surviving layers at the current hour, not the forecast', () => {
    const hours = weatherHours(170, (i) => ({
      temperatureCelsius: -15,
      precipitationMm: i === 1 ? 1 : i === 97 ? 2 : i === 145 ? 3 : i === 169 ? 8 : 0,
    }));
    const run = simulatePointSnowpack(hours, 2000, 2000, 168);
    const layers = run.layersByHour.get(168);
    const day = layers?.[2]?.thicknessCm ?? 0;
    const threeDays = day + (layers?.[1]?.thicknessCm ?? 0);
    expect(run.fresh.map(({ hours, fallenCm }) => [hours, fallenCm])).toEqual([
      [24, 6],
      [72, 10],
      [168, 12],
    ]);
    expect(run.fresh[0]?.retainedCm).toBeCloseTo(day, 8);
    expect(run.fresh[1]?.retainedCm).toBeCloseTo(threeDays, 8);
    expect(run.fresh[2]?.retainedCm).toBe(run.depthCm[168]);
    expect(run.freshWeekCm[168]).toBeCloseTo(run.fresh[2]?.retainedCm ?? NaN, 8);
    expect(run.freshWeekCm[169]).toBeGreaterThan(run.depthCm[168] ?? Infinity);
  });

  it('expires deposits within a mixed layer proportionally after refreezing and melt', () => {
    const run = simulate(170, (i) => ({
      temperatureCelsius: i === 2 || i === 3 ? 3 : -20,
      precipitationMm: i === 0 ? 10 : i === 1 ? 5 : i === 2 ? 30 : 0,
    }));
    expect(run.freshWeekCm.slice(0, 167).every(Number.isNaN)).toBe(true);
    expect(run.freshWeekCm[167]).toBe(run.depthCm[167]);
    // At hour 1 the older deposit had already settled; 5 mm then added 10 cm.
    const fraction = 10 / ((run.depthCm[0] ?? 0) + 10);
    expect(run.freshWeekCm[168]).toBeCloseTo((run.depthCm[168] ?? 0) * fraction, 8);
    expect(run.depthCm[169]).toBeGreaterThan(0);
    expect(run.fresh).toEqual([
      { hours: 24, fallenCm: 0, retainedCm: 0 },
      { hours: 72, fallenCm: 0, retainedCm: 0 },
      { hours: 168, fallenCm: 0, retainedCm: 0 },
    ]);
  });

  it('keeps fallen snow after a complete thaw and omits uncovered windows', () => {
    const hours = weatherHours(25, (i) => ({
      temperatureCelsius: i === 24 ? 15 : -15,
      precipitationMm: i === 23 ? 0.1 : 0,
    }));
    expect(simulatePointSnowpack(hours, 0, 0, 22).fresh).toEqual([]);
    expect(simulatePointSnowpack(hours, 0, 0).fresh).toEqual([
      { hours: 24, fallenCm: 0.2, retainedCm: 0 },
    ]);
    expect(simulateFreshSnowDepth(hours, 0, 0).every(Number.isNaN)).toBe(true);
  });

  it('preserves the younger share when the layer limit forces a merge across the cutoff', () => {
    const run = simulate(242, (i) => ({
      // The week before hour 241 starts at 74, between the two thin deposits.
      precipitationMm: i % 24 !== 1 ? 0 : i === 73 || i === 97 ? 0.1 : 20,
    }));
    const before = run.layersByHour.get(240);
    const after = run.layersByHour.get(241);
    const older = before?.[3]?.thicknessCm ?? 0;
    const younger = before?.[4]?.thicknessCm ?? 0;
    const merged = after?.[3]?.thicknessCm ?? 0;
    const top = (after ?? [])
      .slice(4)
      .reduce((sum, layer) => sum + layer.thicknessCm, 0);
    expect(merged).toBeGreaterThan(younger);
    expect(run.freshWeekCm[241]).toBeCloseTo(
      top + (merged * younger) / (older + younger),
      8,
    );
  });
});

describe('seeded start', () => {
  it('starts at the seeded midnight, keeps the old layer and never counts it as fresh', () => {
    const hours = weatherHours(200, (i) => ({
      temperatureCelsius: -10,
      precipitationMm: i === 100 ? 2 : 0,
    }));
    const start = { index: 24, depthCm: 50 };
    const run = simulatePointSnowpack(hours, 2000, 2000, 199, start);
    expect(simulateSnowDepth(hours, 2000, 2000, start)).toEqual(run.depthCm);
    expect(run.depthCm.slice(0, 24).every(Number.isNaN)).toBe(true);
    expect(run.depthCm[24]).toBe(50);
    expect(run.depthCm[99]).toBeGreaterThan(40);
    expect(run.depthCm[99]).toBeLessThan(50);
    const week = run.fresh.find(({ hours: window }) => window === 168);
    expect(week?.retainedCm).toBeGreaterThan(0);
    // Only the one snowfall remains fresh, not the seeded layer below it.
    expect(week?.retainedCm).toBeLessThan((run.depthCm[199] ?? 0) - 30);
  });
});

describe('snowClearedIndex', () => {
  const start = '2026-07-01T01:00';

  it('requires a full rolling month at +6 °C after elevation adjustment', () => {
    const hours = weatherHours(
      744,
      (i) => ({
        temperatureCelsius: i < 24 ? 5 : 11,
        shortwaveRadiationWattsPerSquareMeter: 300,
      }),
      start,
    );
    expect(snowClearedIndex(hours, 2000, 1000, '2026-07-31')).toBeNull();
    expect(hours[snowClearedIndex(hours, 2000, 1000, '2026-08-01') ?? -1]?.time).toBe(
      '2026-08-01T00:00',
    );
    expect(snowClearedIndex(hours, 2001, 1000, '2026-08-01')).toBeNull();
  });

  it('does not accept a bare surface while the metre of old snow survives', () => {
    const hours = weatherHours(720, () => ({ temperatureCelsius: 12 }), start);
    expect(snowClearedIndex(hours, 0, 0, '2026-07-31')).toBeNull();
  });

  it('requires a common zero at midnight and never borrows the forecast thaw', () => {
    const hours = weatherHours(
      744,
      (i) => ({
        temperatureCelsius: i === 719 ? -5 : 15,
        precipitationMm: i === 719 ? 2 : 0,
      }),
      start,
    );
    expect(snowClearedIndex(hours.slice(0, 719), 0, 0, '2026-07-31')).toBeNull();
    expect(snowClearedIndex(hours, 0, 0, '2026-07-31')).toBeNull();
    expect(hours[snowClearedIndex(hours, 0, 0, '2026-08-01') ?? -1]?.time).toBe(
      '2026-08-01T00:00',
    );
  });

  it('does not treat the end of a partial day as midnight', () => {
    const hours = weatherHours(
      720,
      () => ({ temperatureCelsius: 15 }),
      '2026-07-01T00:00',
    );
    expect(snowClearedIndex(hours, 0, 0, '2026-07-31')).toBeNull();
  });
});
