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

/** Largest direction change between consecutive segments, in degrees. */
function maxTurnDegrees(line: readonly number[][]): number {
  let max = 0;
  for (let index = 1; index < line.length - 1; index++) {
    const [ax = 0, ay = 0] = line[index - 1] ?? [];
    const [bx = 0, by = 0] = line[index] ?? [];
    const [cx = 0, cy = 0] = line[index + 1] ?? [];
    const turn = Math.abs(Math.atan2(cy - by, cx - bx) - Math.atan2(by - ay, bx - ax));
    max = Math.max(max, (Math.min(turn, 2 * Math.PI - turn) * 180) / Math.PI);
  }
  return max;
}

describe('simplifyContourTile', () => {
  it('replaces pixel-scale zigzag with a smooth line MapLibre can label', () => {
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

    const [open, closed] = decode(
      simplifyContourTile(
        contourTile([
          { ele: 2_400, level: 1, line: staircase },
          { ele: 2_450, level: 0, line: ring },
        ]),
      ),
    );

    expect(open).toMatchObject({ extent: 4096, properties: { ele: 2_400, level: 1 } });
    expect(closed).toMatchObject({
      extent: 4096,
      properties: { ele: 2_450, level: 0 },
    });
    const openLine = open?.lines[0] ?? [];
    // Endpoints stay so the line still meets its neighbouring tiles.
    expect(openLine[0]).toEqual([0, 1_000]);
    expect(openLine.at(-1)).toEqual([2_000, 3_000]);
    expect(openLine.length).toBeLessThan(20);
    // The default `text-max-angle` is 45 degrees.
    expect(maxTurnDegrees(openLine)).toBeLessThan(45);
    // Rounding the corner moves it by at most the 2 px cut (16 units at 4096 extent).
    const cornerGap = Math.min(
      ...openLine.map(([x = 0, y = 0]) => Math.hypot(x - 2_000, y - 1_000)),
    );
    expect(cornerGap).toBeLessThanOrEqual(16);
    const closedLine = closed?.lines[0] ?? [];
    expect(closedLine[0]).toEqual(closedLine.at(-1));
    for (const [x = -1, y = -1] of closedLine) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(100);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(100);
    }
  });
});
