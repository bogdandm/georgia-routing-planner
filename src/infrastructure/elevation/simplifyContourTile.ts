import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';

/** Integer vector-tile coordinates, as returned by `loadGeometry`. */
interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * Douglas-Peucker tolerance in screen pixels at the tile's own zoom (tiles render at
 * 512 px). Half a pixel removes the zigzag that blocks labels.
 */
const toleranceScreenPixels = 0.5;
const tileScreenPixels = 512;
/**
 * Chaikin passes over the simplified line. Without them the long simplified segments
 * read as sharp facets once a z12 tile is overzoomed for a close view.
 */
const cornerRoundingPasses = 2;
/**
 * Longest cut from a corner, in screen pixels at the tile's own zoom. Plain Chaikin cuts
 * a quarter of each segment, which would move a sharp corner between long straight runs
 * hundreds of metres; capped, the line stays within a couple of DEM pixels.
 */
const maximumCornerCutScreenPixels = 2;

const lineStringType = 2;
const moveToCommand = 1;
const lineToCommand = 2;

/**
 * Re-encodes a contour vector tile with simplified, corner-rounded lines.
 *
 * Marching squares emits one vertex per DEM pixel, so the raw lines zigzag at pixel
 * scale. MapLibre rejects a line label whenever its glyphs would turn more than
 * `text-max-angle` along the line, which left the zoomed-out map with no elevation
 * labels at all. Douglas-Peucker removes that sub-pixel noise; Chaikin corner cutting
 * then turns the remaining polyline back into a smooth curve.
 *
 * Only LineString features with numeric properties are supported: the tile comes from
 * maplibre-contour, which writes nothing else.
 */
export function simplifyContourTile(data: ArrayBuffer): ArrayBuffer {
  const tile = new VectorTile(new Pbf(data));
  const out = new Pbf();
  for (const layer of Object.values(tile.layers)) {
    const tolerance = (toleranceScreenPixels * layer.extent) / tileScreenPixels;
    const maximumCut = (maximumCornerCutScreenPixels * layer.extent) / tileScreenPixels;
    const encoded: EncodedLayer = {
      version: layer.version,
      name: layer.name,
      extent: layer.extent,
      keys: [],
      values: [],
      features: [],
    };
    const keyIndex = new Map<string, number>();
    const valueIndex = new Map<number, number>();
    for (let index = 0; index < layer.length; index++) {
      const feature = layer.feature(index);
      if (feature.type !== lineStringType) {
        throw new Error('Contour tiles must contain only LineString features.');
      }
      const tags: number[] = [];
      for (const [key, value] of Object.entries(feature.properties)) {
        if (typeof value !== 'number') {
          throw new Error(`Contour property "${key}" must be numeric.`);
        }
        let keyId = keyIndex.get(key);
        if (keyId === undefined) {
          keyId = encoded.keys.push(key) - 1;
          keyIndex.set(key, keyId);
        }
        let valueId = valueIndex.get(value);
        if (valueId === undefined) {
          valueId = encoded.values.push(value) - 1;
          valueIndex.set(value, valueId);
        }
        tags.push(keyId, valueId);
      }
      const lines = feature
        .loadGeometry()
        .map((line) => roundCorners(simplifyLine(line, tolerance), maximumCut))
        .filter((line) => line.length >= 2);
      if (lines.length > 0)
        encoded.features.push({ tags, geometry: encodeLines(lines) });
    }
    out.writeMessage(3, writeLayer, encoded);
  }
  return out.finish().slice().buffer;
}

interface EncodedFeature {
  readonly tags: number[];
  readonly geometry: number[];
}

interface EncodedLayer {
  readonly version: number;
  readonly name: string;
  readonly extent: number;
  readonly keys: string[];
  readonly values: number[];
  readonly features: EncodedFeature[];
}

/** Field numbers follow the Mapbox Vector Tile 2.1 protobuf schema. */
function writeLayer(layer: EncodedLayer, pbf: Pbf): void {
  pbf.writeVarintField(15, layer.version);
  pbf.writeStringField(1, layer.name);
  for (const feature of layer.features) pbf.writeMessage(2, writeFeature, feature);
  for (const key of layer.keys) pbf.writeStringField(3, key);
  for (const value of layer.values) pbf.writeMessage(4, writeValue, value);
  pbf.writeVarintField(5, layer.extent);
}

function writeFeature(feature: EncodedFeature, pbf: Pbf): void {
  pbf.writePackedVarint(2, feature.tags);
  pbf.writeVarintField(3, lineStringType);
  pbf.writePackedVarint(4, feature.geometry);
}

function writeValue(value: number, pbf: Pbf): void {
  if (Number.isInteger(value)) pbf.writeSVarintField(6, value);
  else pbf.writeDoubleField(3, value);
}

function simplifyLine(line: readonly Point[], tolerance: number): Point[] {
  const last = line.length - 1;
  if (last < 2) return [...line];
  const keep = new Uint8Array(line.length);
  keep[0] = 1;
  keep[last] = 1;
  const ranges: [number, number][] = [[0, last]];
  for (let range = ranges.pop(); range !== undefined; range = ranges.pop()) {
    const [first, end] = range;
    const start = line[first];
    const finish = line[end];
    if (start === undefined || finish === undefined) continue;
    const dx = finish.x - start.x;
    const dy = finish.y - start.y;
    const length = Math.hypot(dx, dy);
    let farthest = -1;
    let farthestDistance = tolerance;
    for (let index = first + 1; index < end; index++) {
      const point = line[index];
      if (point === undefined) continue;
      // Closed rings start and end at the same vertex, so fall back to point distance.
      const distance =
        length === 0
          ? Math.hypot(point.x - start.x, point.y - start.y)
          : Math.abs(dx * (start.y - point.y) - dy * (start.x - point.x)) / length;
      if (distance > farthestDistance) {
        farthest = index;
        farthestDistance = distance;
      }
    }
    if (farthest === -1) continue;
    keep[farthest] = 1;
    ranges.push([first, farthest], [farthest, end]);
  }
  return line.filter((_, index) => keep[index] === 1);
}

/**
 * Chaikin corner cutting, each cut capped at `maximumCut`, rounded to integer tile
 * units. Open lines keep their endpoints so neighbouring tiles still meet; closed rings
 * are cut all the way round.
 */
function roundCorners(line: readonly Point[], maximumCut: number): Point[] {
  const first = line[0];
  const last = line.at(-1);
  if (line.length < 3 || first === undefined || last === undefined) return [...line];
  const closed = first.x === last.x && first.y === last.y;
  let points: readonly Point[] = line;
  for (let pass = 0; pass < cornerRoundingPasses; pass++) {
    const cut: Point[] = [];
    for (let index = 0; index < points.length - 1; index++) {
      const a = points[index];
      const b = points[index + 1];
      if (a === undefined || b === undefined) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const share = Math.min(0.25, maximumCut / (Math.hypot(dx, dy) || 1));
      cut.push(
        { x: a.x + share * dx, y: a.y + share * dy },
        { x: b.x - share * dx, y: b.y - share * dy },
      );
    }
    const start = cut[0];
    points = closed && start !== undefined ? [...cut, start] : [first, ...cut, last];
  }
  const rounded: Point[] = [];
  for (const point of points) {
    const x = Math.round(point.x);
    const y = Math.round(point.y);
    const previous = rounded.at(-1);
    if (previous?.x !== x || previous.y !== y) rounded.push({ x, y });
  }
  return rounded;
}

/** MVT command stream: MoveTo then LineTo per line, zigzag-encoded relative deltas. */
function encodeLines(lines: readonly (readonly Point[])[]): number[] {
  const geometry: number[] = [];
  let x = 0;
  let y = 0;
  for (const line of lines) {
    line.forEach((point, index) => {
      if (index === 0) geometry.push(command(moveToCommand, 1));
      if (index === 1) geometry.push(command(lineToCommand, line.length - 1));
      geometry.push(zigzag(point.x - x), zigzag(point.y - y));
      x = point.x;
      y = point.y;
    });
  }
  return geometry;
}

function command(id: number, count: number): number {
  return (count << 3) | id;
}

function zigzag(value: number): number {
  return (value << 1) ^ (value >> 31);
}
