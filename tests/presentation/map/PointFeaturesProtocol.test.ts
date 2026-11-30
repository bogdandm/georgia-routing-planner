import ky from 'ky';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';

import { LatestReleaseArchiveSource } from '@/presentation/map/PointFeaturesProtocol';
import { mswServer } from '@test/setup/mswServer';

const configuration = {
  id: 'overture-base',
  label: 'Overture Maps',
  releaseCatalogUrl: 'https://catalog.test/catalog.json',
  archiveUrlTemplate: 'https://archive.test/tiles/{release}/base.pmtiles',
  sourceLayers: { water: 'water', land: 'land', infrastructure: 'infrastructure' },
  attribution: 'Overture Maps Foundation',
} as const;

const archive = Uint8Array.from({ length: 64 }, (_, index) => index);

function serveCatalog(body: Readonly<Record<string, string>>): {
  readonly requests: () => number;
} {
  let requests = 0;
  mswServer.use(
    http.get(configuration.releaseCatalogUrl, () => {
      requests += 1;
      return HttpResponse.json(body);
    }),
  );
  return { requests: () => requests };
}

function serveArchive(release: string): void {
  mswServer.use(
    http.get(`https://archive.test/tiles/${release}/base.pmtiles`, ({ request }) => {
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
    const catalog = serveCatalog({ latest: '2026-11-18.0' });
    serveArchive('2026-11-18.0');
    const source = new LatestReleaseArchiveSource(configuration, ky.create(), 5_000);

    const [first, second] = await Promise.all([
      source.getBytes(0, 4),
      source.getBytes(10, 3),
    ]);

    expect([...new Uint8Array(first.data)]).toEqual([0, 1, 2, 3]);
    expect([...new Uint8Array(second.data)]).toEqual([10, 11, 12]);
    expect(catalog.requests()).toBe(1);
  });

  it('fails for the session when the catalog names no release', async () => {
    const catalog = serveCatalog({ latest: 'latest' });
    const source = new LatestReleaseArchiveSource(configuration, ky.create(), 5_000);

    await expect(source.getBytes(0, 4)).rejects.toThrow();
    await expect(source.getBytes(0, 4)).rejects.toThrow();
    expect(catalog.requests()).toBe(1);
  });
});
