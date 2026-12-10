import { describe, expect, it } from 'vitest';

import {
  simulatePointSnowpack,
  snowSeasonStartDate,
  type PointSnowWeatherHour,
} from '@/domain/weather/pointSnowModel';

/** Local `YYYY-MM-DDTHH:00` of consecutive hours from `start`, read as UTC. */
function hourTime(start: string, index: number): string {
  return new Date(Date.parse(`${start}:00Z`) + index * 3_600_000)
    .toISOString()
    .slice(0, 16);
}

/** `waterMm` of snow in the first hour at −5 °C, then `hours` more at `temperatureCelsius`. */
function snowfallThen(
  hours: number,
  temperatureCelsius: number,
  { waterMm = 10, windSpeedMetresPerSecond = 0, start = '2026-12-01T00:00' } = {},
): PointSnowWeatherHour[] {
  return [
    {
      time: start,
      temperatureCelsius: -5,
      precipitationMm: waterMm,
      windSpeedMetresPerSecond,
    },
    ...Array.from({ length: hours }, (_, index) => ({
      time: hourTime(start, index + 1),
      temperatureCelsius,
      precipitationMm: 0,
      windSpeedMetresPerSecond: 0,
    })),
  ];
}

describe('simulatePointSnowpack', () => {
  it('lays fresh snow lighter in calm cold air and denser in wind', () => {
    // 109 + 6 · (−5) = 79 kg/m³ calm; 26 · √9 = 78 kg/m³ more in a 9 m/s wind.
    const calm = simulatePointSnowpack(snowfallThen(0, -5), 1_000, 1_000);
    const windy = simulatePointSnowpack(
      snowfallThen(0, -5, { windSpeedMetresPerSecond: 9 }),
      1_000,
      1_000,
    );

    expect(calm.depthCm[0]).toBeCloseTo(1_000 / 79, 0);
    expect(windy.depthCm[0]).toBeCloseTo(1_000 / 157, 0);
  });

  it('keeps the last known wind through an hour the model omits', () => {
    const hours: PointSnowWeatherHour[] = [
      {
        time: '2026-12-01T00:00',
        temperatureCelsius: -5,
        precipitationMm: 0,
        windSpeedMetresPerSecond: 9,
      },
      {
        time: '2026-12-01T01:00',
        temperatureCelsius: -5,
        precipitationMm: 10,
        windSpeedMetresPerSecond: null,
      },
    ];

    expect(simulatePointSnowpack(hours, 1_000, 1_000).depthCm[1]).toBeCloseTo(
      1_000 / 157,
      0,
    );
  });

  it('settles a deep pack faster than a shallow one under its own weight', () => {
    const tenDays = 10 * 24;
    const shallow = simulatePointSnowpack(snowfallThen(tenDays, -5), 1_000, 1_000);
    const deep = simulatePointSnowpack(
      snowfallThen(tenDays, -5, { waterMm: 200 }),
      1_000,
      1_000,
    );

    // Both start at 79 kg/m³ and densify; twenty times the water ends up less than
    // twenty times as deep.
    expect(shallow.depthCm.at(-1)).toBeLessThan(shallow.depthCm[0] ?? 0);
    expect(shallow.waterMm.at(-1)).toBe(10);
    expect((deep.depthCm.at(-1) ?? 0) / (shallow.depthCm.at(-1) ?? 1)).toBeLessThan(20);
  });

  it('melts 3 mm of water per degree-day above freezing until no snow is left', () => {
    // At +4 °C, 0.5 mm melts each hour: 10 mm lasts 20 hours.
    const run = simulatePointSnowpack(snowfallThen(24, 4), 1_000, 1_000);

    expect(run.depthCm[19]).toBeGreaterThan(0);
    expect(run.depthCm[20]).toBe(0);
    expect(run.densityKgPerM3[20]).toBe(0);
    expect(run.meltMm.reduce((total, value) => total + value, 0)).toBeCloseTo(10);
  });

  it('starts a new season without snow at local 1 September', () => {
    const run = simulatePointSnowpack(
      snowfallThen(3, -5, { start: '2026-08-31T22:00' }),
      1_000,
      1_000,
    );

    // 22:00 and 23:00 hold the old season's snow; midnight starts the new one.
    expect(run.waterMm[1]).toBe(10);
    expect(run.waterMm[2]).toBe(0);
    expect(run.depthCm[3]).toBe(0);
  });

  it("moves the cell's weather to the point's height", () => {
    // +3 °C at a 1,000 m cell is −3.5 °C at 2,000 m, with 50% more precipitation.
    const run = simulatePointSnowpack(
      [
        {
          time: '2026-12-01T00:00',
          temperatureCelsius: 3,
          precipitationMm: 10,
          windSpeedMetresPerSecond: 0,
        },
      ],
      2_000,
      1_000,
    );

    expect(run.temperatureShiftCelsius).toBeCloseTo(-6.5);
    expect(run.precipitationFactor).toBeCloseTo(1.5);
    expect(run.snowfallMm[0]).toBeCloseTo(15);
  });
});

describe('snowSeasonStartDate', () => {
  it('starts the snow season on the 1 September before a date', () => {
    expect(snowSeasonStartDate('2026-12-05')).toBe('2026-09-01');
    expect(snowSeasonStartDate('2026-09-01')).toBe('2026-09-01');
    expect(snowSeasonStartDate('2027-03-10')).toBe('2026-09-01');
  });
});
