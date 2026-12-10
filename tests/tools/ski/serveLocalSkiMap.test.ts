import { once } from 'node:events';
import { mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';

import type { Connect } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { serveLocalSkiMap } from '../../../tools/ski/serveLocalSkiMap';

const archive = Buffer.concat([Buffer.from('PMTiles\x03'), Buffer.alloc(120, 42)]);
let directory: string;
let archivePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ski-map-test-'));
  archivePath = join(directory, 'ski-runs.pmtiles');
  await writeFile(archivePath, archive);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

// Exercise Node HTTP and streaming without binding a port or starting Vite.
async function request(
  middleware: Connect.NextHandleFunction,
  path: string,
  options: { method?: 'HEAD'; range?: string; host?: string } = {},
) {
  const server = createServer((req, res) => {
    middleware(req, res, (error: unknown) =>
      res.destroy(error instanceof Error ? error : undefined),
    );
  });
  const chunks: Buffer[] = [];
  const socket = new Duplex({
    read() {
      return undefined;
    },
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  const completed = once(socket, 'finish');
  server.emit('connection', socket);
  const rangeHeader = options.range ? `Range: ${options.range}\r\n` : '';
  socket.push(
    `${options.method ?? 'GET'} ${path} HTTP/1.1\r\nHost: ${options.host ?? 'localhost'}\r\nConnection: close\r\n${rangeHeader}\r\n`,
  );
  try {
    await completed;
  } finally {
    socket.destroy();
  }
  const output = Buffer.concat(chunks);
  const headerEnd = output.indexOf('\r\n\r\n');
  return {
    headers: output.toString('utf8', 0, headerEnd).toLowerCase(),
    body: output.subarray(headerEnd + 4),
  };
}

async function getArchiveUrl(middleware: Connect.NextHandleFunction): Promise<string> {
  const response = await request(middleware, '/latest.json');
  expect(response.headers).toContain('http/1.1 200');
  expect(response.headers).toContain('content-type: application/json');
  const json: unknown = JSON.parse(response.body.toString('utf8'));
  if (
    typeof json !== 'object' ||
    json === null ||
    !('latest' in json) ||
    typeof json.latest !== 'string'
  ) {
    throw new Error('Expected a release pointer in the dev catalog');
  }
  expect(json.latest).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
  return `/runs/${json.latest}.pmtiles`;
}

describe('serveLocalSkiMap', () => {
  it('serves the catalog archive through HTTP byte ranges', async () => {
    const middleware = serveLocalSkiMap(archivePath);
    const url = await getArchiveUrl(middleware);
    const response = await request(middleware, url, { range: 'bytes=0-126' });
    expect(response.headers).toContain('http/1.1 206');
    expect(response.headers).toContain('content-range: bytes 0-126/128');
    expect(response.body).toEqual(archive.subarray(0, 127));
  });

  it('finds an archive built after the first request without reinitializing the dev server', async () => {
    const laterPath = join(directory, 'not-built-yet.pmtiles');
    const middleware = serveLocalSkiMap(laterPath);
    const missing = await request(middleware, '/latest.json');
    expect(missing.headers).toContain('http/1.1 404');
    expect(missing.body.toString()).toContain('Local ski archive has not been built');

    await writeFile(laterPath, archive);
    const url = await getArchiveUrl(middleware);
    const response = await request(middleware, url, { range: 'bytes=0-126' });
    expect(response.headers).toContain('http/1.1 206');
    expect(response.body).toEqual(archive.subarray(0, 127));
  });

  it('ignores ranges on HEAD and unknown range units, but rejects out-of-bounds byte ranges', async () => {
    const middleware = serveLocalSkiMap(archivePath);
    const url = await getArchiveUrl(middleware);
    const head = await request(middleware, url, { method: 'HEAD', range: 'bytes=0-7' });
    expect(head.headers).toContain('http/1.1 200');
    expect(head.headers).toContain('content-length: 128');
    expect(head.headers).toContain('accept-ranges: bytes');
    expect(head.body).toHaveLength(0);
    const unknownUnit = await request(middleware, url, { range: 'items=0-7' });
    expect(unknownUnit.headers).toContain('http/1.1 200');
    expect(unknownUnit.body).toEqual(archive);
    const outside = await request(middleware, url, { range: 'bytes=128-129' });
    expect(outside.headers).toContain('http/1.1 416');
    expect(outside.headers).toContain('content-range: bytes */128');
  });

  it('only serves the archive to loopback hostnames, on any dev port', async () => {
    const middleware = serveLocalSkiMap(archivePath);
    const url = await getArchiveUrl(middleware);
    const local = await request(middleware, url, {
      host: '127.0.0.1:5184',
      range: 'bytes=-2',
    });
    expect(local.headers).toContain('http/1.1 206');
    expect(local.body).toEqual(archive.subarray(-2));
    const nonLocal = await request(middleware, url, {
      host: 'ski.example.org',
      range: 'bytes=0-126',
    });
    expect(nonLocal.headers).toContain('http/1.1 403');
    expect(nonLocal.body.includes(archive.subarray(0, 8))).toBe(false);
  });

  it('does not expose unlisted files or reuse a release after replacing the archive', async () => {
    const timestamp = new Date('2026-01-01T00:00:00Z');
    await utimes(archivePath, timestamp, timestamp);
    const middleware = serveLocalSkiMap(archivePath);
    const url = await getArchiveUrl(middleware);
    const unlisted = await request(middleware, '/runs/unlisted.pmtiles');
    expect(unlisted.headers).toContain('http/1.1 404');
    const replacement = join(directory, 'replacement.pmtiles');
    await writeFile(replacement, archive);
    await utimes(replacement, timestamp, timestamp);
    await rename(replacement, archivePath);
    const old = await request(middleware, url, { range: 'bytes=0-126' });
    expect(old.headers).toContain('http/1.1 410');
    expect(old.body.toString()).toContain('Restart the dev server');
    const restarted = serveLocalSkiMap(archivePath);
    expect(await getArchiveUrl(restarted)).not.toBe(url);
    const stale = await request(restarted, url, { range: 'bytes=0-126' });
    expect(stale.headers).toContain('http/1.1 404');
  });
});
