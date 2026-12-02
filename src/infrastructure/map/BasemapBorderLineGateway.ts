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

/** A border piece in tile pixels before merging and conversion. */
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

function samePixel(
  first: PixelPoint | undefined,
  second: PixelPoint | undefined,
): boolean {
  return first !== undefined && first.x === second?.x && first.y === second.y;
}

/** Joins runs that continue one another, reversing one when its sides are swapped. */
function mergeRuns(input: readonly PixelRun[]): readonly PixelRun[] {
  const runs = [...input];
  let merged = true;
  while (merged) {
    merged = false;
    search: for (let first = 0; first < runs.length; first += 1) {
      for (let second = 0; second < runs.length; second += 1) {
        const head = runs[first];
        const tail = runs[second];
        if (first === second || head === undefined || tail === undefined) continue;
        let continuation: PixelRun | null = null;
        if (
          samePixel(head.points.at(-1), tail.points[0]) &&
          head.left === tail.left &&
          head.right === tail.right
        ) {
          continuation = tail;
        } else if (
          samePixel(head.points.at(-1), tail.points.at(-1)) &&
          head.left === tail.right &&
          head.right === tail.left
        ) {
          continuation = {
            points: [...tail.points].reverse(),
            left: tail.right,
            right: tail.left,
            startIsLineEnd: tail.endIsLineEnd,
            endIsLineEnd: tail.startIsLineEnd,
          };
        }
        if (continuation === null) continue;
        runs[first] = {
          points: [...head.points, ...continuation.points.slice(1)],
          left: head.left,
          right: head.right,
          startIsLineEnd: head.startIsLineEnd,
          endIsLineEnd: continuation.endIsLineEnd,
        };
        runs.splice(second, 1);
        merged = true;
        break search;
      }
    }
  }
  return runs;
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
  return mergeRuns(runs).map((run) => ({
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
    return this.linesInTiles(tiles, signal);
  }

  public linesInBounds(
    bounds: LongitudeLatitudeBox,
    marginMeters: number,
    zoom: BorderLineZoom,
    signal: AbortSignal,
  ): Promise<readonly BorderLine[]> {
    const tiles = new Map<string, TileAddress>();
    addCoveringTiles(expandedBox(bounds, marginMeters), zoom, tiles);
    return this.linesInTiles(tiles, signal);
  }

  private async linesInTiles(
    tiles: ReadonlyMap<string, TileAddress>,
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
    return perTile.flat();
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
