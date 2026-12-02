import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';

import { BasemapBorderLineGateway } from '@/infrastructure/map/BasemapBorderLineGateway';
import { createTestServices } from '@test/helpers/createTestServices';
import {
  boundaryTileExtent,
  encodeBoundaryTile,
  type BoundaryFixtureLine,
} from '@test/helpers/vectorTileFixtures';
import { mswServer } from '@test/setup/mswServer';

const tileJsonUrl = 'https://basemap.test/planet';
const tileUrl = 'https://basemap.test/tiles/:z/:x/:y.pbf';
/** The z10 tile holding 44.25° E, 42° N. */
const tile = { x: 637, y: 380 } as const;

const tileCenter = {
  longitude: ((tile.x + 0.5) / 1_024) * 360 - 180,
  latitude:
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 0.5)) / 1_024))) * 180) /
    Math.PI,
};
const tileEastLongitude = ((tile.x + 1) / 1_024) * 360 - 180;
const stateBorder = { admin_level: 2, maritime: 0, disputed: 0 } as const;

/**
 * Serves `lines` in the fixture tile, `eastLines` in the tile east of it, and empty tiles
 * elsewhere; counts tile requests.
 */
function serveBoundaries(
  lines: readonly BoundaryFixtureLine[],
  eastLines: readonly BoundaryFixtureLine[] = [],
): Map<string, number> {
  const requests = new Map<string, number>();
  mswServer.use(
    http.get(tileJsonUrl, () =>
      HttpResponse.json({
        tiles: [tileUrl.replace(':z/:x/:y', '{z}/{x}/{y}')],
        maxzoom: 14,
      }),
    ),
    http.get(tileUrl, ({ params }) => {
      const key = `${String(params.z)}/${String(params.x)}/${String(params.y)}`;
      requests.set(key, (requests.get(key) ?? 0) + 1);
      const bytes = encodeBoundaryTile(
        key === `10/${String(tile.x)}/${String(tile.y)}`
          ? lines
          : key === `10/${String(tile.x + 1)}/${String(tile.y)}`
            ? eastLines
            : [],
      );
      return HttpResponse.arrayBuffer(bytes.slice().buffer);
    }),
  );
  return requests;
}

function createGateway(): BasemapBorderLineGateway {
  const services = createTestServices();
  return new BasemapBorderLineGateway(
    services.httpClient,
    tileJsonUrl,
    'boundary',
    5_000,
    services.idGenerator,
  );
}

function linesInFixtureTile(gateway: BasemapBorderLineGateway) {
  return gateway.linesInBounds(
    {
      west: tileCenter.longitude,
      south: tileCenter.latitude,
      east: tileCenter.longitude,
      north: tileCenter.latitude,
    },
    0,
    10,
    new AbortController().signal,
  );
}

describe('BasemapBorderLineGateway', () => {
  it('keeps only undisputed land state borders with their side countries', async () => {
    serveBoundaries([
      {
        pixels: [
          [100, 2_000],
          [3_000, 2_000],
        ],
        properties: { ...stateBorder, adm0_l: 'GEO', adm0_r: 'ARM' },
      },
      {
        pixels: [
          [100, 1_000],
          [3_000, 1_000],
        ],
        properties: { ...stateBorder, disputed: 1 },
      },
      {
        pixels: [
          [100, 1_500],
          [3_000, 1_500],
        ],
        properties: { ...stateBorder, maritime: 1, adm0_l: 'GEO', adm0_r: 'RUS' },
      },
      {
        pixels: [
          [100, 2_500],
          [3_000, 2_500],
        ],
        properties: { ...stateBorder, admin_level: 4 },
      },
    ]);

    const lines = await linesInFixtureTile(createGateway());

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      left: 'GEO',
      right: 'ARM',
      startIsLineEnd: true,
      endIsLineEnd: true,
    });
  });

  it('marks a line cut at the tile edge as not ending there', async () => {
    serveBoundaries([
      {
        pixels: [
          [2_000, 2_000],
          [boundaryTileExtent + 200, 2_000],
        ],
        properties: { ...stateBorder, adm0_l: 'GEO' },
      },
    ]);

    const [line] = await linesInFixtureTile(createGateway());

    expect(line).toMatchObject({ startIsLineEnd: true, endIsLineEnd: false });
    expect(line?.coordinates.at(-1)?.[0]).toBeCloseTo(tileEastLongitude, 9);
  });

  it('merges pieces that continue one another', async () => {
    const properties = { ...stateBorder, adm0_l: 'GEO', adm0_r: 'TUR' };
    serveBoundaries([
      {
        pixels: [
          [1_000, 2_000],
          [2_000, 2_000],
        ],
        properties,
      },
      {
        pixels: [
          [3_000, 2_500],
          [2_000, 2_000],
        ],
        properties: { ...stateBorder, adm0_l: 'TUR', adm0_r: 'GEO' },
      },
      {
        pixels: [
          [500, 1_500],
          [1_000, 2_000],
        ],
        properties,
      },
    ]);

    const lines = await linesInFixtureTile(createGateway());

    expect(lines).toHaveLength(1);
    expect(lines[0]?.coordinates).toHaveLength(4);
    expect(lines[0]).toMatchObject({ left: 'GEO', right: 'TUR' });
  });

  it('keeps pieces apart whose real ends only nearly meet', async () => {
    const properties = { ...stateBorder, adm0_l: 'GEO', adm0_r: 'TUR' };
    serveBoundaries([
      {
        pixels: [
          [1_000, 2_000],
          [2_000, 2_000],
        ],
        properties,
      },
      {
        pixels: [
          [2_002, 2_001],
          [3_000, 2_000],
        ],
        properties,
      },
    ]);

    const lines = await linesInFixtureTile(createGateway());

    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.startIsLineEnd && line.endIsLineEnd)).toBe(true);
  });

  it('joins a border cut at a tile edge back into one line', async () => {
    const properties = { ...stateBorder, adm0_l: 'GEO', adm0_r: 'RUS' };
    // One border running east into the next tile and turning south there.
    serveBoundaries(
      [
        {
          pixels: [
            [2_000, 2_000],
            [boundaryTileExtent + 1_000, 2_000],
          ],
          properties,
        },
      ],
      [
        {
          pixels: [
            [2_000 - boundaryTileExtent, 2_000],
            [1_000, 2_000],
            [1_000, 3_500],
          ],
          properties,
        },
      ],
    );
    const eastTileCenter = ((tile.x + 1.5) / 1_024) * 360 - 180;

    const lines = await createGateway().linesInBounds(
      {
        west: tileCenter.longitude,
        south: tileCenter.latitude,
        east: eastTileCenter,
        north: tileCenter.latitude,
      },
      0,
      10,
      new AbortController().signal,
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      left: 'GEO',
      right: 'RUS',
      startIsLineEnd: true,
      endIsLineEnd: true,
    });
    expect(lines[0]?.coordinates).toHaveLength(4);
  });

  it('fetches each tile once per session', async () => {
    const requests = serveBoundaries([]);
    const gateway = createGateway();

    await linesInFixtureTile(gateway);
    await linesInFixtureTile(gateway);

    expect([...requests.values()]).toEqual([1]);
  });

  it('refuses an area that needs too many tiles', async () => {
    serveBoundaries([]);

    await expect(
      createGateway().linesInBounds(
        { west: 40, south: 40, east: 50, north: 45 },
        0,
        10,
        new AbortController().signal,
      ),
    ).rejects.toThrow('The border-zone area needs too many tiles.');
  });
});
