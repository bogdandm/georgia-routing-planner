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

/** The release-catalog fields shared by every PMTiles archive the map reads. */
type ReleaseArchiveConfiguration = Pick<
  MapProviderConfiguration['pointFeatures'] & MapProviderConfiguration['skiRuns'],
  'id' | 'releaseCatalogUrl' | 'archiveUrlTemplate'
>;

const pmtilesProtocolId = 'pmtiles';

/** Style URL of a configured archive; the registered protocol resolves it by `id`. */
export function pmtilesArchiveUrl(
  configuration: Pick<ReleaseArchiveConfiguration, 'id'>,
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
    private readonly configuration: ReleaseArchiveConfiguration,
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
 * Registers MapLibre's global `pmtiles` protocol with every configured archive, so each
 * map whose style references {@link pmtilesArchiveUrl} reads the same archive instance.
 */
export class MapLibrePmtilesProtocol {
  #disposed = false;

  public constructor(
    configurations: readonly ReleaseArchiveConfiguration[],
    http: KyInstance,
    requestTimeoutMs: number,
  ) {
    const protocol = new Protocol();
    for (const configuration of configurations) {
      protocol.add(
        new PMTiles(
          new LatestReleaseArchiveSource(configuration, http, requestTimeoutMs),
        ),
      );
    }
    addProtocol(pmtilesProtocolId, protocol.tile);
  }

  public dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    removeProtocol(pmtilesProtocolId);
  }
}
