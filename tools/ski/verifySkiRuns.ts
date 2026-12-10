import { VectorTile } from '@mapbox/vector-tile';
import { open } from 'node:fs/promises';
import Pbf from 'pbf';
import { PMTiles, TileType, type Source } from 'pmtiles';

const maxArchiveBytes = 45_000_000;
const headerSizeBytes = 127;
const skiColors = {
  green: true,
  blue: true,
  red: true,
  black: true,
  orange: true,
  grey: true,
};
const resorts = [
  { name: 'Gudauri', longitude: 44.485, latitude: 42.475 },
  { name: 'Whistler', longitude: -122.954, latitude: 50.095 },
  { name: 'Niseko', longitude: 140.695, latitude: 42.861 },
];

export async function verifyArchive(path: string): Promise<void> {
  const file = await open(path, 'r');
  try {
    const stats = await file.stat();
    const { size } = stats;
    if (!stats.isFile() || size < headerSizeBytes || size > maxArchiveBytes) {
      throw new Error(
        `Expected a regular PMTiles file within the size limit; got ${String(size)} bytes`,
      );
    }

    const source: Source = {
      getKey: () => path,
      async getBytes(offset, length) {
        // PMTiles probes the first 16 KiB even for valid smaller archives.
        if (offset === 0 && length === 16_384) length = Math.min(length, size);
        if (
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(length) ||
          offset < 0 ||
          length < 0 ||
          offset + length > size
        ) {
          throw new Error(
            `PMTiles range is outside the archive: ${String(offset)} + ${String(length)}`,
          );
        }
        const bytes = new Uint8Array(length);
        let read = 0;
        while (read < length) {
          const { bytesRead } = await file.read(
            bytes,
            read,
            length - read,
            offset + read,
          );
          if (bytesRead === 0) throw new Error('Unexpected EOF reading PMTiles range');
          read += bytesRead;
        }
        return { data: bytes.buffer };
      },
    };
    const { data: headerBytes } = await source.getBytes(0, headerSizeBytes);
    if (new TextDecoder().decode(new Uint8Array(headerBytes, 0, 7)) !== 'PMTiles') {
      throw new Error('Invalid PMTiles signature');
    }
    const archive = new PMTiles(source);
    const header = await archive.getHeader();
    const zoom = header.maxZoom;
    if (
      header.specVersion !== 3 ||
      header.tileType !== TileType.Mvt ||
      header.minZoom !== 10 ||
      zoom !== 13
    ) {
      throw new Error('Expected a PMTiles v3 MVT archive with zooms 10–13');
    }

    let colored = 0;
    let directional = 0;
    const counts: string[] = [];
    const width = 2 ** zoom;
    for (const { name, longitude, latitude } of resorts) {
      const centerX = Math.floor(((longitude + 180) / 360) * width);
      const centerY = Math.floor(
        ((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) * width,
      );
      let features = 0;
      let stations = 0;
      for (let y = centerY - 1; y <= centerY + 1; y++) {
        for (let x = centerX - 1; x <= centerX + 1; x++) {
          const tile = await archive.getZxy(zoom, x, y);
          if (!tile) continue;
          const { ski_lift_stations: stationLayer, ski_runs: runLayer } =
            new VectorTile(new Pbf(new Uint8Array(tile.data))).layers;
          const tileContext = `${name} tile ${String(zoom)}/${String(x)}/${String(y)}`;
          if (stationLayer) {
            for (let i = 0; i < stationLayer.length; i++) {
              const station = stationLayer.feature(i);
              const { lift_type: liftType, name: stationName } = station.properties;
              const context = `${tileContext}, ski_lift_stations feature ${String(i)}`;
              if (
                typeof liftType !== 'string' ||
                !/^[a-z][a-z0-9_-]*$/.test(liftType) ||
                liftType === 'zip_line'
              ) {
                throw new Error(`${context}: missing or invalid lift_type`);
              }
              const points = station.type === 1 ? station.loadGeometry() : undefined;
              if (points?.length !== 1 || points[0]?.length !== 1) {
                throw new Error(`${context}: expected point geometry`);
              }
              for (const key of Object.keys(station.properties)) {
                if (key !== 'lift_type' && key !== 'name') {
                  throw new Error(`${context}: unexpected property ${key}`);
                }
              }
              if (
                'name' in station.properties &&
                (typeof stationName !== 'string' || !stationName.trim())
              ) {
                throw new Error(`${context}: invalid name`);
              }
              stations++;
            }
          }
          if (!runLayer) continue;
          for (let i = 0; i < runLayer.length; i++) {
            const feature = runLayer.feature(i);
            const { properties, type } = feature;
            const { color, label, directed } = properties;
            const context = `${tileContext}, ski_runs feature ${String(i)}`;
            for (const key of Object.keys(properties)) {
              if (key !== 'color' && key !== 'label' && key !== 'directed') {
                throw new Error(`${context}: unexpected property ${key}`);
              }
            }
            if (typeof color !== 'string' || !Object.hasOwn(skiColors, color)) {
              throw new Error(`${context}: missing or invalid color`);
            }
            if (type !== 2 && type !== 3) {
              throw new Error(`${context}: expected line or polygon geometry`);
            }
            const geometry = feature.loadGeometry();
            if (
              geometry.length === 0 ||
              geometry.some((part) => part.length < (type === 2 ? 2 : 4))
            ) {
              throw new Error(`${context}: empty or degenerate geometry`);
            }
            if ('label' in properties && (typeof label !== 'string' || !label.trim())) {
              throw new Error(`${context}: invalid label`);
            }
            if ('directed' in properties) {
              if (directed !== true || type !== 2) {
                throw new Error(
                  `${context}: directed must be literal true on line geometry`,
                );
              }
              directional++;
            }
            if (color !== 'grey') colored++;
            features++;
          }
        }
      }
      if (features === 0)
        throw new Error(`${name}: no ski_runs features at zoom ${String(zoom)}`);
      if (stations === 0)
        throw new Error(
          `${name}: no ski_lift_stations features at zoom ${String(zoom)}`,
        );
      counts.push(`${name}: ${String(features)} runs, ${String(stations)} stations`);
    }

    if (colored === 0 || directional === 0) {
      throw new Error(
        'Expected both non-grey and directional features across the resort samples',
      );
    }
    console.log(
      `Verified ${String(size)} bytes at z${String(zoom)}: ${counts.join(', ')}; ${String(colored)} colored, ${String(directional)} directed`,
    );
  } finally {
    await file.close();
  }
}

async function main(args: string[]): Promise<void> {
  const [archivePath] = args;
  if (args.length !== 1 || !archivePath) {
    throw new Error('Usage: pnpm ski:verify <archive.pmtiles>');
  }
  await verifyArchive(archivePath);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
