import { describe, expect, it } from 'vitest';

import {
  borderZoneCrossings,
  buildBorderZones,
  densifyTrack,
  isNearBorder,
  largestBorderZoneKilometers,
  type BorderLine,
  type BorderZoneSettings,
} from '@/domain/borders/borderZones';
import { countryName, iso3ToIso2 } from '@/domain/borders/countryCodes';
import type { TrackCoordinate } from '@/domain/tracks/gpx';
import { geodesicDistanceMeters } from '@/domain/tracks/trackCalculations';

const settings: BorderZoneSettings = {
  defaultKilometers: 3,
  countryKilometers: { GEO: 5, ARM: 1 },
};

/** Runs east, so its left side is north. */
const eastwardLine: BorderLine = {
  coordinates: [
    [44.0, 42.0],
    [44.5, 42.0],
  ],
  left: 'GEO',
  right: 'ARM',
  startIsLineEnd: true,
  endIsLineEnd: true,
};

function entered(
  samples: readonly TrackCoordinate[],
  lines: readonly BorderLine[] = [eastwardLine],
  zoneSettings: BorderZoneSettings = settings,
): readonly (string | null)[] {
  return borderZoneCrossings(samples, buildBorderZones(lines, zoneSettings)).entered;
}

describe('border zones', () => {
  it('covers each side to its own country width', () => {
    expect(entered([[44.25, 42.04]])).toEqual(['GEO']);
    expect(entered([[44.25, 42.05]])).toEqual([]);
    expect(entered([[44.25, 41.995]])).toEqual(['ARM']);
    expect(entered([[44.25, 41.985]])).toEqual([]);
  });

  it('puts the left country on the left of the vertex order', () => {
    const reversed: BorderLine = {
      ...eastwardLine,
      coordinates: [...eastwardLine.coordinates].reverse(),
      left: 'ARM',
      right: 'GEO',
    };
    expect(entered([[44.25, 42.04]], [reversed])).toEqual(['GEO']);
  });

  it('lists the countries a track enters in order of first entry', () => {
    const track = densifyTrack(
      [
        [
          [44.25, 42.04],
          [44.25, 41.995],
        ],
      ],
      50,
    );
    expect(entered(track)).toEqual(['GEO', 'ARM']);
  });

  it('marks each passage into the zones, including a start inside one', () => {
    const zones = buildBorderZones([eastwardLine], settings);
    // North of Georgia's zone, into it, back out, and in again.
    const inAndOut = densifyTrack(
      [
        [
          [44.2, 42.06],
          [44.2, 42.03],
          [44.3, 42.06],
          [44.3, 42.03],
        ],
      ],
      50,
    );
    const { entries } = borderZoneCrossings(inAndOut, zones);
    expect(entries).toHaveLength(2);
    for (const [, latitude] of entries) {
      expect(latitude).toBeCloseTo(42.045, 2);
    }

    expect(borderZoneCrossings([[44.25, 42.04]], zones).entries).toEqual([
      [44.25, 42.04],
    ]);
  });

  it('draws no zone for a country set to 0 km', () => {
    const zones = buildBorderZones([eastwardLine], {
      ...settings,
      countryKilometers: { GEO: 5, ARM: 0 },
    });
    expect(zones.features.some((feature) => feature.properties.country === 'ARM')).toBe(
      false,
    );
  });

  it('uses the default width for an unnamed side', () => {
    expect(entered([[44.25, 41.98]], [{ ...eastwardLine, right: null }])).toEqual([
      null,
    ]);
  });

  it('fills the convex corner of a turning border', () => {
    const turningLeft: BorderLine = {
      coordinates: [
        [44, 42],
        [44.1, 42],
        [44.1, 42.1],
      ],
      left: 'ARM',
      right: 'GEO',
      startIsLineEnd: true,
      endIsLineEnd: true,
    };
    expect(entered([[44.1256, 41.9809]], [turningLeft])).toEqual(['GEO']);

    // Diagonal segments: the corner's own segments must not end its wedge.
    const valley: BorderLine = {
      coordinates: [
        [44, 42.05],
        [44.1, 42],
        [44.2, 42.05],
      ],
      left: 'ARM',
      right: 'GEO',
      startIsLineEnd: true,
      endIsLineEnd: true,
    };
    expect(entered([[44.1, 41.973]], [valley])).toEqual(['GEO']);
  });

  it('stops a zone at a meander of its own border', () => {
    // A Georgian peninsula about 1.7 km wide and 2.2 km deep pokes north into Armenia.
    const peninsula: BorderLine = {
      coordinates: [
        [44, 42],
        [44.1, 42],
        [44.1, 42.02],
        [44.12, 42.02],
        [44.12, 42],
        [44.2, 42],
      ],
      left: 'ARM',
      right: 'GEO',
      startIsLineEnd: true,
      endIsLineEnd: true,
    };
    expect(entered([[44.11, 42.01]], [peninsula])).toEqual(['GEO']);
    // In Armenia east of the peninsula: past Armenia's 1 km, within 5 km of Georgia.
    expect(entered([[44.15, 42.015]], [peninsula])).toEqual([]);
  });

  it('keeps a line end from reaching past another border leaving the same point', () => {
    const georgiaArmenia: BorderLine = {
      coordinates: [
        [44, 42],
        [44.1, 42],
      ],
      left: 'ARM',
      right: 'GEO',
      startIsLineEnd: true,
      endIsLineEnd: true,
    };
    // Southward from the tripoint, with Azerbaijan to the east.
    const georgiaAzerbaijan: BorderLine = {
      coordinates: [
        [44.1, 42],
        [44.1, 41.9],
      ],
      left: 'AZE',
      right: 'GEO',
      startIsLineEnd: true,
      endIsLineEnd: true,
    };
    expect(
      entered([[44.12, 41.98]], [georgiaArmenia, georgiaAzerbaijan], {
        defaultKilometers: 0,
        countryKilometers: { GEO: 5 },
      }),
    ).toEqual([]);
  });

  it('outlines the merged zone and drops edge parts that other pieces cover', () => {
    const turningLeft: BorderLine = {
      coordinates: [
        [44, 42],
        [44.1, 42],
        [44.1, 42.1],
      ],
      left: 'ARM',
      right: 'GEO',
      startIsLineEnd: true,
      endIsLineEnd: true,
    };
    const edges = buildBorderZones([turningLeft], settings).features.flatMap(
      ({ geometry }) => (geometry.type === 'LineString' ? [geometry.coordinates] : []),
    );
    /** Distance to the nearest edge segment, in a flat frame around `point`. */
    const nearestEdgeMeters = ([longitude, latitude]: TrackCoordinate) => {
      const metersEast = 111_320 * Math.cos((latitude * Math.PI) / 180);
      const local = ([x = 0, y = 0]: readonly number[]) =>
        [(x - longitude) * metersEast, (y - latitude) * 110_574] as const;
      return Math.min(
        ...edges.flatMap((edge) =>
          edge.slice(1).map((end, index) => {
            const [ax, ay] = local(edge[index] ?? []);
            const [bx, by] = local(end);
            const lengthSquared = (bx - ax) ** 2 + (by - ay) ** 2;
            const along =
              lengthSquared === 0
                ? 0
                : Math.min(
                    1,
                    Math.max(0, -(ax * (bx - ax) + ay * (by - ay)) / lengthSquared),
                  );
            return Math.hypot(ax + (bx - ax) * along, ay + (by - ay) * along);
          }),
        ),
      );
    };

    // Georgia's 5 km edge south of the first segment.
    expect(nearestEdgeMeters([44.05, 41.955])).toBeLessThan(100);
    // Armenia's 1 km edge north of the first segment, before the inner corner.
    expect(nearestEdgeMeters([44.05, 42.009])).toBeLessThan(100);
    // Past the inner corner that edge runs inside the second segment's piece.
    expect(nearestEdgeMeters([44.095, 42.009])).toBeGreaterThan(300);
  });

  it('rounds only real line ends, not tile cuts', () => {
    expect(entered([[44.53, 42.02]])).toEqual(['GEO']);
    expect(
      entered([[44.53, 42.02]], [{ ...eastwardLine, endIsLineEnd: false }]),
    ).toEqual([]);
  });

  it('finds a track near a border within 15 km or a wider zone', () => {
    const kilometersNorth = (kilometers: number): TrackCoordinate => [
      44.25,
      42 + kilometers / 111.195,
    ];
    expect(isNearBorder([kilometersNorth(14)], [eastwardLine], settings)).toBe(true);
    expect(isNearBorder([kilometersNorth(16)], [eastwardLine], settings)).toBe(false);
    expect(
      isNearBorder([kilometersNorth(20)], [eastwardLine], {
        ...settings,
        countryKilometers: { GEO: 25 },
      }),
    ).toBe(true);
  });

  it('densifies a track without moving its ends', () => {
    const samples = densifyTrack(
      [
        [
          [44, 42],
          [44, 42.009],
        ],
      ],
      50,
    );
    expect(samples[0]).toEqual([44, 42]);
    expect(samples.at(-1)).toEqual([44, 42.009]);
    for (let index = 1; index < samples.length; index += 1) {
      const previous = samples[index - 1];
      const current = samples[index];
      if (previous === undefined || current === undefined) throw new Error('gap');
      expect(geodesicDistanceMeters(previous, current)).toBeLessThanOrEqual(50);
    }
  });

  it('densifies across the antimeridian the short way', () => {
    const samples = densifyTrack(
      [
        [
          [179.99, 60],
          [-179.99, 60],
        ],
      ],
      50,
    );
    expect(samples.length).toBeLessThan(40);
    for (const [longitude] of samples) {
      expect(Math.abs(longitude)).toBeGreaterThanOrEqual(179.99);
    }
  });

  it('builds only the zones reaching an area, also past the antimeridian', () => {
    const area = { west: 44.24, south: 41.99, east: 44.26, north: 42.01 };
    const zones = buildBorderZones([eastwardLine], settings, area);
    expect(borderZoneCrossings([[44.25, 42.04]], zones).entered).toEqual(['GEO']);
    // Georgia's zone near the far end of the line cannot reach the area.
    expect(borderZoneCrossings([[44.45, 42.04]], zones).entered).toEqual([]);
    // A map panned once around the world reports the same area 360° east.
    const panned = buildBorderZones([eastwardLine], settings, {
      ...area,
      west: area.west + 360,
      east: area.east + 360,
    });
    expect(borderZoneCrossings([[44.25, 42.04]], panned).entered).toEqual(['GEO']);
  });

  it('keeps the full width along a long segment', () => {
    // 50 km north; Kyrgyzstan's 50 km zone lies to the west.
    const northward: BorderLine = {
      coordinates: [
        [74, 42],
        [74, 42.45],
      ],
      left: 'KGZ',
      right: 'KAZ',
      startIsLineEnd: true,
      endIsLineEnd: true,
    };
    const westOfFarEnd = (kilometers: number): TrackCoordinate => [
      74 - kilometers / (111.195 * Math.cos((42.44 * Math.PI) / 180)),
      42.44,
    ];
    const kyrgyzstan = { defaultKilometers: 0, countryKilometers: { KGZ: 50 } };
    expect(entered([westOfFarEnd(49.9)], [northward], kyrgyzstan)).toEqual(['KGZ']);
    expect(entered([westOfFarEnd(50.1)], [northward], kyrgyzstan)).toEqual([]);
  });

  it('takes the widest of the default and every country as the lookup margin', () => {
    expect(largestBorderZoneKilometers(settings)).toBe(5);
    expect(
      largestBorderZoneKilometers({ defaultKilometers: 8, countryKilometers: {} }),
    ).toBe(8);
  });
});

describe('country names', () => {
  it('names countries in the interface language', () => {
    expect(countryName('GEO', 'en')).toBe('Georgia');
    expect(countryName('GEO', 'ru')).toBe('Грузия');
    expect(countryName('ZZZ', 'en')).toBe('ZZZ');
  });

  it('has a name for every known code', () => {
    for (const [iso3, iso2] of Object.entries(iso3ToIso2)) {
      const name = countryName(iso3, 'en');
      expect(name, iso3).not.toBe(iso3);
      expect(name, iso3).not.toBe(iso2);
    }
  });
});
