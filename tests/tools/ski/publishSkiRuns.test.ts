import { afterEach, describe, expect, it, vi } from 'vitest';

import { publishSkiRuns } from '../../../tools/ski/publishSkiRuns';

const ref = 'abcdefghijklmnopqrst';
const origin = `https://${ref}.supabase.co`;
const metadataUrl = `https://api.supabase.com/v1/projects/${ref}/api-keys`;
const keyId = '11111111-1111-4111-8111-111111111111';
const keyInfo = { type: 'secret', name: 'ski-map-publisher', id: keyId };
const accessToken = 'synthetic-management-token';
const storageKey = 'sb_secret_synthetic_publisher';
const release = '2030-01-20.20';
const bucketUrl = `${origin}/storage/v1/object/ski-map-data`;
const listUrl = `${origin}/storage/v1/object/list/ski-map-data`;
const archiveUrl = `${bucketUrl}/runs/${release}.pmtiles`;
const publicUrl = `${origin}/storage/v1/object/public/ski-map-data/runs/${release}.pmtiles`;
const catalogUrl = `${bucketUrl}/latest.json`;
const browserOrigin = 'https://trail-planner.bogdandm.com';
const header = new Uint8Array(127);
header.set([80, 77, 84, 105, 108, 101, 115, 3]);
const archive = new Blob([header, new Uint8Array(5)]);
const rangeHeaders = {
  'Content-Range': 'bytes 0-126/132',
  'Access-Control-Allow-Origin': browserOrigin,
};

function mockFetch(overrides: Partial<Record<string, () => Response>> = {}) {
  const responses: Record<string, () => Response> = {
    [metadataUrl]: () =>
      Response.json([{ type: 'legacy', name: 'service_role' }, keyInfo]),
    [`${metadataUrl}/${keyId}?reveal=true`]: () =>
      Response.json({ api_key: storageKey }),
    [archiveUrl]: () => new Response(null, { status: 200 }),
    [publicUrl]: () => new Response(header, { status: 206, headers: rangeHeaders }),
    [catalogUrl]: () => new Response(null, { status: 200 }),
    [listUrl]: () =>
      Response.json([
        { name: '2030-01-19.9.pmtiles' },
        { name: '2030-01-19.10.pmtiles' },
        { name: '2030-01-19.11.pmtiles' },
        { name: '2030-01-19.12.pmtiles' },
        { name: '2030-01-20.20.pmtiles' },
        { name: '2030-01-21.21.pmtiles' },
        { name: '2030-01-01.1.pmtiles.bak' },
        { name: 'subdirectory/2030-01-01.1.pmtiles' },
      ]),
    [bucketUrl]: () => Response.json([]),
    ...overrides,
  };
  const fetch = vi.fn((url: string, _init: RequestInit) => {
    const reply = responses[url];
    return reply
      ? Promise.resolve(reply())
      : Promise.reject(new Error('Unexpected request'));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('publishSkiRuns', () => {
  it('limits credentials to their respective APIs and advances the catalog only after public verification', async () => {
    const fetch = mockFetch();
    await publishSkiRuns(archive, release, origin, accessToken);

    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      metadataUrl,
      `${metadataUrl}/${keyId}?reveal=true`,
      archiveUrl,
      publicUrl,
      catalogUrl,
      listUrl,
      bucketUrl,
    ]);
    const [, , upload, range, manifest, listing, deletion] = fetch.mock.calls;
    expect(fetch.mock.calls[0]?.[1].headers).toEqual({
      Authorization: `Bearer ${accessToken}`,
    });
    expect(fetch.mock.calls[1]?.[1].headers).toEqual({
      Authorization: `Bearer ${accessToken}`,
    });
    expect(fetch.mock.calls.every(([, options]) => options.redirect === 'error')).toBe(
      true,
    );
    expect(upload?.[1]).toMatchObject({
      method: 'POST',
      headers: {
        apikey: storageKey,
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'max-age=31536000',
      },
      body: archive,
    });
    expect(new Headers(upload?.[1].headers).has('x-upsert')).toBe(false);
    expect(range?.[1].headers).toEqual({ Range: 'bytes=0-126', Origin: browserOrigin });
    expect(manifest?.[1]).toMatchObject({
      method: 'POST',
      headers: {
        apikey: storageKey,
        'Content-Type': 'application/json',
        'Cache-Control': 'max-age=300',
        'x-upsert': 'true',
      },
      body: JSON.stringify({ latest: release }),
    });
    expect(listing?.[1].body).toBe(
      JSON.stringify({
        prefix: 'runs/',
        limit: 100,
        offset: 0,
        sortBy: { column: 'name', order: 'asc' },
      }),
    );
    expect(deletion?.[1]).toMatchObject({
      method: 'DELETE',
      body: JSON.stringify({ prefixes: ['runs/2030-01-19.9.pmtiles'] }),
    });
  });

  it.each([
    ['full response', () => new Response(header), 'HTTP 200'],
    [
      'wrong size',
      () =>
        new Response(header, {
          status: 206,
          headers: { ...rangeHeaders, 'Content-Range': 'bytes 0-126/127' },
        }),
      'Content-Range or CORS',
    ],
    [
      'missing CORS',
      () =>
        new Response(header, {
          status: 206,
          headers: { 'Content-Range': rangeHeaders['Content-Range'] },
        }),
      'Content-Range or CORS',
    ],
    [
      'invalid header',
      () => new Response(new Uint8Array(127), { status: 206, headers: rangeHeaders }),
      'not a PMTiles v3 header',
    ],
  ])(
    'does not update the manifest after a %s range result',
    async (_label, response, error) => {
      const fetch = mockFetch({ [publicUrl]: response });
      await expect(
        publishSkiRuns(archive, release, origin, accessToken),
      ).rejects.toThrow(error);
      expect(fetch.mock.calls.at(-1)?.[0]).toBe(publicUrl);
      expect(
        fetch.mock.calls.some(([url]) => url === catalogUrl || url === listUrl),
      ).toBe(false);
    },
  );

  it('rejects ambiguous secret metadata without revealing any key', async () => {
    const fetch = mockFetch({ [metadataUrl]: () => Response.json([keyInfo, keyInfo]) });
    await expect(publishSkiRuns(archive, release, origin, accessToken)).rejects.toThrow(
      'exactly one',
    );
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([metadataUrl]);
  });

  it('sanitizes a rejected upload without fetching or changing the public release', async () => {
    const fetch = mockFetch({
      [archiveUrl]: () => new Response(storageKey, { status: 413 }),
    });
    await expect(publishSkiRuns(archive, release, origin, accessToken)).rejects.toThrow(
      /^Upload ski archive \(45 MB bucket limit\) failed \(HTTP 413\)$/,
    );
    expect(fetch.mock.calls.at(-1)?.[0]).toBe(archiveUrl);
  });

  it('reports cleanup failure without undoing the public catalog change', async () => {
    const fetch = mockFetch({
      [bucketUrl]: () => new Response(storageKey, { status: 503 }),
    });
    await expect(publishSkiRuns(archive, release, origin, accessToken)).rejects.toThrow(
      `Ski release ${release} is live, but archive cleanup failed: Remove expired ski archives failed (HTTP 503)`,
    );
    expect(fetch.mock.calls.filter(([url]) => url === catalogUrl)).toHaveLength(1);
    expect(fetch.mock.calls.at(-1)?.[0]).toBe(bucketUrl);
  });

  it.each([
    `${origin}/path`,
    `${origin}?flag`,
    `${origin}#fragment`,
    `https://wrong@${ref}.supabase.co`,
    'http://abcdefghijklmnopqrst.supabase.co',
  ])('refuses to send credentials for a non-origin URL: %s', async (url) => {
    const fetch = mockFetch();
    await expect(publishSkiRuns(archive, release, url, accessToken)).rejects.toThrow(
      'HTTPS Supabase project origin',
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
