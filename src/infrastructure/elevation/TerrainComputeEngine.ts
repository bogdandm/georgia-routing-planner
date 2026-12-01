import maplibreContour from 'maplibre-contour';

import { simplifyContourTile } from '@/infrastructure/elevation/simplifyContourTile';
import type { TerrainComputeConfiguration } from '@/infrastructure/elevation/TerrainComputeConfiguration';

type LocalDemManager = InstanceType<typeof maplibreContour.LocalDemManager>;
type FetchContourParameters = Parameters<LocalDemManager['fetchContourTile']>;
type FetchContourResult = ReturnType<LocalDemManager['fetchContourTile']>;

/**
 * Owns the raw DEM, parsed DEM, and contour caches for one terrain runtime. Both worker
 * and inline backends use this same engine so recovery cannot fork the contour algorithm.
 * The library fetches provider tiles directly and decodes WebP or PNG with
 * createImageBitmap. Contour lines are simplified once per cached library tile.
 */
export class TerrainComputeEngine {
  readonly loaded: Promise<void>;
  readonly #manager: LocalDemManager;
  /** Keyed by the library cache's buffer, so entries die with its evictions. */
  readonly #simplified = new WeakMap<ArrayBuffer, ArrayBuffer>();
  #disposed = false;

  public constructor(configuration: TerrainComputeConfiguration) {
    this.#manager = new maplibreContour.LocalDemManager(
      configuration.tileUrl,
      configuration.contourCacheSize,
      configuration.encoding,
      configuration.maximumSourceZoom,
      configuration.requestTimeoutMs,
    );
    this.loaded = this.#manager.loaded;
  }

  public fetchContourTile(...parameters: FetchContourParameters): FetchContourResult {
    if (this.#disposed) throw new Error('Terrain compute engine is disposed.');
    return this.#manager
      .fetchContourTile(...parameters)
      .then(({ arrayBuffer: raw }) => {
        let simplified = this.#simplified.get(raw);
        if (simplified === undefined) {
          simplified = simplifyContourTile(raw);
          this.#simplified.set(raw, simplified);
        }
        return { arrayBuffer: simplified };
      });
  }

  public dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#manager.tileCache.clear();
    this.#manager.parsedCache.clear();
    this.#manager.contourCache.clear();
  }
}
