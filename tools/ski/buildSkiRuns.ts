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

import { z } from 'zod';

import { toSkiRunFeature } from './skiRunFeature';

const runsUrl = 'https://tiles.openskimap.org/geojson/runs.geojson';
const liftsUrl = 'https://tiles.openskimap.org/geojson/lifts.geojson';
const minimumRuns = 50_000;
const maximumArchiveBytes = 45_000_000;
const attribution =
  'OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who’s On First, © Mapterhorn';

const liftSchema = z.object({
  type: z.literal('Feature'),
  properties: z.object({
    type: z.literal('lift'),
    id: z.string().min(1),
    liftType: z.string().regex(/^[a-z][a-z0-9_-]*$/),
    stations: z.array(
      z.object({
        type: z.literal('Feature'),
        properties: z.object({
          type: z.literal('spot'),
          spotType: z.literal('lift_station'),
          liftId: z.string().nullish(),
          name: z.string().nullish(),
        }),
        geometry: z.object({
          type: z.literal('Point'),
          coordinates: z.tuple([
            z.number().min(-180).max(180),
            z.number().min(-90).max(90),
            z.number().optional(),
          ]),
        }),
      }),
    ),
  }),
});

/** OpenSkiData emits one record per line and standalone commas between records. */
async function* readOpenSkiDataFeatures<T>(
  lines: AsyncIterable<string>,
  parse: (input: unknown) => T | null,
) {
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
        feature = parse(JSON.parse(line));
      } catch (cause) {
        throw new Error(`Invalid OpenSkiData feature at line ${String(lineNumber)}`, {
          cause,
        });
      }
      expected = 'separator or end';
      if (feature !== null) yield feature;
    } else {
      throw new Error(
        `Invalid OpenSkiData framing at line ${String(lineNumber)}: expected ${expected}`,
      );
    }
  }
  if (expected !== 'EOF')
    throw new Error(`Incomplete OpenSkiData collection: expected ${expected}`);
}

export function readSkiRunFeatures(lines: AsyncIterable<string>) {
  return readOpenSkiDataFeatures(lines, toSkiRunFeature);
}

export async function* readSkiLiftStations(lines: AsyncIterable<string>) {
  const seen = new Set<string>();
  for await (const { properties: lift } of readOpenSkiDataFeatures(lines, (input) =>
    liftSchema.parse(input),
  )) {
    if (lift.liftType === 'zip_line') continue;
    for (const { properties: station, geometry } of lift.stations) {
      // Use OpenSkiData's explicit owner, not a nearby (potentially different) lift.
      if (station.liftId !== lift.id) continue;
      const [longitude, latitude] = geometry.coordinates;
      const key = `${String(longitude)},${String(latitude)},${lift.liftType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const name = station.name?.trim();
      const properties: { lift_type: string; name?: string } = {
        lift_type: lift.liftType,
      };
      if (name) properties.name = name;
      yield {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [longitude, latitude] },
        properties,
      };
    }
  }
}

async function openExport(url: string, input: string | undefined): Promise<Readable> {
  if (input) {
    const file = createReadStream(input);
    return input.endsWith('.gz') ? file.compose<Readable>(createGunzip()) : file;
  }

  const response = await fetch(url, {
    signal: AbortSignal.timeout(300_000),
    redirect: 'error',
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error(
      `OpenSkiData download failed for ${url} (HTTP ${String(response.status)})`,
    );
  }
  return Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
}

async function writeNdjson(
  source: Readable,
  path: string,
  readFeatures: (lines: AsyncIterable<string>) => AsyncIterable<object>,
): Promise<number> {
  let retained = 0;
  await pipeline(
    source,
    async function* (chunks) {
      const lines = createInterface({
        input: Readable.from(chunks),
        crlfDelay: Infinity,
      });
      try {
        for await (const feature of readFeatures(lines)) {
          retained += 1;
          yield `${JSON.stringify(feature)}\n`;
        }
      } finally {
        lines.close();
      }
    },
    createWriteStream(path),
  );
  return retained;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    options: { input: { type: 'string' }, 'lifts-input': { type: 'string' } },
    allowPositionals: true,
  });
  const [output] = positionals;
  if (
    positionals.length !== 1 ||
    !output?.endsWith('.pmtiles') ||
    values.input === '' ||
    values['lifts-input'] === ''
  ) {
    throw new Error(
      'Usage: pnpm ski:build <output.pmtiles> [--input <runs.geojson[.gz]>] [--lifts-input <lifts.geojson[.gz]>]',
    );
  }

  const destination = resolve(output);
  const temporary = await mkdtemp(join(dirname(destination), '.ski-runs-'));
  try {
    const runs = join(temporary, 'runs.ndjson');
    const stations = join(temporary, 'stations.ndjson');
    const archive = join(temporary, 'ski-runs.pmtiles');
    const retained = await writeNdjson(
      await openExport(runsUrl, values.input),
      runs,
      readSkiRunFeatures,
    );
    if (retained < minimumRuns) {
      throw new Error(
        `Expected at least ${String(minimumRuns)} worldwide downhill runs; retained ${String(retained)}`,
      );
    }
    const stationCount = await writeNdjson(
      await openExport(liftsUrl, values['lifts-input']),
      stations,
      readSkiLiftStations,
    );
    if (stationCount === 0) throw new Error('No linked lift stations retained');

    execFileSync(
      'tippecanoe',
      [
        '-o',
        archive,
        '-L',
        `ski_runs:${runs}`,
        '-L',
        `ski_lift_stations:${stations}`,
        '-Z10',
        '-z13',
        '-r1',
        // Per-feature minzoom drops many station points in Tippecanoe 2.49.
        '-j',
        '{"ski_lift_stations":[">=","$zoom",12]}',
        `--attribution=${attribution}`,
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
      `Built ${destination}: ${String(retained)} downhill runs, ${String(stationCount)} lift stations, ${String(size)} bytes`,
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
