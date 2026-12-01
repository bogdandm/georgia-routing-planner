import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { describe, expect, it } from 'vitest';

import { simplifyContourTile } from '@/infrastructure/elevation/simplifyContourTile';

type Line = readonly (readonly [number, number])[];

function zigzag(value: number): number {
  return (value << 1) ^ (value >> 31);
}

/** Encodes one `contours` layer of LineString features with `ele`/`level` tags. */
function contourTile(features: readonly { ele: number; level: number; line: Line }[]) {
  const pbf = new Pbf();
  pbf.writeMessage(
    3,
    (_: undefined, layer) => {
      const values: number[] = [];
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, 'contours');
      for (const { ele, level, line } of features) {
        const tags = [0, values.push(ele) - 1, 1, values.push(level) - 1];
        const geometry = [(1 << 3) | 1];
        let x = 0;
        let y = 0;
        line.forEach(([nextX, nextY], index) => {
          if (index === 1) geometry.push(((line.length - 1) << 3) | 2);
          geometry.push(zigzag(nextX - x), zigzag(nextY - y));
          x = nextX;
          y = nextY;
        });
        layer.writeMessage(
          2,
          (_: undefined, feature) => {
            feature.writePackedVarint(2, tags);
            feature.writeVarintField(3, 2);
            feature.writePackedVarint(4, geometry);
          },
          undefined,
        );
      }
      layer.writeStringField(3, 'ele');
      layer.writeStringField(3, 'level');
      for (const value of values) {
        layer.writeMessage(
          4,
          (_: undefined, entry) => {
            entry.writeSVarintField(6, value);
          },
          undefined,
        );
      }
      layer.writeVarintField(5, 4096);
    },
    undefined,
  );
  return pbf.finish().slice().buffer;
}

function decode(data: ArrayBuffer) {
  const layer = new VectorTile(new Pbf(data)).layers.contours;
  if (layer === undefined) throw new Error('Missing contours layer.');
  return Array.from({ length: layer.length }, (_, index) => {
    const feature = layer.feature(index);
    return {
      extent: feature.extent,
      properties: feature.properties,
      lines: feature.loadGeometry().map((line) => line.map(({ x, y }) => [x, y])),
    };
  });
}

describe('simplifyContourTile', () => {
  it('drops pixel-scale zigzag while keeping real bends and closed rings', () => {
    // A marching-squares-like staircase: 1-unit wobble around an L-shaped path.
    const staircase: [number, number][] = [];
    for (let x = 0; x <= 2_000; x += 8)
      staircase.push([x, x % 16 === 0 ? 1_000 : 1_001]);
    for (let y = 1_008; y < 3_000; y += 8)
      staircase.push([y % 16 === 0 ? 2_000 : 2_001, y]);
    staircase.push([2_000, 3_000]);
    const ring: Line = [
      [0, 0],
      [50, 1],
      [100, 0],
      [100, 100],
      [0, 100],
      [0, 0],
    ];

    const result = decode(
      simplifyContourTile(
        contourTile([
          { ele: 2_400, level: 1, line: staircase },
          { ele: 2_450, level: 0, line: ring },
        ]),
      ),
    );

    expect(result).toEqual([
      {
        extent: 4096,
        properties: { ele: 2_400, level: 1 },
        lines: [
          [
            [0, 1_000],
            [2_000, 1_000],
            [2_000, 3_000],
          ],
        ],
      },
      {
        extent: 4096,
        properties: { ele: 2_450, level: 0 },
        lines: [
          [
            [0, 0],
            [100, 0],
            [100, 100],
            [0, 100],
            [0, 0],
          ],
        ],
      },
    ]);
  });
});
