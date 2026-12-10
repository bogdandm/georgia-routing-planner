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

function station(liftId?: string, name = ' ') {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [44.485, 42.475, 2150] },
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
    await expect(
      collect(lift('chair', 'chair_lift', [station('chair', ' Mid ')])),
    ).resolves.toEqual([
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [44.485, 42.475] },
        properties: { lift_type: 'chair_lift', name: 'Mid' },
      },
    ]);
  });

  it('collapses coincident stations only when their lift types are the same', async () => {
    const stations = await collect(
      lift('chair1', 'chair_lift', [station('chair1')]),
      lift('chair2', 'chair_lift', [station('chair2')]),
      lift('gondola', 'gondola', [station('gondola')]),
    );
    expect(stations.map((feature) => feature.properties)).toEqual([
      { lift_type: 'chair_lift' },
      { lift_type: 'gondola' },
    ]);
  });

  it('does not infer stations from endpoints or retain unlinked or zip-line points', async () => {
    await expect(
      collect(
        lift('chair', 'chair_lift', [station(), station('missing')]),
        lift('zip', 'zip_line', [station('zip')]),
        lift('empty', 't-bar', []),
      ),
    ).resolves.toEqual([]);
  });
});
