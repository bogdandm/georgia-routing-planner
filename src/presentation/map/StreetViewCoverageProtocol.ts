import type { KyInstance } from 'ky';
import { addProtocol, removeProtocol, type AddProtocolAction } from 'maplibre-gl';

import {
  emphasizeGoogleStreetViewPhotospheres,
  googleStreetViewCoverageTileUrl,
} from '@/infrastructure/streetView/googleStreetView';

const protocolId = 'street-view-coverage';

/** Raster tile template served by {@link MapLibreStreetViewCoverageProtocol}. */
export const streetViewCoverageTileUrl = `${protocolId}://{z}/{x}/{y}`;

/**
 * Registers MapLibre's `street-view-coverage` protocol: it loads Google's coverage tile
 * and returns it with the photosphere dots emphasized.
 */
export class MapLibreStreetViewCoverageProtocol {
  #disposed = false;

  public constructor(private readonly http: KyInstance) {
    addProtocol(protocolId, this.loadTile);
  }

  public dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    removeProtocol(protocolId);
  }

  private readonly loadTile: AddProtocolAction = async ({ url }, abortController) => {
    const address = /^street-view-coverage:\/\/(\d+)\/(\d+)\/(\d+)$/u.exec(url);
    if (address === null) throw new Error('Invalid Street View coverage tile address.');
    const [, z = '', x = '', y = ''] = address;
    const tile = await this.http
      .get(
        googleStreetViewCoverageTileUrl
          .replace('{z}', z)
          .replace('{x}', x)
          .replace('{y}', y),
        { signal: abortController.signal },
      )
      .blob();
    const bitmap = await createImageBitmap(tile);
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context === null)
        throw new Error('Street View coverage canvas is unavailable.');
      context.drawImage(bitmap, 0, 0);
      const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
      emphasizeGoogleStreetViewPhotospheres(image.data, image.width, image.height);
      // MapLibre takes a returned ImageBitmap as the tile image without re-decoding.
      return { data: await createImageBitmap(image) };
    } finally {
      bitmap.close();
    }
  };
}
