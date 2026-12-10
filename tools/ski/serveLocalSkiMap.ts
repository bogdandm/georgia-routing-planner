import { randomBytes } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';

import type { Connect } from 'vite';

interface ByteRange {
  start: number;
  end: number;
}

function readRange(header: string, length: number): ByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  const [, first, last] = match ?? [];
  if (!first && !last) return null;
  if (!first) {
    const suffix = Number(last);
    return Number.isSafeInteger(suffix) && suffix > 0
      ? { start: Math.max(0, length - suffix), end: length - 1 }
      : null;
  }
  const start = Number(first);
  const end = last ? Number(last) : length - 1;
  return Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start <= end &&
    start < length
    ? { start, end: Math.min(end, length - 1) }
    : null;
}

/** Mount below a dev-only URL prefix. A new server instance publishes a fresh release URL. */
export async function serveLocalSkiMap(
  archivePath: string,
): Promise<Connect.NextHandleFunction> {
  const archive = await open(archivePath, 'r');
  let metadata: BigIntStats;
  try {
    metadata = await archive.stat({ bigint: true });
    const header = Buffer.alloc(8);
    if (
      !metadata.isFile() ||
      metadata.size < 127n ||
      (await archive.read(header, 0, header.length, 0)).bytesRead !== header.length ||
      header.toString('latin1', 0, 7) !== 'PMTiles' ||
      header[7] !== 3
    ) {
      throw new Error('SKI_MAP_ARCHIVE must point to a PMTiles v3 archive');
    }
  } finally {
    await archive.close();
  }
  const id = BigInt(`0x${randomBytes(16).toString('hex')}`);
  const release = `${new Date().toISOString().slice(0, 10)}.${String(id)}`;
  const manifest = JSON.stringify({ latest: release });
  const archiveUrl = `/runs/${release}.pmtiles`;
  const size = Number(metadata.size);

  async function respond(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const path = request.url?.split('?', 1)[0];
    const head = request.method === 'HEAD';
    response.setHeader('Cache-Control', 'no-store');
    // Keep this route on loopback Host values even when Vite allows other hosts.
    if (
      !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host ?? '')
    ) {
      response.writeHead(403).end();
      return;
    }
    if (path !== '/latest.json' && path !== archiveUrl) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'GET' && !head) {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    if (path === '/latest.json') {
      response
        .writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(manifest),
        })
        .end(head ? undefined : manifest);
      return;
    }

    const requestedRange = request.headers.range;
    const header =
      !head && /^bytes=/i.test(requestedRange ?? '') ? requestedRange : undefined;
    const range =
      header === undefined ? { start: 0, end: size - 1 } : readRange(header, size);
    if (!range) {
      response.writeHead(416, { 'Content-Range': `bytes */${String(size)}` }).end();
      return;
    }
    const file = await open(archivePath, 'r');
    try {
      const current = await file.stat({ bigint: true });
      if (
        current.ino !== metadata.ino ||
        current.size !== metadata.size ||
        current.mtimeNs !== metadata.mtimeNs
      ) {
        response
          .writeHead(410)
          .end('Local ski archive changed. Restart the dev server.');
        return;
      }
      const { start, end } = range;
      const headers: Record<string, string | number> = {
        'Accept-Ranges': 'bytes',
        'Content-Type': 'application/octet-stream',
        'Content-Length': end - start + 1,
      };
      if (header !== undefined)
        headers['Content-Range'] =
          `bytes ${String(start)}-${String(end)}/${String(size)}`;
      response.writeHead(header === undefined ? 200 : 206, headers);
      if (head) {
        response.end();
        return;
      }
      await pipeline(file.createReadStream({ start, end }), response);
    } finally {
      await file.close();
    }
  }

  return (request, response, next) => {
    void respond(request, response).catch((error: unknown) => {
      if (!response.headersSent) next(error);
      else response.destroy(error instanceof Error ? error : undefined);
    });
  };
}
