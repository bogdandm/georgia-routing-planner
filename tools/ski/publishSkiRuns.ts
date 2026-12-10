import { openAsBlob } from 'node:fs';

import { z } from 'zod';

const bucket = 'ski-map-data';
const browserOrigin = 'https://trail-planner.bogdandm.com';
const pmtilesHeaderBytes = 127;
const maximumArchiveBytes = 45_000_000;
const releaseFormat = /^\d{4}-\d{2}-\d{2}\.\d+$/;
const archiveNameFormat = /^\d{4}-\d{2}-\d{2}\.\d+\.pmtiles$/;
const pageSize = 100;

const keyList = z.array(
  z.object({ id: z.string().nullish(), type: z.string().nullish(), name: z.string() }),
);
const revealedKey = z.object({
  api_key: z.string().regex(/^sb_secret_[a-zA-Z0-9_-]+$/),
});
const objectList = z.array(z.object({ name: z.string() }));
const catalogInfo = z.object({
  metadata: z.object({
    releases: z.array(z.string().regex(releaseFormat)).min(1).max(4),
  }),
});

async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function request(
  operation: string,
  url: string,
  init: RequestInit,
  expectedStatuses?: readonly number[],
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new Error(`${operation} failed (network error or redirect)`);
  }
  if (
    expectedStatuses === undefined
      ? !response.ok
      : !expectedStatuses.includes(response.status)
  ) {
    await discardBody(response);
    throw new Error(`${operation} failed (HTTP ${String(response.status)})`);
  }
  return response;
}

async function readJson<T>(
  response: Response,
  schema: z.ZodType<T>,
  operation: string,
): Promise<T> {
  try {
    return schema.parse(await response.json());
  } catch {
    throw new Error(
      `${operation} returned invalid data (HTTP ${String(response.status)})`,
    );
  }
}

async function projectKey(ref: string, accessToken: string): Promise<string> {
  const keyName = 'ski_map_publisher';
  const url = `https://api.supabase.com/v1/projects/${ref}/api-keys`;
  const init = { headers: { Authorization: `Bearer ${accessToken}` } };
  const list = await readJson(
    await request('List project API key metadata', url, init),
    keyList,
    'Key list',
  );
  const matches = list.filter((key) => key.type === 'secret' && key.name === keyName);
  const id = z.uuid().safeParse(matches[0]?.id);
  if (matches.length !== 1 || !id.success) {
    throw new Error(`Expected exactly one secret project key named ${keyName}`);
  }
  const response = await request(
    'Read ski map publisher key',
    `${url}/${id.data}?reveal=true`,
    init,
  );
  return (await readJson(response, revealedKey, 'Publisher key')).api_key;
}

function compareArchiveNames(a: string, b: string): number {
  const dateOrder = a.slice(0, 10).localeCompare(b.slice(0, 10));
  if (dateOrder !== 0) return dateOrder;
  const aRun = BigInt(a.slice(11, -8));
  const bRun = BigInt(b.slice(11, -8));
  return aRun < bRun ? -1 : aRun > bRun ? 1 : 0;
}

async function retainedReleases(
  objectsUrl: string,
  key: string,
  current: string,
): Promise<string[]> {
  const response = await request(
    'Read ski catalog release history',
    `${objectsUrl}/info/authenticated/${bucket}/latest.json`,
    { headers: { apikey: key }, cache: 'no-store' },
    [200, 400, 404],
  );
  if (response.status === 404) {
    await discardBody(response);
    return [current];
  }
  if (response.status === 400) {
    // Storage wraps a missing object as HTTP 400 with an embedded 404.
    await readJson(
      response,
      z.object({ code: z.literal('NoSuchKey'), statusCode: z.literal('404') }),
      'Ski catalog release history',
    );
    return [current];
  }
  const { metadata } = await readJson(
    response,
    catalogInfo,
    'Ski catalog release history',
  );
  return [...new Set([current, ...metadata.releases])].slice(0, 4);
}

async function cleanOldArchives(
  objectsUrl: string,
  key: string,
  current: string,
  releases: readonly string[],
): Promise<void> {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  const retain = new Set(releases.map((release) => `${release}.pmtiles`));
  const expiredNames = new Set<string>();
  for (let offset = 0; ; offset += pageSize) {
    const response = await request(
      'List ski archives',
      `${objectsUrl}/list/${bucket}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          prefix: 'runs/',
          limit: pageSize,
          offset,
          sortBy: { column: 'name', order: 'asc' },
        }),
      },
    );
    const entries = await readJson(response, objectList, 'Ski archive listing');
    for (const { name } of entries) {
      if (
        archiveNameFormat.test(name) &&
        !retain.has(name) &&
        compareArchiveNames(name, current) < 0
      ) {
        expiredNames.add(name);
      }
    }
    if (entries.length < pageSize) break;
  }
  const expired = [...expiredNames];
  for (let start = 0; start < expired.length; start += pageSize) {
    const response = await request(
      'Remove expired ski archives',
      `${objectsUrl}/${bucket}`,
      {
        method: 'DELETE',
        headers,
        body: JSON.stringify({
          prefixes: expired
            .slice(start, start + pageSize)
            .map((name) => `runs/${name}`),
        }),
      },
    );
    await discardBody(response);
  }
}

/** Publish an immutable archive first; only a working public range advances the catalog. */
export async function publishSkiRuns(
  archive: Blob,
  release: string,
  projectUrl: string,
  accessToken: string,
): Promise<void> {
  const ref = /^https:\/\/([a-z]{20})\.supabase\.co\/?$/.exec(projectUrl)?.[1];
  if (!ref) throw new Error('SUPABASE_URL must be an HTTPS Supabase project origin');
  if (!accessToken) throw new Error('SUPABASE_ACCESS_TOKEN is required');
  if (!releaseFormat.test(release))
    throw new Error('Expected release in YYYY-MM-DD.<digits> format');
  if (archive.size < pmtilesHeaderBytes || archive.size > maximumArchiveBytes) {
    throw new Error(
      `Invalid PMTiles archive size (expected ${String(pmtilesHeaderBytes)}–${String(maximumArchiveBytes)} bytes)`,
    );
  }

  const key = await projectKey(ref, accessToken);
  const objectsUrl = `https://${ref}.supabase.co/storage/v1/object`;
  const name = `${release}.pmtiles`;
  const path = `${bucket}/runs/${name}`;
  const upload = await request(
    'Upload ski archive (45 MB bucket limit)',
    `${objectsUrl}/${path}`,
    {
      method: 'POST',
      headers: {
        apikey: key,
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'max-age=31536000',
      },
      body: archive,
    },
  );
  await discardBody(upload);

  const range = await request(
    'Verify public ski archive range',
    `${objectsUrl}/public/${path}`,
    {
      headers: {
        Range: `bytes=0-${String(pmtilesHeaderBytes - 1)}`,
        Origin: browserOrigin,
      },
    },
    [206],
  );
  const allowOrigin = range.headers.get('Access-Control-Allow-Origin');
  if (
    range.headers.get('Content-Range') !==
      `bytes 0-${String(pmtilesHeaderBytes - 1)}/${String(archive.size)}` ||
    (allowOrigin !== browserOrigin && allowOrigin !== '*')
  ) {
    await discardBody(range);
    throw new Error(
      'Public ski archive returned invalid Content-Range or CORS (HTTP 206)',
    );
  }
  let header: Buffer;
  try {
    header = Buffer.from(await range.arrayBuffer());
  } catch {
    throw new Error('Could not read public ski archive range (HTTP 206)');
  }
  if (
    header.length !== pmtilesHeaderBytes ||
    header.toString('ascii', 0, 7) !== 'PMTiles' ||
    header[7] !== 3
  ) {
    throw new Error('Public ski archive range is not a PMTiles v3 header (HTTP 206)');
  }

  // Store only successfully published IDs with the pointer, atomically with its upsert.
  const releases = await retainedReleases(objectsUrl, key, release);
  const manifest = await request(
    'Update ski release catalog',
    `${objectsUrl}/${bucket}/latest.json`,
    {
      method: 'POST',
      headers: {
        apikey: key,
        'Content-Type': 'application/json',
        'Cache-Control': 'max-age=300',
        'x-upsert': 'true',
        'x-metadata': Buffer.from(JSON.stringify({ releases })).toString('base64'),
      },
      body: JSON.stringify({ latest: release }),
    },
  );
  await discardBody(manifest);
  try {
    await cleanOldArchives(objectsUrl, key, name, releases);
  } catch (error) {
    const details = error instanceof Error ? `: ${error.message}` : '';
    throw new Error(
      `Ski release ${release} is live, but archive cleanup failed${details}`,
      { cause: error },
    );
  }
}

async function main() {
  const [archivePath, release, ...extra] = process.argv.slice(2);
  if (!archivePath?.endsWith('.pmtiles') || !release || extra.length !== 0) {
    throw new Error('Usage: pnpm ski:publish <archive.pmtiles> <release>');
  }
  const archive = await openAsBlob(archivePath);
  await publishSkiRuns(
    archive,
    release,
    process.env.SUPABASE_URL ?? '',
    process.env.SUPABASE_ACCESS_TOKEN ?? '',
  );
  console.log(`Published ski release ${release}`);
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Ski archive publication failed',
    );
    process.exitCode = 1;
  });
}
