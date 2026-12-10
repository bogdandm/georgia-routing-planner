import { crc32, deflateSync } from 'node:zlib';

import type { Page } from '@playwright/test';
import { writeArrayBuffer } from 'geotiff';
import searchResponse from '../tests/fixtures/satellite/search-response.json' with { type: 'json' };

const openFreeMapOrigin = 'https://tiles.openfreemap.org';
const shortbreadOrigin = 'https://vector.openstreetmap.org';
const terrainOrigin = 'https://tiles.mapterhorn.com';
const earthSearchOrigin = 'https://earth-search.aws.element84.com';
const satelliteRendererOrigin = 'https://titiler.xyz';
const sentinelCogFixtureOrigin = 'https://sentinel-cogs.example.test';
const nominatimOrigin = 'https://nominatim.openstreetmap.org';
const overpassOrigin = 'https://overpass-api.de';
// The map point popup requests the point forecast, its model metadata, and its season
// history.
const openMeteoForecastOrigins = [
  'https://api.open-meteo.com',
  'https://historical-forecast-api.open-meteo.com',
];
const openMeteoForecastPath =
  /^\/(?:v1\/forecast|data\/[a-z_\d]+\/static\/meta\.json)$/u;
// Terrarium RGB (128, 0, 0) decodes to 0 m. Mapterhorn serves 512 px DEM tiles; the
// imagery renderer fixture keeps the 256 px raster tile size.
const terrainDemFixture = createUniformPng(512, [128, 0, 0]);
const rasterTileFixture = createUniformPng(256, [128, 0, 0]);

/** Encodes a deterministic uniform 8-bit RGB PNG without a binary checked-in fixture. */
function createUniformPng(
  size: number,
  [red, green, blue]: readonly [number, number, number],
): Buffer {
  const rowLength = 1 + size * 3;
  const pixels = Buffer.alloc(rowLength * size);
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const offset = row * rowLength + 1 + column * 3;
      pixels[offset] = red;
      pixels[offset + 1] = green;
      pixels[offset + 2] = blue;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function createSentinelCogFixture(): Buffer {
  const width = 256;
  const height = 256;
  const visual = new Uint8Array(width * height * 3);
  for (let offset = 0; offset < visual.length; offset += 3) {
    visual[offset] = 96;
    visual[offset + 1] = 128;
    visual[offset + 2] = 160;
  }
  return Buffer.from(
    writeArrayBuffer(visual, {
      width,
      height,
      BitsPerSample: [8, 8, 8],
      SampleFormat: [1, 1, 1],
      SamplesPerPixel: 3,
      PhotometricInterpretation: 2,
      ModelPixelScale: [1_562.5, 1_953.125, 0],
      ModelTiepoint: [0, 0, 0, 300_000, 5_000_000, 0],
      GTModelTypeGeoKey: 1,
      GTRasterTypeGeoKey: 1,
      ProjectedCSTypeGeoKey: 32_638,
      GDAL_NODATA: '0',
    }),
  );
}

const sentinelCogFixture = createSentinelCogFixture();

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value >>> 0;
  do {
    const byte = remaining & 0x7f;
    remaining >>>= 7;
    bytes.push(remaining === 0 ? byte : byte | 0x80);
  } while (remaining !== 0);
  return Buffer.from(bytes);
}

function encodeField(field: number, wireType: 0 | 2, value: number | Buffer): Buffer {
  const tag = encodeVarint((field << 3) | wireType);
  if (typeof value === 'number') return Buffer.concat([tag, encodeVarint(value)]);
  return Buffer.concat([tag, encodeVarint(value.length), value]);
}

function encodePacked(values: readonly number[]): Buffer {
  return Buffer.concat(values.map((value) => encodeVarint(value)));
}

function zigZag(value: number): number {
  return ((value << 1) ^ (value >> 31)) >>> 0;
}

function createVectorLayer(
  name: string,
  features: readonly Buffer[],
  keys: readonly string[] = [],
  values: readonly Buffer[] = [],
): Buffer {
  return Buffer.concat([
    encodeField(1, 2, Buffer.from(name)),
    ...features.map((feature) => encodeField(2, 2, feature)),
    ...keys.map((key) => encodeField(3, 2, Buffer.from(key))),
    ...values.map((value) => encodeField(4, 2, value)),
    encodeField(5, 0, 4_096),
    encodeField(15, 0, 2),
  ]);
}

function createVectorTileFixture(): Buffer {
  const waterFeature = Buffer.concat([
    encodeField(1, 0, 1),
    encodeField(3, 0, 3),
    encodeField(
      4,
      2,
      encodePacked([
        9,
        zigZag(100),
        zigZag(100),
        26,
        zigZag(3_896),
        zigZag(0),
        zigZag(0),
        zigZag(3_896),
        zigZag(-3_896),
        zigZag(0),
        15,
      ]),
    ),
  ]);
  const pathFeature = Buffer.concat([
    encodeField(1, 0, 2),
    encodeField(2, 2, encodePacked([0, 0])),
    encodeField(3, 0, 2),
    encodeField(
      4,
      2,
      encodePacked([
        9,
        zigZag(500),
        zigZag(3_500),
        18,
        zigZag(1_500),
        zigZag(-1_000),
        zigZag(1_500),
        zigZag(500),
      ]),
    ),
  ]);
  const pathValue = encodeField(1, 2, Buffer.from('path'));
  return Buffer.concat([
    encodeField(3, 2, createVectorLayer('water', [waterFeature])),
    encodeField(
      3,
      2,
      createVectorLayer('transportation', [pathFeature], ['class'], [pathValue]),
    ),
  ]);
}

const vectorTileFixture = createVectorTileFixture();

const shortbreadBrownfieldValue = encodeField(1, 2, Buffer.from('brownfield'));
const shortbreadStreetValues = ['service', 'track', 'path'].map((kind) =>
  encodeField(1, 2, Buffer.from(kind)),
);

const shortbreadBrownfieldFeature = Buffer.concat([
  encodeField(1, 0, 1),
  encodeField(2, 2, encodePacked([0, 0])),
  encodeField(3, 0, 3),
  encodeField(
    4,
    2,
    encodePacked([
      9,
      zigZag(100),
      zigZag(100),
      26,
      zigZag(3_896),
      zigZag(0),
      zigZag(0),
      zigZag(3_896),
      zigZag(-3_896),
      zigZag(0),
      15,
    ]),
  ),
]);

function createShortbreadStreetFeature(
  id: number,
  kindIndex: number,
  y: number,
): Buffer {
  return Buffer.concat([
    encodeField(1, 0, id),
    encodeField(2, 2, encodePacked([0, kindIndex])),
    encodeField(3, 0, 2),
    encodeField(
      4,
      2,
      encodePacked([
        9,
        zigZag(500),
        zigZag(y),
        18,
        zigZag(1_500),
        zigZag(-500),
        zigZag(1_500),
        zigZag(500),
      ]),
    ),
  ]);
}

const shortbreadVectorTileFixture = Buffer.concat([
  encodeField(
    3,
    2,
    createVectorLayer(
      'land',
      [shortbreadBrownfieldFeature],
      ['kind'],
      [shortbreadBrownfieldValue],
    ),
  ),
  encodeField(
    3,
    2,
    createVectorLayer(
      'streets',
      [
        createShortbreadStreetFeature(2, 0, 1_000),
        createShortbreadStreetFeature(3, 1, 2_000),
        createShortbreadStreetFeature(4, 2, 3_000),
      ],
      ['kind'],
      shortbreadStreetValues,
    ),
  ),
]);
const satelliteSearchFixture = structuredClone(searchResponse);
const satelliteFeature = satelliteSearchFixture.features[0];
if (satelliteFeature !== undefined) {
  satelliteFeature.id = 'S2A_38TMN_20260709_0_L2A';
  satelliteFeature.properties.datetime = '2026-07-09T08:08:21.070000Z';
  satelliteFeature.properties['s2:product_uri'] =
    'S2A_MSIL2A_20260709T080821_N0512_R135_T38TMN_SYNTHETIC.SAFE';
}

const tileJsonFixture = {
  tilejson: '3.0.0',
  name: 'Deterministic OpenMapTiles fixture',
  scheme: 'xyz',
  minzoom: 0,
  maxzoom: 14,
  bounds: [-180, -85.0511, 180, 85.0511],
  attribution:
    '<a href="https://openfreemap.org">OpenFreeMap</a> &middot; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  tiles: [`${openFreeMapOrigin}/fixtures/{z}/{x}/{y}.pbf`],
  vector_layers: [
    'landcover',
    'landuse',
    'park',
    'water',
    'waterway',
    'boundary',
    'transportation',
    'transportation_name',
    'mountain_peak',
    'poi',
    'place',
    'water_name',
  ].map((id) => ({ id, fields: {} })),
};

const shortbreadTileJsonFixture = {
  tilejson: '3.0.0',
  name: 'Deterministic OSM Shortbread fixture',
  scheme: 'xyz',
  minzoom: 0,
  maxzoom: 14,
  bounds: [-180, -85.0511, 180, 85.0511],
  attribution:
    '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>',
  tiles: [`${shortbreadOrigin}/shortbread_v1/fixtures/{z}/{x}/{y}.mvt`],
  vector_layers: ['land', 'buildings', 'streets'].map((id) => ({
    id,
    fields: {},
  })),
};

const overtureCatalogOrigin = 'https://stac.overturemaps.org';
const overtureArchiveOrigin =
  'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com';
const overtureFixtureRelease = '2026-01-01.0';

/**
 * Smallest valid PMTiles v3 archive: an uncompressed header, an empty root directory,
 * and `{}` metadata, so the Overture source loads and every tile is empty.
 */
function createEmptyPmtilesFixture(): Buffer {
  const headerLength = 127;
  const rootDirectory = Buffer.from([0]);
  const metadata = Buffer.from('{}');
  const header = Buffer.alloc(headerLength);
  header.write('PMTiles', 0, 'ascii');
  header[7] = 3;
  const offsets = [
    headerLength,
    rootDirectory.length,
    headerLength + rootDirectory.length,
    metadata.length,
    0,
    0,
    headerLength + rootDirectory.length + metadata.length,
    0,
    0,
    0,
    0,
  ];
  offsets.forEach((value, index) => {
    header.writeBigUInt64LE(BigInt(value), 8 + index * 8);
  });
  // clustered, internal compression none, tile compression none, MVT, z0–13.
  Buffer.from([1, 1, 1, 1, 0, 13]).copy(header, 96);
  header.writeInt32LE(-1_800_000_000, 102);
  header.writeInt32LE(-850_000_000, 106);
  header.writeInt32LE(1_800_000_000, 110);
  header.writeInt32LE(850_000_000, 114);
  return Buffer.concat([header, rootDirectory, metadata]);
}

const overtureArchiveFixture = createEmptyPmtilesFixture();

/**
 * Replaces all configured provider traffic with deterministic local responses.
 * The OpenFreeMap tile contains a synthetic water polygon and hiking path; the
 * Shortbread tile contains a synthetic brownfield polygon and representative streets.
 */
export async function installMapProviderFixtures(page: Page): Promise<void> {
  // Fresh browser profiles open the onboarding tour, which covers the workspace.
  // Workflows start after skipping it, exactly as a returning user would.
  await page.addInitScript(() => {
    new MutationObserver((_records, observer) => {
      const skip = document.querySelector<HTMLButtonElement>(
        '[data-testid="onboarding-tour-skip"]',
      );
      if (skip === null) return;
      observer.disconnect();
      skip.click();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.route(`${overtureCatalogOrigin}/catalog.json`, (route) =>
    route.fulfill({ json: { latest: overtureFixtureRelease } }),
  );
  await page.route(
    `${overtureArchiveOrigin}/tiles/${overtureFixtureRelease}/base.pmtiles`,
    (route) => {
      const range = /^bytes=(\d+)-(\d+)$/u.exec(route.request().headers().range ?? '');
      if (range === null) return route.fulfill({ status: 416 });
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), overtureArchiveFixture.length - 1);
      return route.fulfill({
        status: 206,
        contentType: 'application/octet-stream',
        headers: {
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'ETag, Content-Range',
          'content-range': `bytes ${String(start)}-${String(end)}/${String(overtureArchiveFixture.length)}`,
        },
        body: overtureArchiveFixture.subarray(start, end + 1),
      });
    },
  );
  await page.route(`${overpassOrigin}/api/interpreter**`, (route) => {
    const body = new URLSearchParams(route.request().postData() ?? '');
    const query = body.get('data') ?? '';
    const nearbyCoordinates = /nwr\(around:2000,(-?\d+\.\d+),(-?\d+\.\d+)\)/u.exec(
      query,
    );
    const nearbyLatitude = Number(nearbyCoordinates?.[1]);
    const nearbyLongitude = Number(nearbyCoordinates?.[2]);
    const elements =
      Number.isFinite(nearbyLatitude) &&
      Number.isFinite(nearbyLongitude) &&
      Math.abs(nearbyLatitude - 42.711212) < 0.02 &&
      Math.abs(nearbyLongitude - 43.1638654) < 0.02
        ? [
            {
              type: 'node',
              id: 5_873_637_780,
              lat: 42.711212,
              lon: 43.1638654,
              tags: {
                name: 'ყელიდა',
                'name:en': 'Kelida',
                natural: 'saddle',
                mountain_pass: 'yes',
              },
            },
            {
              type: 'node',
              id: 5_873_637_781,
              lat: 42.720518,
              lon: 43.1690168,
              tags: { name: 'Chutkharo', natural: 'peak' },
            },
          ]
        : [];
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      json: { elements },
    });
  });
  // No workflow reads the forecast: the point popup shows its unavailable state.
  await page.route(
    (url) =>
      openMeteoForecastOrigins.includes(url.origin) &&
      openMeteoForecastPath.test(url.pathname),
    (route) =>
      route.fulfill({
        status: 503,
        headers: { 'access-control-allow-origin': '*' },
        body: '',
      }),
  );
  // Echoes the requested point so every track endpoint lies inside the settlement.
  await page.route(`${nominatimOrigin}/reverse**`, (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        place_id: 84,
        lat: url.searchParams.get('lat'),
        lon: url.searchParams.get('lon'),
        display_name: 'Stepantsminda, Kazbegi Municipality, Georgia',
        category: 'place',
        type: 'town',
        osm_type: 'node',
        boundingbox: ['42.40', '42.60', '44.40', '44.60'],
        address: { town: 'Stepantsminda', county: 'Kazbegi Municipality' },
      }),
    });
  });
  await page.route(
    new RegExp(`^${shortbreadOrigin.replaceAll('.', '\\.')}`),
    (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/shortbread_v1/tilejson.json') {
        return route.fulfill({ json: shortbreadTileJsonFixture });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/x-protobuf',
        body: shortbreadVectorTileFixture,
      });
    },
  );
  await page.route(
    new RegExp(`^${openFreeMapOrigin.replaceAll('.', '\\.')}`),
    (route) => {
      const url = new URL(route.request().url());

      if (url.pathname === '/planet') {
        return route.fulfill({ json: tileJsonFixture });
      }

      return route.fulfill({
        status: 200,
        contentType: 'application/x-protobuf',
        body: vectorTileFixture,
      });
    },
  );
  await page.route(
    new RegExp(`^${earthSearchOrigin.replaceAll('.', '\\.')}`),
    (route) => {
      const requestBody = route.request().postDataJSON() as {
        readonly datetime?: unknown;
      };
      const isCurrentMonth =
        typeof requestBody.datetime === 'string' &&
        requestBody.datetime.startsWith('2026-07-01');
      return route.fulfill({
        json: isCurrentMonth
          ? satelliteSearchFixture
          : {
              type: 'FeatureCollection',
              context: { matched: 0, returned: 0, limit: 100 },
              features: [],
              links: [],
            },
      });
    },
  );
  await page.route(
    new RegExp(`^${satelliteRendererOrigin.replaceAll('.', '\\.')}`),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: rasterTileFixture,
      }),
  );
  await page.route(
    new RegExp(`^${sentinelCogFixtureOrigin.replaceAll('.', '\\.')}`),
    (route) => {
      const range = /^bytes=(\d+)-(\d*)$/u.exec(route.request().headers().range ?? '');
      if (range === null) {
        return route.fulfill({
          status: 200,
          contentType: 'image/tiff',
          headers: {
            'accept-ranges': 'bytes',
            'access-control-allow-origin': '*',
          },
          body: sentinelCogFixture,
        });
      }
      const start = Number(range[1]);
      const requestedEnd =
        range[2] === '' ? sentinelCogFixture.length - 1 : Number(range[2]);
      const end = Math.min(requestedEnd, sentinelCogFixture.length - 1);
      return route.fulfill({
        status: 206,
        contentType: 'image/tiff',
        headers: {
          'accept-ranges': 'bytes',
          'access-control-allow-origin': '*',
          'content-range': `bytes ${String(start)}-${String(end)}/${String(sentinelCogFixture.length)}`,
        },
        body: sentinelCogFixture.subarray(start, end + 1),
      });
    },
  );
  await page.route(
    new RegExp(
      `^${terrainOrigin.replaceAll('.', '\\.')}/\\d+/\\d+/\\d+\\.webp(?:\\?|$)`,
    ),
    (route) =>
      // MapLibre and maplibre-contour decode through createImageBitmap, which sniffs
      // the bytes; a PNG body under the WebP URL exercises the same decode path.
      route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: terrainDemFixture,
      }),
  );
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.protocol.startsWith('http') &&
      url.hostname !== '127.0.0.1' &&
      !isConfiguredProviderRequest(url)
    ) {
      throw new Error(`Unexpected public network request to ${url.origin}.`);
    }
  });
}

export function isConfiguredProviderRequest(url: URL): boolean {
  if (url.origin === terrainOrigin)
    return /^\/\d+\/\d+\/\d+\.webp$/u.test(url.pathname);
  if (url.origin === nominatimOrigin) return url.pathname === '/reverse';
  if (url.origin === overpassOrigin) return url.pathname === '/api/interpreter';
  if (openMeteoForecastOrigins.includes(url.origin)) {
    return openMeteoForecastPath.test(url.pathname);
  }
  if (url.origin === overtureCatalogOrigin) return url.pathname === '/catalog.json';
  if (url.origin === overtureArchiveOrigin) {
    return url.pathname === `/tiles/${overtureFixtureRelease}/base.pmtiles`;
  }
  return (
    url.origin === openFreeMapOrigin ||
    url.origin === shortbreadOrigin ||
    url.origin === earthSearchOrigin ||
    url.origin === satelliteRendererOrigin ||
    url.origin === sentinelCogFixtureOrigin
  );
}
