import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { readSkiRunFeatures } from '../../../tools/ski/buildSkiRuns';
import { toSkiRunFeature } from '../../../tools/ski/skiRunFeature';

const properties = {
  type: 'run',
  status: 'operating',
  uses: ['downhill'],
  difficulty: 'intermediate',
  difficultyConvention: 'europe',
  oneway: true,
  ref: ' 7 ',
  name: ' Садзеле ',
  elevationProfile: { elevations: [1000, 1005] },
};
const uphillLine = {
  type: 'LineString',
  coordinates: [
    [44, 42, 1000],
    [45, 42, 1005],
  ],
};
const feature = { type: 'Feature', properties, geometry: uphillLine };

describe('toSkiRunFeature', () => {
  it.each([
    ['europe', 'easy', 'blue'],
    ['europe', 'intermediate', 'red'],
    ['japan', 'easy', 'green'],
    ['japan', 'intermediate', 'red'],
    ['north_america', 'intermediate', 'blue'],
    ['north_america', 'expert', 'black'],
    ['japan', 'freeride', 'orange'],
    ['europe', null, 'grey'],
    ['europe', 'unrated', 'grey'],
    ['future_convention', 'expert', 'grey'],
    [undefined, 'expert', 'grey'],
  ])('maps %s / %s to %s', (difficultyConvention, difficulty, color) => {
    expect(
      toSkiRunFeature({
        ...feature,
        properties: { ...properties, difficultyConvention, difficulty },
      })?.properties.color,
    ).toBe(color);
  });

  it('orients a one-way climb downhill and strips upstream properties and ordinates', () => {
    expect(toSkiRunFeature(feature)).toEqual({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [45, 42],
          [44, 42],
        ],
      },
      properties: { color: 'red', directed: true, label: '7 · Садзеле' },
    });
  });

  it.each([
    [true, 1004],
    [true, undefined],
    [false, 1005],
    [null, 1005],
  ])(
    'keeps the input order without an arrow for oneway=%s and end elevation=%s',
    (oneway, end) => {
      expect(
        toSkiRunFeature({
          ...feature,
          properties: { ...properties, oneway, name: ' 7' },
          geometry: {
            ...uphillLine,
            coordinates: [[44, 42, 1000], end === undefined ? [45, 42] : [45, 42, end]],
          },
        }),
      ).toEqual({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            [44, 42],
            [45, 42],
          ],
        },
        properties: { color: 'red', label: '7' },
      });
    },
  );

  it('preserves polygon holes without giving the boundary a direction', () => {
    const outer = [
      [44, 42],
      [45, 42],
      [45, 43],
      [44, 43],
      [44, 42],
    ];
    const hole = [
      [44.1, 42.1],
      [44.1, 42.2],
      [44.2, 42.2],
      [44.1, 42.1],
    ];
    expect(
      toSkiRunFeature({
        ...feature,
        geometry: {
          type: 'Polygon',
          coordinates: [
            outer,
            hole.map((point, index) => [...point, 1000 + 10 * index]),
          ],
        },
      }),
    ).toEqual({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [outer, hole] },
      properties: { color: 'red', label: '7 · Садзеле' },
    });
  });

  it('keeps operating mixed-use runs, but not pure Nordic or closed runs', () => {
    expect(
      toSkiRunFeature({ ...feature, properties: { ...properties, uses: ['nordic'] } }),
    ).toBeNull();
    expect(
      toSkiRunFeature({ ...feature, properties: { ...properties, status: 'closed' } }),
    ).toBeNull();
    expect(
      toSkiRunFeature({
        ...feature,
        properties: { ...properties, uses: ['nordic', 'downhill'] },
      })?.properties.directed,
    ).toBe(true);
  });

  it.each([
    {
      type: 'LineString',
      coordinates: [
        [44, 42],
        [181, 42],
      ],
    },
    {
      type: 'LineString',
      coordinates: [
        [44, 42],
        [45, Infinity],
      ],
    },
    {
      type: 'LineString',
      coordinates: [
        [44, 42],
        [45, 42, NaN],
      ],
    },
    {
      type: 'LineString',
      coordinates: [
        [44, 42],
        [45, 42, 1000, 0],
      ],
    },
    { type: 'LineString', coordinates: [[44, 42]] },
    {
      type: 'LineString',
      coordinates: [
        [44, 42, 1000],
        [44, 42, 1005],
      ],
    },
    {
      type: 'Polygon',
      coordinates: [
        [
          [44, 42],
          [45, 42],
          [46, 42],
          [44, 42],
        ],
      ],
    },
    {
      type: 'Polygon',
      coordinates: [
        [
          [44, 42],
          [45, 42],
          [45, 43],
          [44, 43],
        ],
      ],
    },
    { type: 'Point', coordinates: [44, 42] },
  ])('rejects malformed retained geometry: $type $coordinates', (geometry) => {
    expect(() => toSkiRunFeature({ ...feature, geometry })).toThrow();
  });

  it('validates required fields before filtering', () => {
    expect(() =>
      toSkiRunFeature({ ...feature, properties: { ...properties, uses: 'nordic' } }),
    ).toThrow();
  });
});

const opener = '{"type": "FeatureCollection", "features":[';
const record = JSON.stringify(feature);
const close = ']}';

async function collect(lines: string[]) {
  const features = [];
  for await (const run of readSkiRunFeatures(Readable.from(lines))) features.push(run);
  return features;
}

describe('OpenSkiData stream framing', () => {
  it('accepts standalone separators and blank lines without dropping the last record', async () => {
    await expect(
      collect([opener, record, '', ',', record, close, '']),
    ).resolves.toEqual([toSkiRunFeature(feature), toSkiRunFeature(feature)]);
  });

  it.each([
    [
      'wrong opener',
      ['{"type":"FeatureCollection","skiRuns":[', record, close],
      'opener',
    ],
    ['missing comma', [opener, record, record, close], 'separator or end'],
    ['trailing comma', [opener, record, ',', close], 'expected record'],
    ['malformed feature', [opener, '{', close], 'feature at line 2'],
    ['truncated input', [opener, record], 'Incomplete'],
    ['extra content', [opener, record, close, ','], 'expected EOF'],
  ])('rejects %s', async (_name, lines, message) => {
    await expect(collect(lines)).rejects.toThrow(message);
  });
});
