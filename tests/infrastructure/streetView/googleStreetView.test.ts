import { http, HttpResponse, type JsonBodyType } from 'msw';
import { describe, expect, it } from 'vitest';

import {
  emphasizeGoogleStreetViewPhotospheres,
  findGoogleStreetViewEmbedUrl,
} from '@/infrastructure/streetView/googleStreetView';
import { createTestServices } from '@test/helpers/createTestServices';
import { mswServer } from '@test/setup/mswServer';

// `$rpc` in a string path would be read as an MSW path pattern.
const searchUrlPattern = /SingleImageSearch$/u;

function answerSearch(response: JsonBodyType): {
  contentType: string | null;
  body: unknown;
} {
  const captured: { contentType: string | null; body: unknown } = {
    contentType: null,
    body: null,
  };
  mswServer.use(
    http.post(searchUrlPattern, async ({ request }) => {
      captured.contentType = request.headers.get('content-type');
      captured.body = JSON.parse(await request.text());
      return HttpResponse.json(response);
    }),
  );
  return captured;
}

function findEmbedUrl(coordinate: { longitude: number; latitude: number }) {
  return findGoogleStreetViewEmbedUrl(
    createTestServices().httpClient,
    coordinate,
    new AbortController().signal,
  );
}

describe('findGoogleStreetViewEmbedUrl', () => {
  it('opens a photosphere at its own position, looking at the horizon', async () => {
    const request = answerSearch([
      [0],
      [
        [1],
        [10, 'CIHM0ogKEICAgID4wLblwgE'],
        null,
        null,
        null,
        [[[1], [[null, null, 42.5784732, 44.7446667], null, [93.44, 180, 2.7]]]],
      ],
    ]);

    await expect(findEmbedUrl({ longitude: 44.745, latitude: 42.578 })).resolves.toBe(
      'https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1sCAoSF0NJSE0wb2dLRUlDQWdJRDR3TGJsd2dF!2m2!1d42.5784732!2d44.7446667!3f93.4!4f90!5f0.78',
    );
    expect(request.contentType).toBe('application/json+protobuf');
    expect((request.body as unknown[])[1]).toEqual([[null, null, 42.578, 44.745], 250]);
  });

  it('opens a car panorama in its recorded heading', async () => {
    answerSearch([
      [0],
      [
        [1],
        [2, 'bfw5QE7JBqwHWvPrkN8G1Q'],
        null,
        null,
        null,
        [
          [
            [1],
            [
              [null, null, 42.6575746, 44.6433129],
              [1767.063, null, 1784.4089],
              [197.60449, 89.18905, 0.9861751],
            ],
          ],
        ],
      ],
    ]);

    await expect(findEmbedUrl({ longitude: 44.643, latitude: 42.657 })).resolves.toBe(
      'https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1sCAISFmJmdzVRRTdKQnF3SFd2UHJrTjhHMVE!2m2!1d42.6575746!2d44.6433129!3f197.6!4f-0.8!5f0.78',
    );
  });

  it('resolves to null when no panorama is within the search radius', async () => {
    answerSearch([[5, 'generic', 'Search returned no images.']]);

    await expect(findEmbedUrl({ longitude: 44.5, latitude: 42.5 })).resolves.toBeNull();
  });

  it('rejects a panorama whose id does not match the expected shape', async () => {
    answerSearch([
      [0],
      [
        [1],
        [2, 'not a pano id'],
        null,
        null,
        null,
        [[[1], [[null, null, 42.6, 44.6], null, [0, 90, 0]]]],
      ],
    ]);

    await expect(findEmbedUrl({ longitude: 44.6, latitude: 42.6 })).rejects.toThrow();
  });
});

describe('emphasizeGoogleStreetViewPhotospheres', () => {
  const width = 48;
  const marker = [18, 140, 175, 255];
  const rim = [255, 255, 255, 255];

  /** Pixels as Google draws them in a scale-2 coverage tile. */
  function coverageTile(): Uint8ClampedArray {
    const pixels = new Uint8ClampedArray(width * width * 4);
    const set = (x: number, y: number, rgba: readonly number[]) => {
      pixels.set(rgba, (y * width + x) * 4);
    };
    // A whole photosphere dot at (16, 16) and one cut by the left tile edge.
    for (const [centerX, centerY] of [
      [16, 16],
      [-7, 30],
    ] as const) {
      for (let y = 0; y < width; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const distance = Math.hypot(x - centerX, y - centerY);
          if (distance > 9) continue;
          set(x, y, distance >= 7 ? [18, 158, 175, 192] : [204, 238, 247, 103]);
        }
      }
    }
    // Antialiased pixels between ring and fill match neither color.
    for (let x = 22; x <= 23; x += 1) set(x, 16, [82, 184, 200, 148]);
    // An opaque street with its halo, a translucent zoomed-out street band, and two
    // antialiased street-edge pixels.
    for (let x = 0; x < width; x += 1) {
      set(x, 39, [161, 228, 242, 255]);
      set(x, 40, [18, 158, 175, 255]);
      set(x, 41, [161, 228, 242, 255]);
      set(x, 45, [84, 159, 185, 128]);
    }
    set(30, 8, [22, 158, 175, 49]);
    set(31, 8, [22, 158, 175, 49]);
    return pixels;
  }

  function emphasizedPixel(pixels: Uint8ClampedArray, x: number, y: number): number[] {
    const offset = (y * width + x) * 4;
    return Array.from(pixels.subarray(offset, offset + 4));
  }

  it('redraws whole and edge-cut photosphere dots as rimmed solid discs', () => {
    const pixels = coverageTile();

    emphasizeGoogleStreetViewPhotospheres(pixels, width, width);

    expect(emphasizedPixel(pixels, 16, 16)).toEqual(marker);
    expect(emphasizedPixel(pixels, 23, 16)).toEqual(marker);
    // The ring ends 9 px from the centre; the disc adds 1 px and the rim 2 px more.
    expect(emphasizedPixel(pixels, 26, 16)).toEqual(marker);
    expect(emphasizedPixel(pixels, 28, 16)).toEqual(rim);
    expect(emphasizedPixel(pixels, 29, 16)).toEqual([0, 0, 0, 0]);
    expect(emphasizedPixel(pixels, 0, 30)).toEqual(marker);
  });

  it('leaves streets, zoomed-out bands, and stray street-edge pixels as drawn', () => {
    const pixels = coverageTile();

    emphasizeGoogleStreetViewPhotospheres(pixels, width, width);

    expect(emphasizedPixel(pixels, 24, 40)).toEqual([18, 158, 175, 255]);
    expect(emphasizedPixel(pixels, 24, 39)).toEqual([161, 228, 242, 255]);
    expect(emphasizedPixel(pixels, 24, 45)).toEqual([84, 159, 185, 128]);
    expect(emphasizedPixel(pixels, 30, 8)).toEqual([22, 158, 175, 49]);
    expect(emphasizedPixel(pixels, 30, 11)).toEqual([0, 0, 0, 0]);
  });
});
