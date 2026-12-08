import { addProtocol, type AddProtocolAction, removeProtocol } from 'maplibre-gl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkerRpcEndpoint } from '@/infrastructure/runtime/WorkerRpc';
import { googleStreetViewCoverageRenderMethod } from '@/infrastructure/streetView/googleStreetViewCoverage';
import { MapLibreStreetViewCoverageProtocol } from '@/presentation/map/StreetViewCoverageProtocol';

vi.mock('maplibre-gl', () => ({ addProtocol: vi.fn(), removeProtocol: vi.fn() }));

class FakeImageBitmap {
  public readonly width = 512;
}

/** Worker double that records RPC requests and answers them on demand. */
class FakeCoverageWorker implements WorkerRpcEndpoint {
  public readonly requests: { requestId: number; method: unknown; payload: unknown }[] =
    [];
  public terminated = false;
  readonly #listeners = new Map<string, Set<EventListener>>();

  public postMessage(message: unknown): void {
    const { type, requestId, method, payload } = message as Readonly<
      Record<string, unknown>
    >;
    if (type === 'request' && typeof requestId === 'number') {
      this.requests.push({ requestId, method, payload });
    }
  }

  public addEventListener(type: string, listener: EventListener): void {
    const listeners = this.#listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  public removeEventListener(type: string, listener: EventListener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  public terminate(): void {
    this.terminated = true;
  }

  public respond(value: unknown): void {
    const request = this.requests.at(-1);
    if (request === undefined) throw new Error('No worker request to answer.');
    for (const listener of this.#listeners.get('message') ?? []) {
      listener(
        new MessageEvent('message', {
          data: { type: 'result', requestId: request.requestId, value },
        }),
      );
    }
  }
}

function loadTile(url: string) {
  const loader: AddProtocolAction | undefined = vi
    .mocked(addProtocol)
    .mock.calls.at(-1)?.[1];
  if (loader === undefined) throw new Error('The coverage protocol is not registered.');
  return loader({ url, type: 'image' }, new AbortController());
}

beforeEach(() => {
  vi.stubGlobal('ImageBitmap', FakeImageBitmap);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(addProtocol).mockClear();
  vi.mocked(removeProtocol).mockClear();
});

describe('MapLibreStreetViewCoverageProtocol', () => {
  it('starts its worker with the first tile and returns the rendered tile image', async () => {
    const worker = new FakeCoverageWorker();
    const workerFactory = vi.fn(() => worker);
    const protocol = new MapLibreStreetViewCoverageProtocol(workerFactory);
    expect(workerFactory).not.toHaveBeenCalled();

    const tile = loadTile('street-view-coverage://15/20456/12092');
    expect(worker.requests).toEqual([
      {
        requestId: 1,
        method: googleStreetViewCoverageRenderMethod,
        payload: { z: 15, x: 20456, y: 12092 },
      },
    ]);
    const bitmap = new FakeImageBitmap();
    worker.respond(bitmap);

    await expect(tile).resolves.toEqual({ data: bitmap });
    protocol.dispose();
    expect(removeProtocol).toHaveBeenCalledWith('street-view-coverage');
    expect(worker.terminated).toBe(true);
  });

  it('rejects addresses that are not coverage tiles and worker answers without an image', async () => {
    const worker = new FakeCoverageWorker();
    const protocol = new MapLibreStreetViewCoverageProtocol(() => worker);

    await expect(loadTile('street-view-coverage://15/x/12092')).rejects.toThrow(
      'Invalid Street View coverage tile address.',
    );
    const tile = loadTile('street-view-coverage://15/20456/12092');
    worker.respond({ data: 'not an image' });
    await expect(tile).rejects.toThrow('returned no tile image');
    protocol.dispose();
  });
});
