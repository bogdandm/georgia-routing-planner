import ky from 'ky';
import { HttpResponse, http } from 'msw';
import type { MockInstance } from 'vitest';

import type { BorderZoneCollection } from '@/domain/borders/borderZones';
import { BasemapBorderLineGateway } from '@/infrastructure/map/BasemapBorderLineGateway';
import type { MapLibreLayerController } from '@/presentation/map/MapLibreLayerController';
import {
  boundaryTileExtent,
  encodeBoundaryTile,
} from '@test/helpers/vectorTileFixtures';
import {
  act,
  screen,
  within,
  userEvent,
  describe,
  expect,
  it,
  vi,
  services,
  setServices,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  FakeMapFacade,
  MapWorkspace,
} from '@test/helpers/workspaceShellTestSupport';
import { mswServer } from '@test/setup/mswServer';

const tileJsonUrl = 'https://basemap.test/planet';
const tileUrl = 'https://basemap.test/tiles/:z/:x/:y.pbf';

/** An east-running GEO–ARM border: Georgia lies north of it. */
const border = [
  [44.0, 42.0],
  [44.5, 42.0],
] as const;

/** The border line in the pixels of tile `z/x/y`; the gateway clips it to the tile. */
function borderTile(z: number, x: number, y: number): Uint8Array {
  const tileCount = 2 ** z;
  const pixels = border.map(([longitude, latitude]): [number, number] => {
    const radians = (latitude * Math.PI) / 180;
    const tileY = ((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * tileCount;
    return [
      Math.round((((longitude + 180) / 360) * tileCount - x) * boundaryTileExtent),
      Math.round((tileY - y) * boundaryTileExtent),
    ];
  });
  return encodeBoundaryTile([
    {
      pixels,
      properties: {
        admin_level: 2,
        maritime: 0,
        disputed: 0,
        adm0_l: 'GEO',
        adm0_r: 'ARM',
      },
    },
  ]);
}

function gpxTrack(name: string, points: readonly (readonly [number, number])[]): File {
  const trackPoints = points
    .map(
      ([longitude, latitude]) =>
        `<trkpt lat="${String(latitude)}" lon="${String(longitude)}"><ele>1000</ele></trkpt>`,
    )
    .join('');
  const xml = `<?xml version="1.0"?><gpx version="1.1"><trk><name>${name}</name><trkseg>${trackPoints}</trkseg></trk></gpx>`;
  const file = new File([xml], `${name}.gpx`, { type: 'application/gpx+xml' });
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(xml) });
  return file;
}

function lastTrackZones(
  setBorderZones: MockInstance<MapLibreLayerController['setBorderZones']>,
): BorderZoneCollection | null | undefined {
  const trackCalls = setBorderZones.mock.calls.filter(([owner]) => owner === 'track');
  return trackCalls.at(-1)?.[1];
}

describe('WorkspaceShell border zones', () => {
  setupWorkspaceShellTest();

  it('warns about the zones an imported track enters, marks the entries, and reveals the alert from the map', async () => {
    mswServer.use(
      http.get(tileJsonUrl, () =>
        HttpResponse.json({
          tiles: [tileUrl.replace(':z/:x/:y', '{z}/{x}/{y}')],
          maxzoom: 14,
        }),
      ),
      http.get(tileUrl, ({ params }) =>
        HttpResponse.arrayBuffer(
          borderTile(Number(params.z), Number(params.x), Number(params.y)).slice()
            .buffer,
        ),
      ),
    );
    setServices({
      ...services,
      borderLines: new BasemapBorderLineGateway(
        ky,
        tileJsonUrl,
        'boundary',
        5_000,
        services.idGenerator,
      ),
    });
    const mapLayers = services.mapLayers;
    if (mapLayers === null) throw new Error('The map layer controller is missing.');
    const setBorderZones = vi.spyOn(mapLayers, 'setBorderZones');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    const { container } = renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Border zone map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('The track file input is missing.');

    await user.upload(
      input,
      gpxTrack('Across the border', [
        [44.25, 42.04],
        [44.25, 41.995],
      ]),
    );

    const details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(
      await within(details).findByText(
        'The track enters a border zone: Georgia and Armenia',
      ),
    ).toBeVisible();
    // The map receives the zones in a passive effect that can run after the alert renders.
    const zones = await vi.waitFor(() => {
      const latest = lastTrackZones(setBorderZones);
      expect(latest?.features.some(({ geometry }) => geometry.type === 'Polygon')).toBe(
        true,
      );
      return latest;
    });
    // The track starts inside Georgia's zone, so its one entry is the start.
    expect(
      zones?.features.flatMap(({ geometry }) =>
        geometry.type === 'Point' ? [geometry.coordinates] : [],
      ),
    ).toEqual([[44.25, 42.04]]);

    await user.click(screen.getByRole('tab', { name: 'Layers' }));
    act(() => {
      facade.emitBorderZoneEntryClick();
    });
    expect(screen.getByRole('tab', { name: 'Tracks' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(
      await within(
        await screen.findByRole('complementary', { name: 'Track details' }),
      ).findByText('The track enters a border zone: Georgia and Armenia'),
    ).toBeVisible();

    await user.upload(
      input,
      gpxTrack('Far from the border', [
        [44.25, 42.3],
        [44.26, 42.31],
      ]),
    );

    await vi.waitFor(() => {
      expect(lastTrackZones(setBorderZones)).toBeNull();
    });
    expect(
      within(
        await screen.findByRole('complementary', { name: 'Track details' }),
      ).queryByText(/border zone/),
    ).toBeNull();
  });
});
