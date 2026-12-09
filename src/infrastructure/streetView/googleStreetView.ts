/**
 * Google Street View through the keyless endpoints of Google's own web clients.
 *
 * The coverage tiles (`googleStreetViewCoverage.ts`), the nearest-panorama search, and
 * the embed viewer form one undocumented Google protocol. It needs no API key, has no
 * SLA, and can change without notice, so its endpoints are constants owned here rather
 * than replaceable `MapProviderConfiguration` entries.
 */
import type { KyInstance } from 'ky';
import { z } from 'zod';

/** Largest distance from the clicked point at which a panorama is still opened. */
export const streetViewSearchRadiusMeters = 250;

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

/** A panorama found by {@link findGoogleStreetViewPanorama}. */
export interface StreetViewPanorama {
  /** Keyless embed URL that opens the panorama looking along `heading`. */
  readonly embedUrl: string;
  readonly longitude: number;
  readonly latitude: number;
  /** Initial view direction in degrees clockwise from north. */
  readonly heading: number;
}

/**
 * Finds the nearest panorama within {@link streetViewSearchRadiusMeters}, or null when
 * Google has no imagery in range. Sends no Google cookies; rejects on transport failure,
 * a failed search status, or a changed shape.
 */
export async function findGoogleStreetViewPanorama(
  http: KyInstance,
  coordinate: { readonly longitude: number; readonly latitude: number },
  signal: AbortSignal,
): Promise<StreetViewPanorama | null> {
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
  return {
    embedUrl: `https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1s${typedPanoramaId(frameType, panoId)}!2m2!1d${String(latitude)}!2d${String(longitude)}!3f${String(heading)}!4f${String(pitch)}!5f0.78`,
    longitude,
    latitude,
    heading,
  };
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
