import { http, HttpResponse } from 'msw';
import Pbf from 'pbf';
import { describe, expect, it } from 'vitest';

import { BasemapGlacierGateway } from '@/infrastructure/map/BasemapGlacierGateway';
import { createTestServices } from '@test/helpers/createTestServices';
import { mswServer } from '@test/setup/mswServer';

const tileJsonUrl = 'https://basemap.test/planet';
const tileUrl = 'https://basemap.test/tiles/:z/:x/:y.pbf';

/** A 16-unit vector tile: woodland under a square of ice with a hole. */
function landcoverTile() {
  const pbf = new Pbf();
  const polygon = (classIndex: number, commands: number[]) => {
    pbf.writeMessage(
      2,
      () => {
        pbf.writePackedVarint(2, [0, classIndex]);
        pbf.writeVarintField(3, 3);
        pbf.writePackedVarint(4, commands);
      },
      null,
    );
  };
  pbf.writeMessage(
    3,
    () => {
      pbf.writeVarintField(15, 2);
      pbf.writeStringField(1, 'landcover');
      pbf.writeVarintField(5, 16);
      pbf.writeStringField(3, 'class');
      for (const value of ['ice', 'wood']) {
        pbf.writeMessage(
          4,
          () => {
            pbf.writeStringField(1, value);
          },
          null,
        );
      }
      polygon(
        0,
        [
          // Clockwise from (1,1) to (11,11), then counterclockwise from (4,4) to (8,8).
          9, 2, 2, 26, 20, 0, 0, 20, 19, 0, 15, 9, 6, 13, 26, 0, 8, 8, 0, 0, 7, 15,
        ],
      );
      polygon(1, [9, 0, 0, 26, 32, 0, 0, 32, 31, 0, 15]);
    },
    null,
  );
  return HttpResponse.arrayBuffer(pbf.finish().slice().buffer);
}

/** Offsets within the tile immediately southeast of the equator/prime meridian. */
function sample(x: number, y: number) {
  const unit = 1 / (16 * 2 ** 14);
  return {
    longitude: x * unit * 360,
    latitude: (-Math.atan(Math.sinh(y * unit * 2 * Math.PI)) * 180) / Math.PI,
  };
}

function gateway() {
  const services = createTestServices();
  mswServer.use(
    http.get(tileJsonUrl, () =>
      HttpResponse.json({ tiles: ['/tiles/{z}/{x}/{y}.pbf'], maxzoom: 14 }),
    ),
  );
  return new BasemapGlacierGateway(
    services.httpClient,
    tileJsonUrl,
    'landcover',
    5_000,
    services.idGenerator,
  );
}

describe('BasemapGlacierGateway', () => {
  it('groups samples, excludes holes and wood, and retries only unavailable tiles', async () => {
    const glaciers = gateway();
    const requests: string[] = [];
    let eastAvailable = false;
    mswServer.use(
      http.get(tileUrl, ({ request, params }) => {
        requests.push(new URL(request.url).pathname);
        if (params.x === '8193' && !eastAvailable) {
          return new HttpResponse(null, { status: 503 });
        }
        return landcoverTile();
      }),
    );
    const points = [
      sample(2, 3),
      sample(18, 3),
      sample(6, 6),
      sample(14, 2),
      sample(9, 9),
    ];
    const signal = new AbortController().signal;
    expect(await glaciers.glacierMask(points, signal)).toEqual([
      true,
      false,
      false,
      false,
      true,
    ]);
    eastAvailable = true;
    expect(await glaciers.glacierMask(points, signal)).toEqual([
      true,
      true,
      false,
      false,
      true,
    ]);
    expect(requests.sort()).toEqual([
      '/tiles/14/8192/8192.pbf',
      '/tiles/14/8193/8192.pbf',
      '/tiles/14/8193/8192.pbf',
    ]);
  });

  it('leaves the snow model in control when TileJSON is unavailable', async () => {
    const glaciers = gateway();
    mswServer.use(http.get(tileJsonUrl, () => HttpResponse.error()));
    const mask = await glaciers.glacierMask(
      [sample(2, 3)],
      new AbortController().signal,
    );
    expect(mask).toEqual([false]);
  });

  it('propagates cancellation during tile loading instead of reporting bare ground', async () => {
    const glaciers = gateway();
    const controller = new AbortController();
    mswServer.use(
      http.get(tileUrl, () => {
        controller.abort();
        return landcoverTile();
      }),
    );
    await expect(
      glaciers.glacierMask([sample(2, 3)], controller.signal),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
