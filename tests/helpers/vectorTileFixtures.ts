import Pbf from 'pbf';

export const boundaryTileExtent = 4_096;

export interface BoundaryFixtureLine {
  /** Tile pixels in `[0, 4096]`, in vertex order. */
  readonly pixels: readonly (readonly [number, number])[];
  readonly properties: Readonly<Record<string, string | number>>;
}

function zigzag(value: number): number {
  return (value << 1) ^ (value >> 31);
}

/** Encodes lines as a Mapbox Vector Tile with one `boundary` layer. */
export function encodeBoundaryTile(lines: readonly BoundaryFixtureLine[]): Uint8Array {
  const pbf = new Pbf();
  const keys = [...new Set(lines.flatMap((line) => Object.keys(line.properties)))];
  const values: (string | number)[] = [];
  const valueIndex = (value: string | number) => {
    const index = values.indexOf(value);
    if (index !== -1) return index;
    values.push(value);
    return values.length - 1;
  };
  const tags = lines.map((line) =>
    Object.entries(line.properties).flatMap(([key, value]) => [
      keys.indexOf(key),
      valueIndex(value),
    ]),
  );
  pbf.writeMessage(
    3,
    () => {
      pbf.writeVarintField(15, 2);
      pbf.writeStringField(1, 'boundary');
      lines.forEach((line, index) => {
        const geometry: number[] = [];
        let cursorX = 0;
        let cursorY = 0;
        line.pixels.forEach(([x, y], vertex) => {
          if (vertex === 0) geometry.push(9);
          if (vertex === 1) geometry.push(2 | ((line.pixels.length - 1) << 3));
          geometry.push(zigzag(x - cursorX), zigzag(y - cursorY));
          cursorX = x;
          cursorY = y;
        });
        pbf.writeMessage(
          2,
          () => {
            pbf.writeVarintField(1, index + 1);
            pbf.writePackedVarint(2, tags[index] ?? []);
            pbf.writeVarintField(3, 2);
            pbf.writePackedVarint(4, geometry);
          },
          null,
        );
      });
      for (const key of keys) pbf.writeStringField(3, key);
      for (const value of values) {
        pbf.writeMessage(
          4,
          () => {
            if (typeof value === 'string') pbf.writeStringField(1, value);
            else pbf.writeSVarintField(6, value);
          },
          null,
        );
      }
      pbf.writeVarintField(5, boundaryTileExtent);
    },
    null,
  );
  return pbf.finish();
}
