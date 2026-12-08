/**
 * Google Street View through the keyless endpoints of Google's own web clients.
 *
 * The coverage tiles, the nearest-panorama search, and the embed viewer form one
 * undocumented Google protocol. It needs no API key, has no SLA, and can change without
 * notice, so its endpoints are constants owned here rather than replaceable
 * `MapProviderConfiguration` entries. The photosphere emphasis below depends on the
 * tiles' current colors in the same way.
 */
import type { KyInstance } from 'ky';
import { z } from 'zod';

/** Largest distance from the clicked point at which a panorama is still opened. */
export const streetViewSearchRadiusMeters = 250;

/**
 * Blue car-imagery lines and photosphere dots as 512 px scale-2 (`!5f2`) PNGs, crisp on
 * high-density screens; empty tiles from zoom 20.
 */
export const googleStreetViewCoverageTileUrl =
  'https://www.google.com/maps/vt?pb=!1m7!8m6!1m3!1i{z}!2i{x}!3i{y}!2i9!3x1!2m8!1e2!2ssvv!4m2!1scb_client!2sapiv3!4m2!1scc!2s*211m3*211e3*212b1*213e2*211m3*211e10*212b1*213e2*212b1*214b1!4m2!1ssvl!2s*211b0*212b1!3m8!2sen!3sus!5e1105!12m4!1e68!2m2!1sset!2sRoadmap!4e0!5m5!1e0!5f2!8m2!1e1!1e1!6m6!1e12!2i2!26m1!4b1!39b1!44e1!50e0!23i4111425';
export const googleStreetViewCoverageMaxZoom = 19;
export const googleStreetViewAttribution = '© Google';

const searchUrl =
  'https://maps.googleapis.com/$rpc/google.internal.maps.mapsjs.v1.MapsJsInternalService/SingleImageSearch';
const searchTimeoutMs = 10_000;
/** `SingleImageSearch` status for "Search returned no images." within the radius. */
const noImagesStatus = 5;

const responseSchema = z.tuple([z.tuple([z.number().int()], z.unknown())], z.unknown());

/** `[[null, null, latitude, longitude], unknown, [heading, tilt, roll]?]`. */
const locationSchema = z.tuple(
  [
    z.tuple([
      z.null(),
      z.null(),
      z.number().min(-90).max(90),
      z.number().min(-180).max(180),
    ]),
    z.unknown(),
    z.tuple([z.number(), z.number()], z.unknown()).nullish(),
  ],
  z.unknown(),
);

/**
 * Index 1 is `[frameType, panoId]` (2 is a Google car, 10 a user photosphere). The
 * bounds keep both protobuf varints of the typed id to one byte.
 */
const panoramaSchema = z.tuple(
  [
    z.unknown(),
    z.tuple([z.number().int().min(0).max(127), z.string().regex(/^[\w-]{1,127}$/u)]),
    z.unknown(),
    z.unknown(),
    z.unknown(),
    z.tuple([z.tuple([z.unknown(), locationSchema], z.unknown())], z.unknown()),
  ],
  z.unknown(),
);

/**
 * Finds the nearest panorama within {@link streetViewSearchRadiusMeters} and returns
 * its keyless embed URL, or null when Google has no imagery in range. Sends no Google
 * cookies; rejects on transport failure, a failed search status, or a changed shape.
 */
export async function findGoogleStreetViewEmbedUrl(
  http: KyInstance,
  coordinate: { readonly longitude: number; readonly latitude: number },
  signal: AbortSignal,
): Promise<string | null> {
  const requestBody = [
    ['apiv3', null, null, null, 'US', null, null, null, null, null, [[0]]],
    [
      [null, null, coordinate.latitude, coordinate.longitude],
      streetViewSearchRadiusMeters,
    ],
    [
      null,
      ['en', 'US'],
      null,
      null,
      null,
      null,
      null,
      null,
      [2],
      null,
      [
        [
          [2, true, 2],
          [3, true, 2],
          [10, true, 2],
        ],
      ],
    ],
    [[1, 2, 3, 4, 8, 6]],
  ];
  const response = responseSchema.parse(
    await http
      .post(searchUrl, {
        body: JSON.stringify(requestBody),
        headers: { 'content-type': 'application/json+protobuf' },
        signal,
        timeout: searchTimeoutMs,
      })
      .json<unknown>(),
  );
  const status = response[0][0];
  if (status === noImagesStatus) return null;
  if (status !== 0) throw new Error('Street View search failed.');

  const panorama = panoramaSchema.parse(response[1]);
  const [frameType, panoId] = panorama[1];
  const [[, , latitude, longitude], , orientation] = panorama[5][0][1];
  const heading = Math.round((orientation?.[0] ?? 0) * 10) / 10;
  // Tilt 90 is the horizon; the embed's pitch is measured from it.
  const pitch =
    orientation === null || orientation === undefined
      ? 0
      : Math.round((orientation[1] - 90) * 10) / 10;
  return `https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1s${typedPanoramaId(frameType, panoId)}!2m2!1d${String(latitude)}!2d${String(longitude)}!3f${String(heading)}!4f${String(pitch)}!5f0.78`;
}

/**
 * Base64url protobuf `{1: frameType, 2: panoId}`. The embed renders a bare photosphere
 * id black, while this typed id renders both car panoramas and photospheres.
 */
function typedPanoramaId(frameType: number, panoId: string): string {
  const bytes = [
    0x08,
    frameType,
    0x12,
    panoId.length,
    ...Array.from(panoId, (character) => character.charCodeAt(0)),
  ];
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

/** In a scale-2 tile, a whole photosphere dot is an 18 px ring of about 250 pixels. */
const minimumDotArea = 40;
/** A dot cut by the tile edge keeps fewer; smaller runs are antialiased street edges. */
const minimumEdgeDotArea = 16;
/**
 * The disc grows 1 px past the ring to cover the antialiased pixels between ring and
 * fill, which match neither color; the white rim adds 2 px more.
 */
const markerGrowth = 1;
const rimGrowth = 3;
const markerRgba = [18, 140, 175, 255] as const;
const rimRgba = [255, 255, 255, 255] as const;
const keptDot = 3;

/**
 * Google draws photosphere dots as translucent teal rings around a translucent pale
 * fill; street lines are opaque, or translucent bands without the ring color when
 * zoomed out.
 */
function isPhotospherePixel(pixels: Uint8ClampedArray, offset: number): boolean {
  const alpha = pixels[offset + 3] ?? 0;
  if (alpha === 0 || alpha >= 240) return false;
  const red = pixels[offset] ?? 0;
  const green = pixels[offset + 1] ?? 0;
  const blue = pixels[offset + 2] ?? 0;
  const ringDistance =
    Math.abs(red - 18) + Math.abs(green - 158) + Math.abs(blue - 175);
  const fillDistance =
    Math.abs(red - 204) + Math.abs(green - 238) + Math.abs(blue - 247);
  return ringDistance <= 40 || (fillDistance <= 24 && alpha >= 70 && alpha <= 140);
}

/**
 * Redraws the faint photosphere dots of one scale-2 coverage tile, in place, as solid
 * discs with a white rim, and leaves the street lines as Google draws them. If Google
 * changes the dot colors, no dot matches and the tile stays as it was.
 */
export function emphasizeGoogleStreetViewPhotospheres(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  const pixelCount = width * height;
  // 0: other pixel, 1: unvisited dot pixel, 2: visited, keptDot: part of a kept dot.
  const state = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    if (isPhotospherePixel(pixels, index * 4)) state[index] = 1;
  }
  // Breadth-first queue of the current 8-connected component, reused per component.
  const members = new Int32Array(pixelCount);
  for (let start = 0; start < pixelCount; start += 1) {
    if (state[start] !== 1) continue;
    state[start] = 2;
    members[0] = start;
    let count = 1;
    let touchesEdge = false;
    for (let cursor = 0; cursor < count; cursor += 1) {
      const index = members[cursor] ?? 0;
      const x = index % width;
      const y = (index - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesEdge = true;
      for (
        let neighborY = Math.max(0, y - 1);
        neighborY <= Math.min(height - 1, y + 1);
        neighborY += 1
      ) {
        for (
          let neighborX = Math.max(0, x - 1);
          neighborX <= Math.min(width - 1, x + 1);
          neighborX += 1
        ) {
          const neighbor = neighborY * width + neighborX;
          if (state[neighbor] !== 1) continue;
          state[neighbor] = 2;
          members[count] = neighbor;
          count += 1;
        }
      }
    }
    if (count >= minimumDotArea || (touchesEdge && count >= minimumEdgeDotArea)) {
      for (let member = 0; member < count; member += 1) {
        state[members[member] ?? 0] = keptDot;
      }
    }
  }
  paintAroundDots(pixels, state, width, height, rimGrowth, rimRgba);
  paintAroundDots(pixels, state, width, height, markerGrowth, markerRgba);
}

/**
 * Paints every kept dot pixel and a disc of `radius` around each dot outline pixel; a
 * disc around an interior pixel adds nothing the outline discs do not already cover.
 */
function paintAroundDots(
  pixels: Uint8ClampedArray,
  state: Uint8Array,
  width: number,
  height: number,
  radius: number,
  rgba: readonly [number, number, number, number],
): void {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (state[index] !== keptDot) continue;
      pixels.set(rgba, index * 4);
      const interior =
        x > 0 &&
        y > 0 &&
        x < width - 1 &&
        y < height - 1 &&
        state[index - 1] === keptDot &&
        state[index + 1] === keptDot &&
        state[index - width] === keptDot &&
        state[index + width] === keptDot;
      if (interior) continue;
      for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
        for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
          const discX = x + offsetX;
          const discY = y + offsetY;
          if (
            offsetX * offsetX + offsetY * offsetY > radius * radius ||
            discX < 0 ||
            discY < 0 ||
            discX >= width ||
            discY >= height
          ) {
            continue;
          }
          pixels.set(rgba, (discY * width + discX) * 4);
        }
      }
    }
  }
}
