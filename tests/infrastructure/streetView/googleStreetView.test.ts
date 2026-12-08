import { http, HttpResponse, type JsonBodyType } from 'msw';
import { describe, expect, it } from 'vitest';

import { findGoogleStreetViewPanorama } from '@/infrastructure/streetView/googleStreetView';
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

function findPanorama(coordinate: { longitude: number; latitude: number }) {
  return findGoogleStreetViewPanorama(
    createTestServices().httpClient,
    coordinate,
    new AbortController().signal,
  );
}

describe('findGoogleStreetViewPanorama', () => {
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

    await expect(
      findPanorama({ longitude: 44.745, latitude: 42.578 }),
    ).resolves.toEqual({
      embedUrl:
        'https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1sCAoSF0NJSE0wb2dLRUlDQWdJRDR3TGJsd2dF!2m2!1d42.5784732!2d44.7446667!3f93.4!4f90!5f0.78',
      longitude: 44.7446667,
      latitude: 42.5784732,
      heading: 93.4,
    });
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

    await expect(
      findPanorama({ longitude: 44.643, latitude: 42.657 }),
    ).resolves.toEqual({
      embedUrl:
        'https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1sCAISFmJmdzVRRTdKQnF3SFd2UHJrTjhHMVE!2m2!1d42.6575746!2d44.6433129!3f197.6!4f-0.8!5f0.78',
      longitude: 44.6433129,
      latitude: 42.6575746,
      heading: 197.6,
    });
  });

  it('resolves to null when no panorama is within the search radius', async () => {
    answerSearch([[5, 'generic', 'Search returned no images.']]);

    await expect(findPanorama({ longitude: 44.5, latitude: 42.5 })).resolves.toBeNull();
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

    await expect(findPanorama({ longitude: 44.6, latitude: 42.6 })).rejects.toThrow();
  });
});
