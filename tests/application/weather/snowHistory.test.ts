import { describe, expect, it, vi } from 'vitest';

import type { SnowForcingGateway } from '@/application/ports/WeatherForecastGateway';
import { loadSnowHistory, snowClearance } from '@/application/weather/snowHistory';

const input = {
  coordinates: [
    { latitude: 42, longitude: 43 },
    { latitude: 42, longitude: 44 },
  ],
  elevations: [1000, 1500],
  model: 'ecmwf_ifs',
  firstDate: '2026-07-20',
  endDate: '2026-07-27',
} as const;

function history(start: string, end: string, temperatureCelsius: number) {
  const count = (Date.parse(end) - Date.parse(start)) / 3_600_000 + 24;
  return {
    cellElevationMeters: 1000,
    hours: Array.from({ length: count }, (_, i) => ({
      time: new Date(Date.parse(start) + i * 3_600_000).toISOString().slice(0, 16),
      temperatureCelsius,
      precipitationMm: 0,
      relativeHumidityPercent: 90,
      shortwaveRadiationWattsPerSquareMeter: 0,
    })),
  };
}

const signal = new AbortController().signal;

describe('adaptive snow weather', () => {
  it('extends just the cold cell without reloading the forecast or changing cell order', async () => {
    const fetchSnowForcing = vi.fn<SnowForcingGateway['fetchSnowForcing']>(
      ({ coordinates, startDate, endDate }) =>
        Promise.resolve(
          coordinates.map((c) =>
            history(
              startDate,
              endDate,
              c.longitude === 44 && endDate === input.endDate ? -10 : 22,
            ),
          ),
        ),
    );
    const [warm, cold] = await loadSnowHistory({ fetchSnowForcing }, input, signal);
    expect(
      fetchSnowForcing.mock.calls.map(([r]) => [r.startDate, r.endDate, r.coordinates]),
    ).toEqual([
      ['2026-06-20', '2026-07-27', input.coordinates],
      ['2026-03-22', '2026-06-19', [input.coordinates[1]]],
    ]);
    expect(warm?.hours).toHaveLength(38 * 24);
    expect(cold?.hours).toHaveLength(128 * 24);
    expect(cold?.cover).toBe('seasonal');
    expect(cold?.hours.at(-1)?.temperatureCelsius).toBe(-10);
    if (!cold) throw new Error('Missing second cell');
    expect(snowClearance(cold, 1500, input.firstDate, true)).toEqual({
      cover: 'glacier',
      clearedIndex: null,
    });
    expect(snowClearance(cold, 1500, input.firstDate, false).cover).toBe('seasonal');
    expect(snowClearance(cold, 1000, input.firstDate, false).cover).toBe('seasonal');
  });

  it('loads only a month over ice and stops at one year on cold land', async () => {
    const fetchSnowForcing = vi.fn<SnowForcingGateway['fetchSnowForcing']>(
      ({ coordinates, startDate, endDate }) =>
        Promise.resolve(coordinates.map(() => history(startDate, endDate, -5))),
    );
    const [ice, land] = await loadSnowHistory(
      { fetchSnowForcing },
      {
        ...input,
        elevations: [null, 4000],
        firstDate: '2026-02-01',
        endDate: '2026-02-08',
      },
      signal,
    );
    expect(ice?.cover).toBe('glacier');
    expect(ice?.hours).toHaveLength(38 * 24);
    expect(land?.cover).toBe('unknown');
    expect(land?.hours).toHaveLength(373 * 24);
    expect(land?.hours[0]?.time).toBe('2025-02-01T00:00');
    if (!land) throw new Error('Missing land cell');
    expect(snowClearance(land, 3000, '2026-02-01', false)).toEqual({
      cover: 'unknown',
      clearedIndex: null,
    });
  });

  it('keeps the recent window fresh-only when older weather fails', async () => {
    const fetchSnowForcing = vi.fn<SnowForcingGateway['fetchSnowForcing']>(
      ({ coordinates, startDate, endDate }) =>
        endDate === input.endDate
          ? Promise.resolve(coordinates.map(() => history(startDate, endDate, -5)))
          : Promise.reject(new Error('rate limited')),
    );
    const [land] = await loadSnowHistory({ fetchSnowForcing }, input, signal);
    expect(fetchSnowForcing).toHaveBeenCalledTimes(2);
    expect(land).toMatchObject({ cover: 'unknown', clearedIndex: null });
    expect(land?.hours[0]?.time).toBe('2026-06-20T00:00');

    fetchSnowForcing.mockRejectedValue(new Error('rate limited'));
    await expect(loadSnowHistory({ fetchSnowForcing }, input, signal)).rejects.toThrow(
      'rate limited',
    );
  });

  it('never transfers a warm start across an archive gap', async () => {
    const fetchSnowForcing = vi.fn<SnowForcingGateway['fetchSnowForcing']>(
      ({ coordinates, startDate, endDate }) =>
        Promise.resolve(
          coordinates.map(() =>
            endDate === input.endDate
              ? history(startDate, endDate, -4)
              : history(startDate, '2026-06-17', 25),
          ),
        ),
    );
    const [land] = await loadSnowHistory({ fetchSnowForcing }, input, signal);
    expect(land?.cover).toBe('unknown');
    expect(land?.hours[0]?.time).toBe('2026-06-20T00:00');
  });

  it('uses local summer in the southern hemisphere and stops expansion on cancellation', async () => {
    const controller = new AbortController();
    const fetchSnowForcing = vi.fn<SnowForcingGateway['fetchSnowForcing']>(
      ({ startDate, endDate }) => {
        controller.abort();
        return Promise.resolve([history(startDate, endDate, -5)]);
      },
    );
    await expect(
      loadSnowHistory(
        { fetchSnowForcing },
        {
          ...input,
          coordinates: [{ latitude: -42, longitude: 170 }],
          elevations: [1500],
          firstDate: '2026-01-25',
          endDate: '2026-02-01',
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSnowForcing.mock.calls.map(([r]) => r.startDate)).toEqual([
      '2025-12-26',
    ]);
  });
});
