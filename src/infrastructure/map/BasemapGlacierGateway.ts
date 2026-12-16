import { VectorTile } from '@mapbox/vector-tile';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type { MultiPolygon, Polygon } from 'geojson';
import type { KyInstance } from 'ky';
import Pbf from 'pbf';

import type { ElevationCoordinate } from '@/application/ports/ElevationProvider';
import type { IdGenerator } from '@/application/ports/IdGenerator';
import type { GlacierGateway } from '@/application/ports/WeatherForecastGateway';
import { fetchVectorTileTemplate } from '@/infrastructure/http/fetchVectorTileTemplate';

/** Use the basemap's native detail even when the map is zoomed out or hidden. */
const zoom = 14;
const tileCount = 2 ** zoom;
const webMercatorMaximumLatitude = 85.051_128_78;
const maximumTilesPerRequest = 64;
const maximumCachedTiles = 128;
const concurrentRequests = 4;

type Ice = readonly (Polygon | MultiPolygon)[];

interface TileSamples {
  readonly x: number;
  readonly y: number;
  readonly samples: { index: number; point: [number, number] }[];
}

function decodeIce(bytes: ArrayBuffer, tile: TileSamples, sourceLayer: string): Ice {
  const layer = new VectorTile(new Pbf(new Uint8Array(bytes))).layers[sourceLayer];
  if (layer === undefined) return [];
  const ice: (Polygon | MultiPolygon)[] = [];
  for (let index = 0; index < layer.length; index += 1) {
    const feature = layer.feature(index);
    if (feature.type !== 3 || feature.properties.class !== 'ice') continue;
    // The MVT decoder groups interior rings with their own exterior polygon.
    const { geometry } = feature.toGeoJSON(tile.x, tile.y, zoom);
    if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
      ice.push(geometry);
    }
  }
  return ice;
}

/** Only a positive match against OpenMapTiles landcover overrides the snow model. */
export class BasemapGlacierGateway implements GlacierGateway {
  #template: string | null = null;
  readonly #tiles = new Map<number, Ice>();

  public constructor(
    private readonly httpClient: KyInstance,
    private readonly tileJsonUrl: string,
    private readonly landcoverSourceLayer: string,
    private readonly requestTimeoutMs: number,
    private readonly idGenerator: IdGenerator,
  ) {}

  public async glacierMask(
    coordinates: readonly ElevationCoordinate[],
    signal: AbortSignal,
  ): Promise<readonly boolean[]> {
    signal.throwIfAborted();
    const mask = new Array<boolean>(coordinates.length).fill(false);
    const tiles = new Map<number, TileSamples>();
    coordinates.forEach(({ longitude, latitude }, index) => {
      if (Math.abs(latitude) > webMercatorMaximumLatitude) return;
      const radians = (latitude * Math.PI) / 180;
      const x = Math.min(
        tileCount - 1,
        Math.floor(((longitude + 180) / 360) * tileCount),
      );
      const row = ((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * tileCount;
      const y = Math.max(0, Math.min(tileCount - 1, Math.floor(row)));
      const key = y * tileCount + x;
      let tile = tiles.get(key);
      if (tile === undefined) {
        if (tiles.size >= maximumTilesPerRequest) return;
        tile = { x, y, samples: [] };
        tiles.set(key, tile);
      }
      tile.samples.push({ index, point: [longitude, latitude] });
    });
    if (tiles.size === 0) return mask;

    // Missing tiles are not evidence of ice. Don't hold up weather for several
    // consecutive tile timeouts if the basemap is unavailable.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    const template =
      this.#template ??
      (await fetchVectorTileTemplate(this.httpClient, this.tileJsonUrl, zoom, {
        signal: deadline,
        timeoutMs: this.requestTimeoutMs,
        operationId: this.idGenerator.generate(),
      }).catch(() => null));
    signal.throwIfAborted();
    if (template === null) return mask;
    this.#template = template;

    const pending = tiles.entries();
    const load = async () => {
      for (const [key, tile] of pending) {
        const ice =
          this.#tiles.get(key) ??
          (deadline.aborted ? [] : await this.loadIce(template, tile, key, deadline));
        signal.throwIfAborted();
        for (const { index, point } of tile.samples) {
          mask[index] = ice.some((polygon) => booleanPointInPolygon(point, polygon));
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrentRequests, tiles.size) }, load),
    );
    signal.throwIfAborted();
    return mask;
  }

  /** Cache only decoded successes: failed or cancelled fetches can be tried again. */
  private async loadIce(
    template: string,
    tile: TileSamples,
    key: number,
    signal: AbortSignal,
  ): Promise<Ice> {
    const url = template
      .replaceAll('{z}', String(zoom))
      .replaceAll('{x}', String(tile.x))
      .replaceAll('{y}', String(tile.y));
    let ice: Ice;
    try {
      const bytes = await this.httpClient
        .get(url, {
          context: { operationId: this.idGenerator.generate() },
          signal,
          timeout: this.requestTimeoutMs,
        })
        .arrayBuffer();
      signal.throwIfAborted();
      ice = decodeIce(bytes, tile, this.landcoverSourceLayer);
    } catch {
      return [];
    }
    this.#tiles.set(key, ice);
    if (this.#tiles.size > maximumCachedTiles) {
      const oldest = this.#tiles.keys().next();
      if (oldest.done !== true) this.#tiles.delete(oldest.value);
    }
    return ice;
  }
}
