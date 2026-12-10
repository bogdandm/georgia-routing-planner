import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { createGunzip } from 'node:zlib';

import { toSkiRunFeature } from './skiRunFeature';

const runsUrl = 'https://tiles.openskimap.org/geojson/runs.geojson';
const minimumRuns = 50_000;
const maximumArchiveBytes = 45_000_000;
const attribution =
  'OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who’s On First, © Mapterhorn';

/** OpenSkiData emits one record per line and standalone commas between records. */
export async function* readSkiRunFeatures(lines: AsyncIterable<string>) {
  let expected:
    'opener' | 'first record or end' | 'record' | 'separator or end' | 'EOF' = 'opener';
  let lineNumber = 0;
  for await (const rawLine of lines) {
    lineNumber += 1;
    const line = rawLine.trim();
    if (!line) continue;

    if (
      expected === 'opener' &&
      /^\{\s*"type"\s*:\s*"FeatureCollection"\s*,\s*"features"\s*:\s*\[$/.test(line)
    ) {
      expected = 'first record or end';
    } else if (
      (expected === 'first record or end' || expected === 'separator or end') &&
      line === ']}'
    ) {
      expected = 'EOF';
    } else if (expected === 'separator or end' && line === ',') {
      expected = 'record';
    } else if (
      (expected === 'first record or end' || expected === 'record') &&
      line.startsWith('{')
    ) {
      let feature;
      try {
        feature = toSkiRunFeature(JSON.parse(line));
      } catch (cause) {
        throw new Error(`Invalid OpenSkiData feature at line ${String(lineNumber)}`, {
          cause,
        });
      }
      expected = 'separator or end';
      if (feature) yield feature;
    } else {
      throw new Error(
        `Invalid OpenSkiData framing at line ${String(lineNumber)}: expected ${expected}`,
      );
    }
  }
  if (expected !== 'EOF')
    throw new Error(`Incomplete OpenSkiData collection: expected ${expected}`);
}

async function openRuns(input: string | undefined): Promise<Readable> {
  if (input) {
    const file = createReadStream(input);
    return input.endsWith('.gz') ? file.compose<Readable>(createGunzip()) : file;
  }

  const response = await fetch(runsUrl, {
    signal: AbortSignal.timeout(300_000),
    redirect: 'error',
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error(`OpenSkiData download failed (HTTP ${String(response.status)})`);
  }
  return Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    options: { input: { type: 'string' } },
    allowPositionals: true,
  });
  const [output] = positionals;
  if (
    positionals.length !== 1 ||
    !output?.endsWith('.pmtiles') ||
    values.input === ''
  ) {
    throw new Error(
      'Usage: pnpm ski:build <output.pmtiles> [--input <runs.geojson[.gz]>]',
    );
  }

  const destination = resolve(output);
  const temporary = await mkdtemp(join(dirname(destination), '.ski-runs-'));
  try {
    const ndjson = join(temporary, 'runs.ndjson');
    const archive = join(temporary, 'ski-runs.pmtiles');
    let retained = 0;
    await pipeline(
      await openRuns(values.input),
      async function* (chunks) {
        const lines = createInterface({
          input: Readable.from(chunks),
          crlfDelay: Infinity,
        });
        try {
          for await (const feature of readSkiRunFeatures(lines)) {
            retained += 1;
            yield `${JSON.stringify(feature)}\n`;
          }
        } finally {
          lines.close();
        }
      },
      createWriteStream(ndjson),
    );
    if (retained < minimumRuns) {
      throw new Error(
        `Expected at least ${String(minimumRuns)} worldwide downhill runs; retained ${String(retained)}`,
      );
    }

    execFileSync(
      'tippecanoe',
      [
        '-o',
        archive,
        '-l',
        'ski_runs',
        '-Z10',
        '-z13',
        '-r1',
        `--attribution=${attribution}`,
        ndjson,
      ],
      { stdio: 'inherit' },
    );
    const { size } = await stat(archive);
    if (size > maximumArchiveBytes) {
      throw new Error(
        `Archive is ${String(size)} bytes; limit is ${String(maximumArchiveBytes)} bytes`,
      );
    }
    await rename(archive, destination);
    console.log(
      `Built ${destination}: ${String(retained)} downhill runs, ${String(size)} bytes`,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Ski archive build failed');
    process.exitCode = 1;
  });
}
