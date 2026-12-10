import ky from 'ky';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';

import { LatestReleaseArchiveSource } from '@/presentation/map/PmtilesProtocol';
import { mswServer } from '@test/setup/mswServer';

const overture = {
  id: 'overture-base',
  releaseCatalogUrl: 'https://catalog.test/catalog.json',
  archiveUrlTemplate: 'https://archive.test/tiles/{release}/base.pmtiles',
} as const;

// The ski archive as the Vite dev server serves it under a GitHub Pages-style base path.
const skiRuns = {
  id: 'ski-runs',
  releaseCatalogUrl: 'http://localhost:5184/trails/__ski-map/latest.json',
  archiveUrlTemplate: 'http://localhost:5184/trails/__ski-map/runs/{release}.pmtiles',
} as const;

const archive = Uint8Array.from({ length: 64 }, (_, index) => index);

function serveCatalog(
  url: string,
  respond: () => Response,
): {
  readonly requests: () => number;
} {
  let requests = 0;
  mswServer.use(
    http.get(url, () => {
      requests += 1;
      return respond();
    }),
  );
  return { requests: () => requests };
}

function serveArchive(url: string): void {
  mswServer.use(
    http.get(url, ({ request }) => {
      const match = /^bytes=(\d+)-(\d+)$/u.exec(request.headers.get('range') ?? '');
      if (match === null) return new HttpResponse(null, { status: 400 });
      const start = Number(match[1]);
      const end = Number(match[2]);
      const body = archive.slice(start, end + 1);
      return new HttpResponse(body, {
        status: 206,
        headers: {
          'content-length': String(body.byteLength),
          'content-range': `bytes ${String(start)}-${String(end)}/${String(archive.byteLength)}`,
        },
      });
    }),
  );
}

describe('LatestReleaseArchiveSource', () => {
  it('reads byte ranges from the latest release and looks the release up once', async () => {
    const catalog = serveCatalog(overture.releaseCatalogUrl, () =>
      HttpResponse.json({ latest: '2026-11-18.0' }),
    );
    serveArchive('https://archive.test/tiles/2026-11-18.0/base.pmtiles');
    const source = new LatestReleaseArchiveSource(overture, ky.create(), 5_000);

    const [first, second] = await Promise.all([
      source.getBytes(0, 4),
      source.getBytes(10, 3),
    ]);

    expect([...new Uint8Array(first.data)]).toEqual([0, 1, 2, 3]);
    expect([...new Uint8Array(second.data)]).toEqual([10, 11, 12]);
    expect(catalog.requests()).toBe(1);
  });

  it('fails for the session when the catalog names no release', async () => {
    const catalog = serveCatalog(overture.releaseCatalogUrl, () =>
      HttpResponse.json({ latest: 'latest' }),
    );
    const source = new LatestReleaseArchiveSource(overture, ky.create(), 5_000);

    await expect(source.getBytes(0, 4)).rejects.toThrow();
    await expect(source.getBytes(0, 4)).rejects.toThrow();
    expect(catalog.requests()).toBe(1);
  });

  it('keeps each archive keyed and resolved independently', async () => {
    const overtureCatalog = serveCatalog(overture.releaseCatalogUrl, () =>
      HttpResponse.json({ latest: '2026-11-18.0' }),
    );
    const skiCatalog = serveCatalog(skiRuns.releaseCatalogUrl, () =>
      HttpResponse.json({ latest: '2026-12-04.1733270400' }),
    );
    serveArchive('https://archive.test/tiles/2026-11-18.0/base.pmtiles');
    serveArchive(
      'http://localhost:5184/trails/__ski-map/runs/2026-12-04.1733270400.pmtiles',
    );
    const overtureSource = new LatestReleaseArchiveSource(overture, ky.create(), 5_000);
    const skiSource = new LatestReleaseArchiveSource(skiRuns, ky.create(), 5_000);

    const [ski, , point] = await Promise.all([
      skiSource.getBytes(20, 2),
      skiSource.getBytes(0, 1),
      overtureSource.getBytes(5, 2),
    ]);

    expect([skiSource.getKey(), overtureSource.getKey()]).toEqual([
      'ski-runs',
      'overture-base',
    ]);
    expect([...new Uint8Array(ski.data)]).toEqual([20, 21]);
    expect([...new Uint8Array(point.data)]).toEqual([5, 6]);
    expect(skiCatalog.requests()).toBe(1);
    expect(overtureCatalog.requests()).toBe(1);
  });

  it('keeps the shared release lookup when the first tile is cancelled', async () => {
    // The configured TypeScript lib predates `Promise.withResolvers`.
    let openCatalog: () => void = () => undefined;
    const catalogGate = new Promise<void>((resolve) => {
      openCatalog = resolve;
    });
    const catalog = serveCatalog(skiRuns.releaseCatalogUrl, () =>
      HttpResponse.json({ latest: '2026-12-04.1' }),
    );
    serveArchive('http://localhost:5184/trails/__ski-map/runs/2026-12-04.1.pmtiles');
    const http = ky.create({
      hooks: { beforeRequest: [() => catalogGate] },
    });
    const source = new LatestReleaseArchiveSource(skiRuns, http, 5_000);
    const cancelled = new AbortController();

    const first = source.getBytes(0, 2, cancelled.signal);
    const second = source.getBytes(2, 2);
    cancelled.abort();
    openCatalog();

    await expect(first).rejects.toThrow();
    expect([...new Uint8Array((await second).data)]).toEqual([2, 3]);
    expect(catalog.requests()).toBe(1);
  });

  it('fails only the archive whose catalog is missing until the page is recreated', async () => {
    const skiCatalog = serveCatalog(
      skiRuns.releaseCatalogUrl,
      () => new HttpResponse(null, { status: 404 }),
    );
    serveCatalog(overture.releaseCatalogUrl, () =>
      HttpResponse.json({ latest: '2026-11-18.0' }),
    );
    serveArchive('https://archive.test/tiles/2026-11-18.0/base.pmtiles');
    const skiSource = new LatestReleaseArchiveSource(skiRuns, ky.create(), 5_000);
    const overtureSource = new LatestReleaseArchiveSource(overture, ky.create(), 5_000);

    await expect(skiSource.getBytes(0, 4)).rejects.toThrow();
    await expect(skiSource.getBytes(0, 4)).rejects.toThrow();
    await expect(overtureSource.getBytes(0, 2)).resolves.toBeDefined();
    expect(skiCatalog.requests()).toBe(1);

    // A recreated page builds a new source and looks the release up again.
    const recreated = new LatestReleaseArchiveSource(skiRuns, ky.create(), 5_000);
    await expect(recreated.getBytes(0, 4)).rejects.toThrow();
    expect(skiCatalog.requests()).toBe(2);
  });
});
