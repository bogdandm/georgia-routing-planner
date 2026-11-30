import type { KyInstance } from 'ky';
import { addProtocol, removeProtocol } from 'maplibre-gl';
import {
  FetchSource,
  PMTiles,
  Protocol,
  type RangeResponse,
  type Source,
} from 'pmtiles';
import { z } from 'zod';

import type { MapProviderConfiguration } from '@/bootstrap/configuration/MapProviderConfiguration';

type PointFeaturesConfiguration = MapProviderConfiguration['pointFeatures'];

const pmtilesProtocolId = 'pmtiles';

/** Style URL of the point-feature archive; the registered protocol resolves it. */
export function pointFeaturesSourceUrl(
  configuration: PointFeaturesConfiguration,
): string {
  return `${pmtilesProtocolId}://${configuration.id}`;
}

const releaseCatalogSchema = z.object({
  latest: z.string().regex(/^\d{4}-\d{2}-\d{2}\.\d+$/u),
});

/**
 * Archive whose URL names a release. The provider keeps only its latest releases online,
 * so the release is read from its catalog on first use and kept for the session. A failed
 * lookup is kept too: the source then fails like any unavailable tile provider, with no
 * retry, and the rest of the map is unaffected. Every range read has the request timeout,
 * so a stalled read fails its tile instead of leaving it pending.
 */
export class LatestReleaseArchiveSource implements Source {
  #archive: Promise<FetchSource> | null = null;

  public constructor(
    private readonly configuration: PointFeaturesConfiguration,
    private readonly http: KyInstance,
    private readonly requestTimeoutMs: number,
  ) {}

  public getKey(): string {
    return this.configuration.id;
  }

  public async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    // One tile's cancellation must not abort the lookup other tiles are waiting on.
    this.#archive ??= this.resolveArchive();
    const archive = await this.#archive;
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    return archive.getBytes(
      offset,
      length,
      signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      etag,
    );
  }

  private async resolveArchive(): Promise<FetchSource> {
    const catalog = releaseCatalogSchema.parse(
      await this.http
        .get(this.configuration.releaseCatalogUrl, { timeout: this.requestTimeoutMs })
        .json(),
    );
    return new FetchSource(
      this.configuration.archiveUrlTemplate.replace('{release}', catalog.latest),
    );
  }
}

/**
 * Registers MapLibre's global `pmtiles` protocol with the point-feature archive, so every
 * map whose style references {@link pointFeaturesSourceUrl} reads the same archive.
 */
export class MapLibrePointFeaturesProtocol {
  #disposed = false;

  public constructor(
    configuration: PointFeaturesConfiguration,
    http: KyInstance,
    requestTimeoutMs: number,
  ) {
    const protocol = new Protocol();
    protocol.add(
      new PMTiles(
        new LatestReleaseArchiveSource(configuration, http, requestTimeoutMs),
      ),
    );
    addProtocol(pmtilesProtocolId, protocol.tile);
  }

  public dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    removeProtocol(pmtilesProtocolId);
  }
}
