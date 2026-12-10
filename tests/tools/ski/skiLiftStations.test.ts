import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { readSkiLiftStations } from '../../../tools/ski/buildSkiRuns';

const liftGeometry = {
  type: 'LineString',
  coordinates: [
    [44.48, 42.47],
    [44.49, 42.48],
  ],
};

function station(liftId?: string, name = ' ', coordinates = [44.485, 42.475, 2150]) {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates },
    properties: {
      type: 'spot',
      spotType: 'lift_station',
      liftId,
      name,
      position: 'mid',
    },
  };
}

function lift(id: string, liftType: string, stations: ReturnType<typeof station>[]) {
  return {
    type: 'Feature',
    geometry: liftGeometry,
    properties: { type: 'lift', id, liftType, stations },
  };
}

async function collect(...lifts: ReturnType<typeof lift>[]) {
  const lines = [
    '{"type":"FeatureCollection","features":[',
    lifts.map((feature) => JSON.stringify(feature)).join('\n,\n'),
    ']}',
  ].join('\n');
  const stations = [];
  for await (const point of readSkiLiftStations(Readable.from(lines.split('\n')))) {
    stations.push(point);
  }
  return stations;
}

describe('OpenSkiData lift station features', () => {
  it('uses the linked lift type at the explicit point and strips upstream metadata', async () => {
    const stations = await collect(
      lift('chair', 'chair_lift', [station('chair', ' Mid ')]),
    );
    expect(stations[0]).toEqual({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [44.485, 42.475] },
      properties: { lift_type: 'chair_lift', name: 'Mid' },
    });
    expect(stations.slice(1).map((feature) => feature.geometry.coordinates)).toEqual(
      liftGeometry.coordinates,
    );
  });

  it('derives both ends of a lift without explicit stations', async () => {
    const stations = await collect(lift('chair', 'chair_lift', []));
    expect(stations.map((feature) => feature.geometry.coordinates)).toEqual(
      liftGeometry.coordinates,
    );
    expect(stations.map((feature) => feature.properties)).toEqual([
      { lift_type: 'chair_lift' },
      { lift_type: 'chair_lift' },
    ]);
  });

  it('keeps a nearby explicit station and only derives the missing end', async () => {
    const lower = [44.4801, 42.4701];
    const stations = await collect(
      lift('chair', 'chair_lift', [station('chair', 'Lower', lower)]),
    );
    expect(stations.map((feature) => feature.geometry.coordinates)).toEqual([
      lower,
      liftGeometry.coordinates[1],
    ]);
  });

  it('preserves a mapped name when an earlier lift inferred a coincident point', async () => {
    const lower = [44.48, 42.47];
    const stations = await collect(
      lift('inferred', 'chair_lift', []),
      lift('mapped', 'chair_lift', [station('mapped', 'Lower', lower)]),
    );
    expect(stations).toHaveLength(2);
    const lowerStation = stations.find(
      (point) => point.geometry.coordinates[0] === lower[0],
    );
    expect(lowerStation?.properties).toEqual({
      lift_type: 'chair_lift',
      name: 'Lower',
    });
  });

  it('collapses coincident stations only when their lift types are the same', async () => {
    const stations = await collect(
      lift('chair1', 'chair_lift', [station('chair1')]),
      lift('chair2', 'chair_lift', [station('chair2')]),
      lift('gondola', 'gondola', [station('gondola')]),
    );
    expect(stations).toHaveLength(6);
    expect(
      stations
        .filter((feature) => feature.geometry.coordinates[0] === 44.485)
        .map((feature) => feature.properties),
    ).toEqual([{ lift_type: 'chair_lift' }, { lift_type: 'gondola' }]);
  });

  it('ignores unlinked points and excludes zip lines even when they have endpoints', async () => {
    const stations = await collect(
      lift('chair', 'chair_lift', [
        station(undefined, 'Unlinked', [44.4801, 42.4701]),
        station('missing', 'Unlinked', [44.4901, 42.4801]),
      ]),
      lift('zip', 'zip_line', [station('zip')]),
    );
    expect(stations.map((feature) => feature.geometry.coordinates)).toEqual(
      liftGeometry.coordinates,
    );
    expect(stations.map((feature) => feature.properties.lift_type)).toEqual([
      'chair_lift',
      'chair_lift',
    ]);
  });
});
