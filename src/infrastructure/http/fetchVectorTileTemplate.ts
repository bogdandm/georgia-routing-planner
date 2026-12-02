import type { KyInstance } from 'ky';
import { z } from 'zod';

const tileJsonSchema = z.looseObject({
  tiles: z.array(z.string()).min(1),
  maxzoom: z.number().int(),
});

/** The first `{z}/{x}/{y}` tile URL of a TileJSON document, resolved against it; null when it has none or stops below `zoom`. */
export async function fetchVectorTileTemplate(
  httpClient: KyInstance,
  tileJsonUrl: string,
  zoom: number,
  request: {
    readonly signal: AbortSignal;
    readonly timeoutMs: number;
    readonly operationId: string;
  },
): Promise<string | null> {
  const tileJson = tileJsonSchema.parse(
    await httpClient
      .get(tileJsonUrl, {
        context: { operationId: request.operationId },
        signal: request.signal,
        timeout: request.timeoutMs,
      })
      .json<unknown>(),
  );
  const template = tileJson.tiles.find(
    (candidate) =>
      candidate.includes('{z}') &&
      candidate.includes('{x}') &&
      candidate.includes('{y}'),
  );
  if (tileJson.maxzoom < zoom || template === undefined) return null;
  return new URL(template, tileJsonUrl)
    .toString()
    .replaceAll('%7B', '{')
    .replaceAll('%7D', '}');
}
