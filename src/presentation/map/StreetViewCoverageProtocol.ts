import { addProtocol, removeProtocol, type AddProtocolAction } from 'maplibre-gl';

import {
  type WorkerRpcEndpoint,
  WorkerRpcClient,
} from '@/infrastructure/runtime/WorkerRpc';
import { googleStreetViewCoverageRenderMethod } from '@/infrastructure/streetView/googleStreetViewCoverage';

const protocolId = 'street-view-coverage';

/** Raster tile template served by {@link MapLibreStreetViewCoverageProtocol}. */
export const streetViewCoverageTileUrl = `${protocolId}://{z}/{x}/{y}`;

function defaultWorkerFactory(): WorkerRpcEndpoint {
  return new Worker(
    new URL(
      '../../infrastructure/streetView/googleStreetViewCoverage.worker.ts',
      import.meta.url,
    ),
    { type: 'module', name: 'street-view-coverage' },
  );
}

/**
 * Registers MapLibre's `street-view-coverage` protocol. A worker, started with the
 * first coverage tile, fetches Google's tiles and returns them restyled (see
 * `renderGoogleStreetViewCoverageTile`), so the pixel work never blocks the map.
 */
export class MapLibreStreetViewCoverageProtocol {
  #rpc: WorkerRpcClient | null = null;
  #disposed = false;

  public constructor(
    private readonly workerFactory: () => WorkerRpcEndpoint = defaultWorkerFactory,
  ) {
    addProtocol(protocolId, this.loadTile);
  }

  public dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    removeProtocol(protocolId);
    this.#rpc?.dispose();
    this.#rpc = null;
  }

  private readonly loadTile: AddProtocolAction = async ({ url }, abortController) => {
    const address = /^street-view-coverage:\/\/(\d+)\/(\d+)\/(\d+)$/u.exec(url);
    if (address === null) throw new Error('Invalid Street View coverage tile address.');
    this.#rpc ??= new WorkerRpcClient(this.workerFactory());
    const bitmap = await this.#rpc.request<unknown>(
      googleStreetViewCoverageRenderMethod,
      { z: Number(address[1]), x: Number(address[2]), y: Number(address[3]) },
      abortController.signal,
    );
    if (typeof ImageBitmap === 'undefined' || !(bitmap instanceof ImageBitmap)) {
      throw new Error('The Street View coverage worker returned no tile image.');
    }
    // MapLibre takes a returned ImageBitmap as the tile image without re-decoding.
    return { data: bitmap };
  };
}
