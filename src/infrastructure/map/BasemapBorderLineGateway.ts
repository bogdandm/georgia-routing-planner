import { VectorTile } from '@mapbox/vector-tile';
import type { KyInstance } from 'ky';
import Pbf from 'pbf';

import type { IdGenerator } from '@/application/ports/IdGenerator';
import type { BorderLine } from '@/domain/borders/borderZones';
import type { TrackCoordinate } from '@/domain/tracks/gpx';
import {
  EARTH_RADIUS_METERS,
  geodesicDistanceMeters,
} from '@/domain/tracks/trackCalculations';
import { fetchVectorTileTemplate } from '@/infrastructure/http/fetchVectorTileTemplate';

/**
 * z8 lines are within about 56 m of z14 and serve the 15 km proximity test; z10 lines
 * are within about 12 m and serve the drawn zones and the entry warning.
 */
export type BorderLineZoom = 8 | 10;

const webMercatorMaximumLatitude = 85.051_128_78;
const sampleSpacingMeters = 1_000;
const maximumTilesPerRequest = 160;
const maximumCachedTiles = 256;
const countryCodePattern = /^[A-Z]{3}$/;
/** OpenMapTiles vector tiles use the standard MVT extent. */
const tileExtent = 4_096;

interface TileAddress {
  readonly zoom: BorderLineZoom;
  readonly x: number;
  readonly y: number;
}

interface LongitudeLatitudeBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

interface PixelPoint {
  readonly x: number;
  readonly y: number;
}

/** A border piece in tile pixels before conversion and the cross-tile join. */
interface PixelRun {
  readonly points: readonly PixelPoint[];
  readonly left: string | null;
  readonly right: string | null;
  readonly startIsLineEnd: boolean;
  readonly endIsLineEnd: boolean;
}

function tileY(latitude: number, zoom: number): number {
  const radians = (latitude * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * 2 ** zoom;
}

function addCoveringTiles(
  box: LongitudeLatitudeBox,
  zoom: BorderLineZoom,
  tiles: Map<string, TileAddress>,
): void {
  const tileCount = 2 ** zoom;
  const north = Math.min(box.north, webMercatorMaximumLatitude);
  const south = Math.max(box.south, -webMercatorMaximumLatitude);
  if (south > north) return;
  const tileX = (longitude: number) =>
    Math.floor(((longitude + 180) / 360) * tileCount);
  const minimumY = Math.max(0, Math.floor(tileY(north, zoom)));
  const maximumY = Math.min(tileCount - 1, Math.floor(tileY(south, zoom)));
  for (let rawX = tileX(box.west); rawX <= tileX(box.east); rawX += 1) {
    const x = ((rawX % tileCount) + tileCount) % tileCount;
    for (let y = minimumY; y <= maximumY; y += 1) {
      tiles.set(`${String(zoom)}/${String(x)}/${String(y)}`, { zoom, x, y });
    }
  }
}

function expandedBox(
  box: LongitudeLatitudeBox,
  marginMeters: number,
): LongitudeLatitudeBox {
  const latitudeDelta = (marginMeters / EARTH_RADIUS_METERS) * (180 / Math.PI);
  const widestLatitude = Math.min(
    webMercatorMaximumLatitude,
    Math.max(Math.abs(box.south), Math.abs(box.north)) + latitudeDelta,
  );
  const longitudeDelta = latitudeDelta / Math.cos((widestLatitude * Math.PI) / 180);
  return {
    west: box.west - longitudeDelta,
    south: box.south - latitudeDelta,
    east: box.east + longitudeDelta,
    north: box.north + latitudeDelta,
  };
}

/** The first sample, each sample at least 1 km from the last kept one, and the last. */
function decimatedSamples(
  samples: readonly TrackCoordinate[],
): readonly TrackCoordinate[] {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined) return [];
  const kept: TrackCoordinate[] = [first];
  let previous = first;
  for (const sample of samples) {
    if (geodesicDistanceMeters(previous, sample) >= sampleSpacingMeters) {
      kept.push(sample);
      previous = sample;
    }
  }
  if (previous !== last) kept.push(last);
  return kept;
}

function countryCode(value: unknown): string | null {
  return typeof value === 'string' && countryCodePattern.test(value) ? value : null;
}

/** Liang–Barsky: the parameter range of `start → end` inside `[0, extent]²`, or null. */
function clipSegment(
  start: PixelPoint,
  end: PixelPoint,
  extent: number,
): { readonly enter: number; readonly exit: number } | null {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  let enter = 0;
  let exit = 1;
  for (const [p, q] of [
    [-deltaX, start.x],
    [deltaX, extent - start.x],
    [-deltaY, start.y],
    [deltaY, extent - start.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const ratio = q / p;
    if (p < 0) enter = Math.max(enter, ratio);
    else exit = Math.min(exit, ratio);
    if (enter > exit) return null;
  }
  return { enter, exit };
}

/** A part's pieces inside the tile; only an unclipped first or last vertex is a line end. */
function clipPart(
  part: readonly PixelPoint[],
  extent: number,
  left: string | null,
  right: string | null,
): readonly PixelRun[] {
  const strictlyInside = (point: PixelPoint) =>
    point.x > 0 && point.x < extent && point.y > 0 && point.y < extent;
  const pointAt = (start: PixelPoint, end: PixelPoint, fraction: number) => ({
    x: start.x + (end.x - start.x) * fraction,
    y: start.y + (end.y - start.y) * fraction,
  });
  const runs: PixelRun[] = [];
  let points: PixelPoint[] = [];
  let startIsLineEnd = false;
  let endIsLineEnd = false;
  const closeRun = () => {
    if (points.length >= 2) {
      runs.push({ points, left, right, startIsLineEnd, endIsLineEnd });
    }
    points = [];
  };
  const lastIndex = part.length - 1;
  for (let index = 0; index < lastIndex; index += 1) {
    const start = part[index];
    const end = part[index + 1];
    if (start === undefined || end === undefined) continue;
    const clipped = clipSegment(start, end, extent);
    if (clipped === null) {
      closeRun();
      continue;
    }
    if (points.length === 0 || clipped.enter > 0) {
      closeRun();
      points = [pointAt(start, end, clipped.enter)];
      startIsLineEnd = index === 0 && clipped.enter === 0 && strictlyInside(start);
    }
    points.push(pointAt(start, end, clipped.exit));
    endIsLineEnd = index + 1 === lastIndex && clipped.exit === 1 && strictlyInside(end);
    if (clipped.exit < 1) closeRun();
  }
  closeRun();
  return runs;
}

interface LineChain {
  coordinates: TrackCoordinate[];
  readonly left: string | null;
  readonly right: string | null;
  startIsLineEnd: boolean;
  endIsLineEnd: boolean;
}

/**
 * Joins pieces whose ends meet with matching sides, reversing a piece whose sides are
 * swapped. Tiles cut a border at every tile edge; joined, a seam becomes an ordinary
 * vertex, so the zone gets its wedge on the outer side of a turn there instead of a notch.
 * Each tile clips the shared geometry on its own, so two cut ends match within
 * `toleranceDegrees`; ends that end in the data join only where they coincide exactly.
 */
function joinLines(
  lines: readonly BorderLine[],
  toleranceDegrees: number,
): readonly BorderLine[] {
  const cellOf = (value: number) => Math.round(value / toleranceDegrees);
  const ends = new Map<string, number[]>();
  lines.forEach((line, index) => {
    for (const coordinate of [line.coordinates[0], line.coordinates.at(-1)]) {
      if (coordinate === undefined) continue;
      const key = `${String(cellOf(coordinate[0]))}/${String(cellOf(coordinate[1]))}`;
      const cell = ends.get(key);
      if (cell === undefined) ends.set(key, [index]);
      else if (cell.at(-1) !== index) cell.push(index);
    }
  });
  const meets = (
    first: TrackCoordinate | undefined,
    second: TrackCoordinate,
    bothCut: boolean,
  ) =>
    first !== undefined &&
    ((first[0] === second[0] && first[1] === second[1]) ||
      (bothCut &&
        Math.abs(first[0] - second[0]) <= toleranceDegrees &&
        Math.abs(first[1] - second[1]) <= toleranceDegrees));
  const linesNear = function* (coordinate: TrackCoordinate) {
    const column = cellOf(coordinate[0]);
    const row = cellOf(coordinate[1]);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        yield* ends.get(`${String(column + dx)}/${String(row + dy)}`) ?? [];
      }
    }
  };
  const used = new Array<boolean>(lines.length).fill(false);
  const joined: BorderLine[] = [];
  lines.forEach((line, index) => {
    if (used[index] === true) return;
    used[index] = true;
    const chain: LineChain = { ...line, coordinates: [...line.coordinates] };
    const extend = (atEnd: boolean): boolean => {
      const tip = atEnd ? chain.coordinates.at(-1) : chain.coordinates[0];
      if (tip === undefined) return false;
      const tipIsCut = !(atEnd ? chain.endIsLineEnd : chain.startIsLineEnd);
      for (const candidateIndex of linesNear(tip)) {
        const candidate = lines[candidateIndex];
        if (used[candidateIndex] === true || candidate === undefined) continue;
        const sameSides =
          candidate.left === chain.left && candidate.right === chain.right;
        const swappedSides =
          candidate.left === chain.right && candidate.right === chain.left;
        // Oriented like the chain: its start continues the chain's end and vice versa.
        let oriented: BorderLine | null = null;
        const forwardEnd = atEnd
          ? candidate.coordinates[0]
          : candidate.coordinates.at(-1);
        const forwardEndIsCut = !(atEnd
          ? candidate.startIsLineEnd
          : candidate.endIsLineEnd);
        const backwardEnd = atEnd
          ? candidate.coordinates.at(-1)
          : candidate.coordinates[0];
        const backwardEndIsCut = !(atEnd
          ? candidate.endIsLineEnd
          : candidate.startIsLineEnd);
        if (sameSides && meets(forwardEnd, tip, tipIsCut && forwardEndIsCut)) {
          oriented = candidate;
        } else if (
          swappedSides &&
          meets(backwardEnd, tip, tipIsCut && backwardEndIsCut)
        ) {
          oriented = {
            coordinates: [...candidate.coordinates].reverse(),
            left: candidate.right,
            right: candidate.left,
            startIsLineEnd: candidate.endIsLineEnd,
            endIsLineEnd: candidate.startIsLineEnd,
          };
        }
        if (oriented === null) continue;
        used[candidateIndex] = true;
        if (atEnd) {
          chain.coordinates.push(...oriented.coordinates.slice(1));
          chain.endIsLineEnd = oriented.endIsLineEnd;
        } else {
          chain.coordinates.unshift(...oriented.coordinates.slice(0, -1));
          chain.startIsLineEnd = oriented.startIsLineEnd;
        }
        return true;
      }
      return false;
    };
    while (extend(true));
    while (extend(false));
    joined.push(chain);
  });
  return joined;
}

function decodeBorderLines(
  bytes: ArrayBuffer,
  tile: TileAddress,
  sourceLayer: string,
): readonly BorderLine[] {
  const layer = new VectorTile(new Pbf(new Uint8Array(bytes))).layers[sourceLayer];
  if (layer === undefined) return [];
  const runs: PixelRun[] = [];
  for (let index = 0; index < layer.length; index += 1) {
    const feature = layer.feature(index);
    const properties = feature.properties;
    if (
      feature.type !== 2 ||
      properties.admin_level !== 2 ||
      properties.maritime === 1 ||
      properties.disputed === 1
    ) {
      continue;
    }
    const left = countryCode(properties.adm0_l);
    const right = countryCode(properties.adm0_r);
    for (const part of feature.loadGeometry()) {
      runs.push(...clipPart(part, layer.extent, left, right));
    }
  }
  const tileCount = 2 ** tile.zoom;
  const coordinate = (point: PixelPoint): TrackCoordinate => {
    const longitude = ((tile.x + point.x / layer.extent) / tileCount) * 360 - 180;
    const mercatorY =
      Math.PI * (1 - (2 * (tile.y + point.y / layer.extent)) / tileCount);
    return [longitude, (Math.atan(Math.sinh(mercatorY)) * 180) / Math.PI];
  };
  return runs.map((run) => ({
    coordinates: run.points.map(coordinate),
    left: run.left,
    right: run.right,
    startIsLineEnd: run.startIsLineEnd,
    endIsLineEnd: run.endIsLineEnd,
  }));
}

/**
 * Land state borders read from the basemap's OpenMapTiles `boundary` layer, with the
 * countries on each side. Decoded tiles stay cached for the session; the browser HTTP
 * cache shares the bytes with MapLibre.
 */
export class BasemapBorderLineGateway {
  #tileTemplate: string | null = null;
  readonly #tiles = new Map<string, Promise<readonly BorderLine[]>>();

  public constructor(
    private readonly httpClient: KyInstance,
    private readonly tileJsonUrl: string,
    private readonly boundarySourceLayer: string,
    private readonly requestTimeoutMs: number,
    private readonly idGenerator: IdGenerator,
  ) {}

  public linesNearSamples(
    samples: readonly TrackCoordinate[],
    marginMeters: number,
    zoom: BorderLineZoom,
    signal: AbortSignal,
  ): Promise<readonly BorderLine[]> {
    const tiles = new Map<string, TileAddress>();
    for (const [longitude, latitude] of decimatedSamples(samples)) {
      addCoveringTiles(
        expandedBox(
          { west: longitude, south: latitude, east: longitude, north: latitude },
          marginMeters + sampleSpacingMeters,
        ),
        zoom,
        tiles,
      );
    }
    return this.linesInTiles(tiles, zoom, signal);
  }

  public linesInBounds(
    bounds: LongitudeLatitudeBox,
    marginMeters: number,
    zoom: BorderLineZoom,
    signal: AbortSignal,
  ): Promise<readonly BorderLine[]> {
    const tiles = new Map<string, TileAddress>();
    addCoveringTiles(expandedBox(bounds, marginMeters), zoom, tiles);
    return this.linesInTiles(tiles, zoom, signal);
  }

  private async linesInTiles(
    tiles: ReadonlyMap<string, TileAddress>,
    zoom: BorderLineZoom,
    signal: AbortSignal,
  ): Promise<readonly BorderLine[]> {
    if (tiles.size > maximumTilesPerRequest) {
      throw new Error('The border-zone area needs too many tiles.');
    }
    const template = await this.tileTemplate(signal);
    const perTile = await Promise.all(
      [...tiles].map(([key, tile]) => this.tileLines(template, key, tile)),
    );
    signal.throwIfAborted();
    // Three tile pixels at this zoom: seam ends of one border agree to about a pixel.
    return joinLines(perTile.flat(), (3 * 360) / (2 ** zoom * tileExtent));
  }

  /** Shared between callers, so the fetch never takes one caller's abort signal. */
  private tileLines(
    template: string,
    key: string,
    tile: TileAddress,
  ): Promise<readonly BorderLine[]> {
    const cached = this.#tiles.get(key);
    if (cached !== undefined) return cached;
    const url = template
      .replaceAll('{z}', String(tile.zoom))
      .replaceAll('{x}', String(tile.x))
      .replaceAll('{y}', String(tile.y));
    const lines = this.httpClient
      .get(url, {
        context: { operationId: this.idGenerator.generate() },
        timeout: this.requestTimeoutMs,
      })
      .arrayBuffer()
      .then((bytes) => decodeBorderLines(bytes, tile, this.boundarySourceLayer));
    lines.catch(() => {
      if (this.#tiles.get(key) === lines) this.#tiles.delete(key);
    });
    this.#tiles.set(key, lines);
    if (this.#tiles.size > maximumCachedTiles) {
      const oldest = this.#tiles.keys().next();
      if (oldest.done !== true) this.#tiles.delete(oldest.value);
    }
    return lines;
  }

  private async tileTemplate(signal: AbortSignal): Promise<string> {
    if (this.#tileTemplate !== null) return this.#tileTemplate;
    const template = await fetchVectorTileTemplate(
      this.httpClient,
      this.tileJsonUrl,
      10,
      {
        signal,
        timeoutMs: this.requestTimeoutMs,
        operationId: this.idGenerator.generate(),
      },
    );
    if (template === null) {
      throw new Error('The basemap TileJSON has no z10 vector tiles.');
    }
    this.#tileTemplate = template;
    return template;
  }
}
