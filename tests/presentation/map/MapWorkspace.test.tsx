import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Children, act, isValidElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeServicesProvider } from '@/bootstrap/RuntimeServicesProvider';

import type { MapViewState } from '@/application/ports/MapCameraRepository';
import {
  GRADE_BANDS_ASCENDING,
  GRADE_BAND_THRESHOLDS_PCT,
  type ElevationProfile,
} from '@/domain/tracks/elevationProfile';
import type { SatelliteScene } from '@/domain/satellite/SatelliteScene';
import { SAVED_MARKER_SCHEMA_VERSION } from '@/domain/markers/savedMarker';
import type { StreetViewPanorama } from '@/infrastructure/streetView/googleStreetView';
import { activateAppLocale } from '@/presentation/localization/appI18n';
import {
  placeTrackPathPoint,
  startRoutePlan,
  type TrackPathDraft,
} from '@/presentation/tracks/trackPathEditor';
import { MapShareDialog } from '@/presentation/map/MapShareDialog';
import { MapWorkspace } from '@/presentation/map/MapWorkspace';
import { mapLayerStore, resetMapLayerStore } from '@/presentation/map/mapLayerStore';
import {
  consumeWeatherForecastRequest,
  mapInteractionStore,
  requestMapFitBounds,
  requestMapNavigation,
  requestMapPointInspection,
  requestMarkerPlacement,
  resetMapInteractionStore,
  setWeatherMapForecastMarker,
  startWeatherPointSelection,
} from '@/presentation/map/mapInteractionStore';
import { MarkersWorkspaceProvider } from '@/presentation/markers/MarkersWorkspace';
import {
  SatelliteMosaicProvider,
  useSatelliteMosaic,
} from '@/presentation/satellite-browser/SatelliteMosaicProvider';
import {
  closeComparison,
  resetSatelliteCompareStore,
  satelliteCompareStore,
} from '@/presentation/satellite-browser/satelliteCompareStore';
import { appColors } from '@/presentation/theme/appColors';
import { useUiStore } from '@/presentation/shell/uiStore';
import { createTestServices } from '@test/helpers/createTestServices';
import { FakeMapFacade } from '@test/helpers/FakeMapFacade';
import { renderWithI18n } from '@test/helpers/renderWithI18n';

const mapClickCoordinate = vi.hoisted(() => ({
  longitude: 44.8,
  latitude: 41.7,
}));

interface GeolocateControlProps {
  readonly fitBoundsOptions?: {
    readonly duration?: number;
    readonly linear?: boolean;
    readonly maxZoom?: number;
  };
  readonly trackUserLocation?: boolean;
}

function describeGeolocateTransition(children: ReactNode): string {
  const control = Children.toArray(children).find(
    (child) =>
      isValidElement<GeolocateControlProps>(child) &&
      child.props.trackUserLocation === false,
  );
  if (!isValidElement<GeolocateControlProps>(control)) return 'missing';
  const options = control.props.fitBoundsOptions;
  return `${options?.linear === true ? 'linear' : 'flight'}:${String(
    options?.duration ?? 'default',
  )}:${String(options?.maxZoom ?? 'default')}`;
}

vi.mock('react-map-gl/maplibre', () => ({
  default: ({
    attributionControl,
    boxZoom,
    children,
    dragRotate,
    onClick,
    onContextMenu,
    onMoveStart,
  }: {
    readonly attributionControl?: false | { readonly compact?: boolean };
    readonly boxZoom?: boolean;
    readonly children?: ReactNode;
    readonly dragRotate?: boolean;
    readonly onClick?: (event: {
      readonly originalEvent: MouseEvent;
      readonly lngLat: { readonly lng: number; readonly lat: number };
    }) => void;
    readonly onContextMenu?: (event: {
      readonly originalEvent: MouseEvent;
      readonly lngLat: { readonly lng: number; readonly lat: number };
    }) => void;
    readonly onMoveStart?: (event: { readonly originalEvent?: Event }) => void;
  }) => (
    <div
      data-attribution-control={JSON.stringify(attributionControl)}
      data-box-zoom={String(boxZoom)}
      data-geolocate-transition={describeGeolocateTransition(children)}
      data-drag-rotate={String(dragRotate)}
      data-testid="native-map"
      onClick={(event) => {
        onClick?.({
          originalEvent: event.nativeEvent,
          lngLat: {
            lng: mapClickCoordinate.longitude,
            lat: mapClickCoordinate.latitude,
          },
        });
      }}
      onWheel={(event) => {
        onMoveStart?.({ originalEvent: event.nativeEvent });
      }}
      onContextMenu={(event) => {
        onContextMenu?.({
          originalEvent: event.nativeEvent,
          lngLat: { lng: 44.8, lat: 41.7 },
        });
      }}
    >
      {children}
    </div>
  ),
  AttributionControl: ({
    compact,
    position,
  }: {
    readonly compact?: boolean;
    readonly position?: string;
  }) => (
    <div
      data-compact={String(compact)}
      data-position={position}
      data-testid="explicit-attribution"
    />
  ),
  GeolocateControl: () => null,
  NavigationControl: () => null,
  Marker: ({
    children,
    latitude,
    longitude,
    rotation,
    rotationAlignment,
  }: {
    readonly children?: ReactNode;
    readonly latitude: number;
    readonly longitude: number;
    readonly rotation?: number;
    readonly rotationAlignment?: string;
  }) => (
    <div
      data-testid="weather-map-marker"
      data-latitude={latitude}
      data-longitude={longitude}
      data-rotation={rotation}
      data-rotation-alignment={rotationAlignment}
    >
      {children}
    </div>
  ),
  useControl: (createControl: () => unknown) => createControl(),
}));

const tracksWorkspaceMock = vi.hoisted(() => ({
  /** Provides the workspace even without a profile or path, as the Tracks tab does. */
  provided: false,
  activeProfile: null as ElevationProfile | null,
  activePath: null as TrackPathDraft | null,
  placePathPoint: vi.fn(),
  selectPathPointNear: vi.fn(),
  startRoutePlan: vi.fn(),
}));

vi.mock('@/presentation/tracks/TracksWorkspace', () => ({
  useOptionalTracksWorkspace: () =>
    !tracksWorkspaceMock.provided &&
    tracksWorkspaceMock.activeProfile === null &&
    tracksWorkspaceMock.activePath === null
      ? null
      : tracksWorkspaceMock,
}));
const sharedScene: SatelliteScene = {
  id: 'shared-scene',
  collection: 'sentinel-2-l2a',
  platform: 'sentinel-2a',
  productLevel: 'L2A',
  acquiredAt: '2026-07-20T10:12:00.000Z',
  cloudCoverPercent: 4,
  footprint: {
    type: 'Polygon',
    coordinates: [
      [
        [44, 42],
        [45, 42],
        [45, 43],
        [44, 42],
      ],
    ],
  },
  tileId: '38TMN',
  orbit: 'R036',
  productId: 'S2A_SHARED',
  thumbnailHref: null,
  visualAsset: { kind: 'unavailable' },
  attribution: 'Synthetic test data',
};

const gradeProfile: ElevationProfile = {
  points: [],
  segments: [
    {
      startSampleIndex: 0,
      endSampleIndex: 1,
      startDistanceMeters: 0,
      endDistanceMeters: 1_000,
      type: 'climb',
      distanceMeters: 1_000,
      netElevationChangeMeters: 80,
      ascentMeters: 80,
      descentMeters: 0,
      averageGradePct: 8,
      gradeSubsegments: [
        {
          startSampleIndex: 0,
          endSampleIndex: 1,
          startDistanceMeters: 0,
          endDistanceMeters: 1_000,
          distanceMeters: 1_000,
          averageGradePct: 8,
          band: 'climb',
        },
      ],
    },
  ],
  gradeSubsegments: [
    {
      startSampleIndex: 0,
      endSampleIndex: 1,
      startDistanceMeters: 0,
      endDistanceMeters: 1_000,
      distanceMeters: 1_000,
      averageGradePct: 8,
      band: 'climb',
    },
  ],
  minimumMeters: 1_000,
  maximumMeters: 1_080,
  algorithmVersion: 3,
};

function mockMatchingMediaQueries(...matchingQueries: readonly string[]): void {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: matchingQueries.includes(query),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe('MapWorkspace', () => {
  beforeEach(() => {
    activateAppLocale('en');
    resetMapInteractionStore();
    resetMapLayerStore();
    resetSatelliteCompareStore();
    mapClickCoordinate.longitude = 44.8;
    mapClickCoordinate.latitude = 41.7;
    window.history.replaceState(null, '', '/');
    tracksWorkspaceMock.provided = false;
    tracksWorkspaceMock.activeProfile = null;
    tracksWorkspaceMock.activePath = null;
    tracksWorkspaceMock.placePathPoint.mockReset();
    tracksWorkspaceMock.startRoutePlan.mockReset();
    mockMatchingMediaQueries();
    useUiStore.setState({
      activeTab: 'satellite',
      mobileWorkspaceOpen: false,
      navigationCollapsed: false,
    });
  });

  it('uses a valid explicit share view over local camera persistence', async () => {
    window.history.replaceState(null, '', '/?map=1&lat=41.7&lon=44.8&z=13.25');
    const services = createTestServices();
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace
          facade={new FakeMapFacade()}
          mapCanvas={(initialCamera) => (
            <div>
              Shared camera {initialCamera.latitude}, {initialCamera.longitude}, zoom{' '}
              {initialCamera.zoom}
            </div>
          )}
        />
      </RuntimeServicesProvider>,
    );

    expect(
      await screen.findByText('Shared camera 41.7, 44.8, zoom 13.25'),
    ).toBeVisible();
  });

  function MosaicModeButton() {
    const { toggleMosaicMode } = useSatelliteMosaic();
    return <button onClick={toggleMosaicMode}>Toggle Mosaic mode</button>;
  }

  it('starts shared 3D terrain after the base map becomes ready', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&view=3d&bearing=18.5&pitch=35.5',
    );
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={facade}
          mapCanvas={(initialCamera) => (
            <div>
              Shared 3D camera {initialCamera.bearing}/{initialCamera.pitch}
            </div>
          )}
        />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Shared 3D camera 18.5/35.5');
    expect(screen.getByRole('button', { name: 'Show 3D terrain map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(facade.terrainModeRequests).toEqual([]);
    act(() => {
      facade.setSnapshot({
        lifecycle: 'ready',
        terrainMode: 'flat',
        camera: {
          longitude: 44.8,
          latitude: 41.7,
          zoom: 13.25,
          bearing: 18.5,
          pitch: 35.5,
        },
      });
    });
    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['terrain']);
    });
    expect(screen.getByRole('button', { name: 'Show 3D terrain map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('keeps an early 2D choice from a shared 3D URL after map readiness', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&view=3d&bearing=18.5&pitch=35.5#satellite',
    );
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Shared 3D map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Shared 3D map');
    const flatButton = screen.getByRole('button', { name: 'Show flat 2D map' });
    expect(screen.getByRole('button', { name: 'Show 3D terrain map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(flatButton);

    expect(facade.terrainModeRequests).toEqual(['flat']);
    expect(flatButton).toHaveAttribute('aria-pressed', 'true');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    });
    expect(flatButton).toHaveAttribute('aria-pressed', 'true');
    expect(facade.terrainModeRequests).toEqual(['flat']);
  });

  it('forces 2D and suppresses shared 3D startup while Mosaic is active', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&view=3d&bearing=18.5&pitch=35.5#satellite',
    );
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <SatelliteMosaicProvider>
          <MosaicModeButton />
          <MapWorkspace facade={facade} mapCanvas={<div>Mosaic terrain map</div>} />
        </SatelliteMosaicProvider>
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Mosaic terrain map');
    await user.click(screen.getByRole('button', { name: 'Toggle Mosaic mode' }));

    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['flat']);
    });
    const terrainButton = screen.getByRole('button', {
      name: 'Show 3D terrain map',
    });
    expect(terrainButton).toBeDisabled();
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    });
    expect(facade.terrainModeRequests).toEqual(['flat']);

    await user.click(screen.getByRole('button', { name: 'Toggle Mosaic mode' }));
    expect(terrainButton).toBeEnabled();
    expect(facade.terrainModeRequests).toEqual(['flat']);
  });

  it('queues Mosaic flattening behind an in-flight shared terrain restore', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&view=3d&bearing=18.5&pitch=35.5#satellite',
    );
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    let resolveTerrain!: () => void;
    const terrainCompletion = new Promise<void>((resolve) => {
      resolveTerrain = resolve;
    });
    let terrainPending = true;
    facade.terrainTransition = async (mode) => {
      if (mode === 'terrain') {
        await terrainCompletion;
        terrainPending = false;
        facade.setSnapshot({ terrainMode: 'terrain' });
        return { status: 'success', mode };
      }
      if (terrainPending) {
        return {
          status: 'failed',
          reason: 'Another terrain transition is already in progress.',
        };
      }
      facade.setSnapshot({ terrainMode: 'flat' });
      return { status: 'success', mode };
    };

    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <SatelliteMosaicProvider>
          <MosaicModeButton />
          <MapWorkspace
            facade={facade}
            mapCanvas={<div>Queued Mosaic terrain map</div>}
          />
        </SatelliteMosaicProvider>
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Queued Mosaic terrain map');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    });
    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['terrain']);
    });

    await user.click(screen.getByRole('button', { name: 'Toggle Mosaic mode' }));
    expect(facade.terrainModeRequests).toEqual(['terrain']);

    resolveTerrain();
    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['terrain', 'flat']);
      expect(facade.snapshot.terrainMode).toBe('flat');
    });
    expect(screen.getByRole('button', { name: 'Show flat 2D map' })).toBeEnabled();
  });

  it('starts shared satellite and terrain restoration from the same ready state', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&view=3d&bearing=18&pitch=35&scene=sentinel-2-l2a%3Ashared-scene#tracks',
    );
    const services = createTestServices({
      satelliteCatalogGateway: {
        search: () => Promise.resolve({ scenes: [], totalMatched: 0 }),
        getScene: () => Promise.resolve(sharedScene),
      },
    });
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const selectScene = vi.spyOn(mapLayers, 'selectScene');
    const applyScene = vi
      .spyOn(mapLayers, 'applyScene')
      .mockResolvedValue({ status: 'success' });
    const facade = new FakeMapFacade();

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Shared scene map</div>} />
      </RuntimeServicesProvider>,
    );

    await waitFor(() => {
      expect(selectScene).toHaveBeenCalledWith(sharedScene);
    });
    expect(useUiStore.getState().activeTab).toBe('satellite');
    expect(mapLayerStore.getState().selectedScene).toEqual(sharedScene);
    expect(applyScene).not.toHaveBeenCalled();
    expect(facade.terrainModeRequests).toEqual([]);

    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    await waitFor(() => {
      expect(applyScene).toHaveBeenCalledWith(sharedScene, expect.any(AbortSignal));
      expect(facade.terrainModeRequests).toEqual(['terrain']);
    });
  });

  it('opens the resolvable images of a shared comparison in link order', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=12&view=2d&compare=sentinel-2-l2a%3Alater%2Csentinel-2-l2a%3Aunreachable%2Cesri-satellite%2Csentinel-2-l2a%3Aearlier#tracks',
    );
    useUiStore.setState({ activeTab: 'tracks', navigationCollapsed: true });
    const scenes: Readonly<Record<string, SatelliteScene>> = {
      later: { ...sharedScene, id: 'later', acquiredAt: '2025-08-01T08:00:00.000Z' },
      earlier: {
        ...sharedScene,
        id: 'earlier',
        acquiredAt: '2017-08-03T08:00:00.000Z',
      },
    };
    const services = createTestServices({
      satelliteCatalogGateway: {
        search: () => Promise.resolve({ scenes: [], totalMatched: 0 }),
        getScene: (_collection, id) => {
          const scene = scenes[id];
          return scene === undefined
            ? Promise.reject(new Error('catalog unavailable'))
            : Promise.resolve(scene);
        },
      },
    });

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={new FakeMapFacade()} mapCanvas={<div>Compare map</div>} />
      </RuntimeServicesProvider>,
    );

    await waitFor(() => {
      expect(satelliteCompareStore.getState().slots).toHaveLength(4);
    });
    expect(
      satelliteCompareStore
        .getState()
        .slots.map((slot) => (typeof slot === 'string' ? slot : (slot?.id ?? null))),
    ).toEqual(['later', 'esri-satellite', 'earlier', null]);
    expect(satelliteCompareStore.getState().camera).toEqual({
      center: { longitude: 44.8, latitude: 41.7 },
      zoom: 12,
    });
    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'satellite',
      navigationCollapsed: false,
    });
  });

  it('keeps the shared camera and reports a comparison with one resolvable scene', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=12&view=2d&compare=sentinel-2-l2a%3Ashared-scene%2Csentinel-2-l2a%3Amissing',
    );
    const services = createTestServices({
      satelliteCatalogGateway: {
        search: () => Promise.resolve({ scenes: [], totalMatched: 0 }),
        getScene: (_collection, id) =>
          Promise.resolve(id === sharedScene.id ? sharedScene : null),
      },
    });

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={new FakeMapFacade()} mapCanvas={<div>Compare map</div>} />
      </RuntimeServicesProvider>,
    );

    expect(
      await screen.findByText(
        'The shared image comparison could not be opened. The shared map location is still available.',
      ),
    ).toBeVisible();
    expect(satelliteCompareStore.getState().slots).toEqual([]);
  });

  it('switches to a shared satellite basemap after stored layers load on a ready map', async () => {
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&base=esri-satellite',
    );
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    let finishRestore: () => void = () => undefined;
    vi.spyOn(mapLayers, 'restorePersistedState').mockReturnValue(
      new Promise<void>((resolve) => {
        finishRestore = resolve;
      }),
    );
    const setMapLayerPreset = vi
      .spyOn(mapLayers, 'setMapLayerPreset')
      .mockReturnValue({ status: 'success' });
    const facade = new FakeMapFacade();

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Shared basemap map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Shared basemap map');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    // Stored layer preferences must not overwrite the shared basemap afterwards.
    await act(async () => {
      await Promise.resolve();
    });
    expect(setMapLayerPreset).not.toHaveBeenCalled();

    await act(async () => {
      finishRestore();
      await Promise.resolve();
    });
    expect(setMapLayerPreset).toHaveBeenCalledExactlyOnceWith('esri-satellite');
  });

  it('ignores a shared scene that resolves after Mosaic entry', async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&scene=sentinel-2-l2a%3Ashared-scene',
    );
    let resolveScene: (scene: SatelliteScene | null) => void = () => undefined;
    const getScene = vi.fn(
      () =>
        new Promise<SatelliteScene | null>((resolve) => {
          resolveScene = resolve;
        }),
    );
    const services = createTestServices({
      satelliteCatalogGateway: {
        search: () => Promise.resolve({ scenes: [], totalMatched: 0 }),
        getScene,
      },
    });
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const selectScene = vi.spyOn(mapLayers, 'selectScene');
    const applyScene = vi.spyOn(mapLayers, 'applyScene');

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <SatelliteMosaicProvider>
          <MosaicModeButton />
          <MapWorkspace
            facade={new FakeMapFacade()}
            mapCanvas={<div>Pending shared scene map</div>}
          />
        </SatelliteMosaicProvider>
      </RuntimeServicesProvider>,
    );
    await waitFor(() => {
      expect(getScene).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole('button', { name: 'Toggle Mosaic mode' }));
    await act(async () => {
      resolveScene(sharedScene);
      await Promise.resolve();
    });

    expect(selectScene).not.toHaveBeenCalled();
    expect(applyScene).not.toHaveBeenCalled();
    expect(mapLayerStore.getState().selectedScene).toBeNull();
  });

  it('discards a queued shared scene when Mosaic becomes active', async () => {
    const user = userEvent.setup();
    window.history.replaceState(
      null,
      '',
      '/?map=2&lat=41.7&lon=44.8&z=13.25&scene=sentinel-2-l2a%3Ashared-scene',
    );
    const services = createTestServices({
      satelliteCatalogGateway: {
        search: () => Promise.resolve({ scenes: [], totalMatched: 0 }),
        getScene: () => Promise.resolve(sharedScene),
      },
    });
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const applyScene = vi.spyOn(mapLayers, 'applyScene');
    const facade = new FakeMapFacade();

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <SatelliteMosaicProvider>
          <MosaicModeButton />
          <MapWorkspace
            facade={facade}
            mapCanvas={<div>Queued shared scene map</div>}
          />
        </SatelliteMosaicProvider>
      </RuntimeServicesProvider>,
    );
    await waitFor(() => {
      expect(mapLayerStore.getState().selectedScene).toEqual(sharedScene);
    });
    expect(applyScene).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Toggle Mosaic mode' }));
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(applyScene).not.toHaveBeenCalled();
    expect(mapLayerStore.getState().selectedScene).toBeNull();
  });

  it('delivers serializable search navigation commands through the facade', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Map command canvas</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Map command canvas');
    act(() => {
      requestMapNavigation({ latitude: 41.7, longitude: 44.8, zoom: 14 });
    });
    expect(facade.navigationRequests).toEqual([
      { latitude: 41.7, longitude: 44.8, zoom: 14 },
    ]);
  });

  it('delivers ready point-inspection commands through the facade', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={facade}
          mapCanvas={<div>Inspection command canvas</div>}
        />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Inspection command canvas');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
      requestMapPointInspection({ latitude: 41.7, longitude: 44.8 });
    });

    await waitFor(() => {
      expect(facade.pointInspectionRequests).toEqual([
        { latitude: 41.7, longitude: 44.8 },
      ]);
    });
    expect(mapInteractionStore.getState().pointInspectionCommand).toBeNull();
  });

  it('opens a selected result before starting the camera move to it', async () => {
    const facade = new FakeMapFacade();
    const open = vi.spyOn(facade, 'openPointInspection');
    const navigate = vi.spyOn(facade, 'navigateTo');
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={facade}
          mapCanvas={<div>Selected inspection canvas</div>}
        />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Selected inspection canvas');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
      requestMapNavigation({ latitude: 41.7, longitude: 44.8, zoom: 13 });
      requestMapPointInspection(
        { latitude: 41.7, longitude: 44.8 },
        { refreshNearbyPoiWhenSettled: true },
      );
    });

    expect(facade.navigationRequests).toEqual([
      { latitude: 41.7, longitude: 44.8, zoom: 13 },
    ]);
    await waitFor(() => {
      expect(facade.pointInspectionRequests).toEqual([
        { latitude: 41.7, longitude: 44.8 },
      ]);
    });
    expect(mapInteractionStore.getState().pointInspectionCommand).toBeNull();
    expect(facade.pointInspectionOptions).toEqual([
      { refreshNearbyPoiWhenSettled: true },
    ]);
    // The facade arms the nearby-feature lookup from this camera command.
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(
      navigate.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('on touch, reserves the sheet height before starting a search camera move', async () => {
    mockMatchingMediaQueries('(pointer: coarse)');
    const sheetHeight = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(500);
    const sheetWidth = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockReturnValue(576);
    const facade = new FakeMapFacade();
    const reveal = vi.spyOn(facade, 'revealPointInspection');
    const navigate = vi.spyOn(facade, 'navigateTo');
    const fit = vi.spyOn(facade, 'fitBounds');
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Touch search canvas</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Touch search canvas');
    act(() => {
      requestMapNavigation({ latitude: 41.7, longitude: 44.8, zoom: 13 });
      requestMapPointInspection({ latitude: 41.7, longitude: 44.8 });
    });
    // The inspection waits for a ready map, and the camera waits for the inspection.
    expect(navigate).not.toHaveBeenCalled();

    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    await screen.findByRole('dialog', { name: 'Map point' });
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledOnce();
    });
    expect(reveal).toHaveBeenNthCalledWith(1, 500, 576);
    expect(reveal.mock.invocationCallOrder[0]).toBeLessThan(
      navigate.mock.invocationCallOrder[0] ?? 0,
    );

    act(() => {
      requestMapFitBounds({ west: 42, south: 41, east: 43, north: 42 }, 13);
      requestMapPointInspection({ latitude: 41.5, longitude: 42.5 });
    });
    await waitFor(() => {
      expect(fit).toHaveBeenCalledOnce();
    });
    expect(reveal).toHaveBeenCalledTimes(2);
    expect(reveal.mock.invocationCallOrder[1]).toBeLessThan(
      fit.mock.invocationCallOrder[0] ?? 0,
    );
    sheetHeight.mockRestore();
    sheetWidth.mockRestore();
  });

  it('holds point-inspection commands until the map is ready', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={facade}
          mapCanvas={<div>Loading inspection canvas</div>}
        />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Loading inspection canvas');
    act(() => {
      requestMapPointInspection({ latitude: 41.7, longitude: 44.8 });
    });
    expect(facade.pointInspectionRequests).toEqual([]);
    expect(mapInteractionStore.getState().pointInspectionCommand).not.toBeNull();

    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    await waitFor(() => {
      expect(facade.pointInspectionRequests).toEqual([
        { latitude: 41.7, longitude: 44.8 },
      ]);
    });
    expect(mapInteractionStore.getState().pointInspectionCommand).toBeNull();
  });

  it('applies visible-area padding to point navigation and unpadded bounds', async () => {
    const facade = new FakeMapFacade();
    const getNavigationPadding = vi.fn(() => ({
      top: 56,
      right: 56,
      bottom: 56,
      left: 536,
    }));
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={facade}
          mapCanvas={<div>Visible map command canvas</div>}
          getNavigationPadding={getNavigationPadding}
        />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Visible map command canvas');

    act(() => {
      requestMapNavigation({ latitude: 41.7, longitude: 44.8, zoom: 13 });
      requestMapFitBounds({ west: 43.1, south: 41.6, east: 44.2, north: 42.4 }, 15);
      facade.setSnapshot({ lifecycle: 'ready' });
    });

    expect(facade.navigationRequests).toEqual([
      { latitude: 41.7, longitude: 44.8, zoom: 13 },
    ]);
    expect(facade.navigationPaddingRequests).toEqual([
      { top: 56, right: 56, bottom: 56, left: 536 },
    ]);
    await waitFor(() => {
      expect(facade.fitBoundsRequests).toEqual([
        {
          bounds: { west: 43.1, south: 41.6, east: 44.2, north: 42.4 },
          maxZoom: 15,
          padding: { top: 56, right: 56, bottom: 56, left: 536 },
        },
      ]);
    });
  });
  it('holds fit-to-track commands until the map is ready', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Fit command canvas</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Fit command canvas');

    act(() => {
      requestMapFitBounds({ west: 43.1, south: 41.6, east: 44.2, north: 42.4 }, 15, {
        padding: { top: 56, right: 56, bottom: 56, left: 840 },
      });
    });
    expect(facade.fitBoundsRequests).toEqual([]);
    expect(mapInteractionStore.getState().fitBoundsCommand).not.toBeNull();

    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    await waitFor(() => {
      expect(facade.fitBoundsRequests).toEqual([
        {
          bounds: { west: 43.1, south: 41.6, east: 44.2, north: 42.4 },
          maxZoom: 15,
          padding: { top: 56, right: 56, bottom: 56, left: 840 },
        },
      ]);
    });
    expect(mapInteractionStore.getState().fitBoundsCommand).toBeNull();
  });
  it('holds a fit until the restored 3D view finishes entering terrain', async () => {
    // The terrain transition jumps back to the camera it started from, so a fit that
    // ran during it would be undone.
    const facade = new FakeMapFacade();
    let finishTerrain!: () => void;
    facade.terrainTransition = (mode) =>
      new Promise((resolve) => {
        finishTerrain = () => {
          facade.setSnapshot({ terrainMode: mode });
          resolve({ status: 'success', mode });
        };
      });
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () =>
          Promise.resolve({
            camera: {
              longitude: 45.2,
              latitude: 42.4,
              zoom: 10,
              bearing: 18,
              pitch: 25,
            },
            terrainMode: 'terrain' as const,
          }),
        save: () => Promise.resolve(),
      },
    };
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Restored 3D canvas</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Restored 3D canvas');

    act(() => {
      requestMapFitBounds({ west: 43.1, south: 41.6, east: 44.2, north: 42.4 }, 15);
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    });
    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['terrain']);
    });
    expect(facade.fitBoundsRequests).toEqual([]);

    act(() => {
      finishTerrain();
    });
    await waitFor(() => {
      expect(facade.fitBoundsRequests).toEqual([
        {
          bounds: { west: 43.1, south: 41.6, east: 44.2, north: 42.4 },
          maxZoom: 15,
        },
      ]);
    });
  });
  it('fits a restored 3D view at once when the map is degraded before terrain starts', async () => {
    const facade = new FakeMapFacade();
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () =>
          Promise.resolve({
            camera: {
              longitude: 45.2,
              latitude: 42.4,
              zoom: 10,
              bearing: 18,
              pitch: 25,
            },
            terrainMode: 'terrain' as const,
          }),
        save: () => Promise.resolve(),
      },
    };
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Degraded 3D canvas</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Degraded 3D canvas');

    act(() => {
      requestMapFitBounds({ west: 43.1, south: 41.6, east: 44.2, north: 42.4 }, 15);
      facade.setSnapshot({ lifecycle: 'degraded', terrainMode: 'flat' });
    });
    await waitFor(() => {
      expect(facade.fitBoundsRequests).toHaveLength(1);
    });
    expect(facade.terrainModeRequests).toEqual([]);
  });
  it('publishes lifecycle state without mounting a duplicate local banner', () => {
    const facade = new FakeMapFacade();
    const services = createTestServices();
    const { unmount } = renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Controlled map canvas</div>} />
      </RuntimeServicesProvider>,
    );

    expect(screen.getByTestId('map-workspace')).toHaveAttribute(
      'data-map-state',
      'loading',
    );
    expect(screen.getByTestId('map-workspace')).toHaveAttribute(
      'data-terrain-compute-status',
      'worker',
    );

    act(() => {
      mapLayerStore.setState({ terrainComputeStatus: 'inline' });
    });
    expect(screen.getByTestId('map-workspace')).toHaveAttribute(
      'data-terrain-compute-status',
      'inline',
    );

    act(() => {
      facade.setSnapshot({
        lifecycle: 'fatal',
        message: 'WebGL is unavailable for this browser.',
      });
    });
    expect(screen.getByTestId('map-workspace')).toHaveAttribute(
      'data-map-state',
      'fatal',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    unmount();
    expect(facade.destroyed).toBe(true);
  });

  it('publishes the viewport on availability and settle only, then clears it on unmount', () => {
    const facade = new FakeMapFacade();
    const services = createTestServices();
    const { unmount } = renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Viewport map canvas</div>} />
      </RuntimeServicesProvider>,
    );
    const initialViewport = services.mapViewport.getViewportSnapshot();
    expect(initialViewport).toEqual(facade.viewportSnapshot);
    const viewportListener = vi.fn();
    services.mapViewport.subscribe(viewportListener);

    act(() => {
      facade.viewportSnapshot = {
        bounds: { west: 44, south: 42, east: 45, north: 43 },
        center: { longitude: 44.5, latitude: 42.5 },
        zoom: 8,
      };
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    expect(viewportListener).not.toHaveBeenCalled();
    expect(services.mapViewport.getViewportSnapshot()).toBe(initialViewport);

    act(() => {
      facade.emitViewportSettled();
    });
    expect(viewportListener).toHaveBeenCalledOnce();
    expect(services.mapViewport.getViewportSnapshot()).toEqual(facade.viewportSnapshot);

    unmount();
    expect(services.mapViewport.getViewportSnapshot()).toBeNull();
  });

  it('fails safely before mounting MapLibre when provider configuration is invalid', () => {
    const facade = new FakeMapFacade();
    const services = {
      ...createTestServices(),
      mapProviderConfiguration: {
        status: 'invalid' as const,
        message: 'Map provider configuration is invalid (1 validation issue).',
      },
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Must not mount</div>} />
      </RuntimeServicesProvider>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The basemap was not started');
    expect(screen.queryByText('Must not mount')).not.toBeInTheDocument();
    expect(screen.getByTestId('map-workspace')).toHaveAttribute(
      'data-map-state',
      'fatal',
    );
  });

  it('restores the camera before mounting the map canvas', async () => {
    const restoredCamera = {
      longitude: 45.2,
      latitude: 42.4,
      zoom: 10,
      bearing: 18,
      pitch: 25,
    };
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () =>
          Promise.resolve({ camera: restoredCamera, terrainMode: 'flat' as const }),
        save: () => Promise.resolve(),
      },
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace
          facade={new FakeMapFacade()}
          mapCanvas={(initialCamera) => (
            <div>Restored zoom {String(initialCamera.zoom)}</div>
          )}
        />
      </RuntimeServicesProvider>,
    );

    expect(screen.queryByText('Restored zoom 10')).not.toBeInTheDocument();
    await expect(screen.findByText('Restored zoom 10')).resolves.toBeVisible();
  });

  it('restores a persisted 2D view without starting terrain', async () => {
    const facade = new FakeMapFacade();
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () =>
          Promise.resolve({
            camera: { longitude: 45.2, latitude: 42.4, zoom: 10, bearing: 0, pitch: 0 },
            terrainMode: 'flat' as const,
          }),
        save: () => Promise.resolve(),
      },
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Restored flat map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Restored flat map');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    expect(facade.terrainModeRequests).toEqual([]);
    expect(screen.getByRole('button', { name: 'Show flat 2D map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('restores a persisted 3D view and enables terrain once the map is ready', async () => {
    const facade = new FakeMapFacade();
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () =>
          Promise.resolve({
            camera: {
              longitude: 45.2,
              latitude: 42.4,
              zoom: 10,
              bearing: 18,
              pitch: 25,
            },
            terrainMode: 'terrain' as const,
          }),
        save: () => Promise.resolve(),
      },
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace
          facade={facade}
          mapCanvas={(initialCamera) => (
            <div>
              Restored 3D map {String(initialCamera.bearing)}/
              {String(initialCamera.pitch)}
            </div>
          )}
        />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Restored 3D map 18/25');
    expect(screen.getByRole('button', { name: 'Show 3D terrain map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(facade.terrainModeRequests).toEqual([]);
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    });
    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['terrain']);
    });
  });

  it('mounts a persisted 3D view flat when Mosaic starts before storage resolves', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    let resolveLoad!: (view: MapViewState) => void;
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () =>
          new Promise<MapViewState>((resolve) => {
            resolveLoad = resolve;
          }),
        save: () => Promise.resolve(),
      },
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <SatelliteMosaicProvider>
          <MosaicModeButton />
          <MapWorkspace
            facade={facade}
            mapCanvas={(initialCamera) => (
              <div>
                Early Mosaic map {String(initialCamera.bearing)}/
                {String(initialCamera.pitch)}
              </div>
            )}
          />
        </SatelliteMosaicProvider>
      </RuntimeServicesProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Toggle Mosaic mode' }));
    act(() => {
      resolveLoad({
        camera: { longitude: 45.2, latitude: 42.4, zoom: 10, bearing: 18, pitch: 25 },
        terrainMode: 'terrain',
      });
    });

    await screen.findByText('Early Mosaic map 0/0');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    });
    expect(facade.terrainModeRequests).toEqual(['flat']);
  });

  it('lets a shared 2D URL override a persisted 3D view', async () => {
    window.history.replaceState(null, '', '/?map=2&lat=41.7&lon=44.8&z=13.25&view=2d');
    const facade = new FakeMapFacade();
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () =>
          Promise.resolve({
            camera: {
              longitude: 45.2,
              latitude: 42.4,
              zoom: 10,
              bearing: 18,
              pitch: 25,
            },
            terrainMode: 'terrain' as const,
          }),
        save: () => Promise.resolve(),
      },
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace
          facade={facade}
          mapCanvas={(initialCamera) => (
            <div>
              Shared flat map {String(initialCamera.zoom)}/{String(initialCamera.pitch)}
            </div>
          )}
        />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Shared flat map 13.25/0');
    act(() => {
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    });
    expect(facade.terrainModeRequests).toEqual([]);
  });

  it('disables native box zoom and right-button camera drag in both map modes', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );

    const map = await screen.findByTestId('native-map');
    expect(map).toHaveAttribute('data-box-zoom', 'false');
    expect(map).toHaveAttribute('data-drag-rotate', 'false');

    act(() => {
      facade.setSnapshot({ terrainMode: 'terrain' });
    });
    expect(map).toHaveAttribute('data-box-zoom', 'false');
    expect(map).toHaveAttribute('data-drag-rotate', 'false');
  });

  it('uses a bounded linear transition for My location', async () => {
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={new FakeMapFacade()} />
      </RuntimeServicesProvider>,
    );

    expect(await screen.findByTestId('native-map')).toHaveAttribute(
      'data-geolocate-transition',
      'linear:650:15',
    );
  });

  it('falls back to the Georgia overview when camera storage never settles', async () => {
    const services = {
      ...createTestServices(),
      mapCameraRepository: {
        load: () => new Promise<never>(() => undefined),
        save: () => Promise.resolve(),
      },
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace
          facade={new FakeMapFacade()}
          mapCanvas={(initialCamera) => (
            <div>Fallback zoom {String(initialCamera.zoom)}</div>
          )}
          cameraRestoreTimeoutMs={0}
        />
      </RuntimeServicesProvider>,
    );

    expect(screen.queryByText(/Fallback zoom/)).not.toBeInTheDocument();
    await expect(screen.findByText('Fallback zoom 5.8')).resolves.toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The saved camera could not be restored',
    );
  });

  it('keeps 2D usable and retries terrain automatically without a local banner', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    let attempts = 0;
    facade.terrainTransition = (mode) => {
      attempts += 1;
      if (attempts > 1) facade.setSnapshot({ terrainMode: mode });
      return Promise.resolve(
        attempts === 1
          ? { status: 'failed', reason: 'Fixture terrain is unavailable.' }
          : { status: 'success', mode },
      );
    };

    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={facade}
          mapCanvas={<div>Usable 2D map</div>}
          terrainRetryDelaysMs={[0]}
        />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Usable 2D map');
    await user.click(screen.getByRole('button', { name: 'Show 3D terrain map' }));
    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['terrain', 'terrain']);
    });
    expect(
      screen.queryByText('Fixture terrain is unavailable.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry 3D' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show 3D terrain map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText('Usable 2D map')).toBeVisible();
  });

  it('returns the control to 2D after a late terrain source failure', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Terrain map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Terrain map');

    act(() => {
      facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'terrain' });
    });
    expect(screen.getByRole('button', { name: 'Show 3D terrain map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    act(() => {
      facade.setSnapshot({
        lifecycle: 'degraded',
        terrainMode: 'flat',
        message: '3D terrain is unavailable. The 2D basemap remains usable.',
      });
    });

    expect(screen.getByRole('button', { name: 'Show flat 2D map' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Show 3D terrain map' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('leaves recoverable map feedback to the shared status and describes offline limits', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Available map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Available map');

    act(() => {
      facade.setSnapshot({
        lifecycle: 'degraded',
        message: 'Some basemap tiles could not load.',
        recoverableFailures: [
          {
            category: 'base-vector',
            sourceId: 'basemap-vector',
            reason: 'http-server',
            httpStatus: 503,
            count: 4,
            lastOccurredAt: '2026-07-18T00:00:00.000Z',
            recoveryState: 'scheduled',
            retryAttempt: 1,
          },
        ],
      });
    });
    expect(
      screen.queryByText('Some basemap tiles could not load.'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Retry map data' }),
    ).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'new map data is unavailable until the connection returns',
    );
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByText(/new map data is unavailable/)).not.toBeInTheDocument();
  });

  it('applies developer debug flags and resets them when developer mode ends', async () => {
    const facade = new FakeMapFacade();
    useUiStore.setState({
      developerMode: true,
      mapDebugOptions: {
        showCollisionBoxes: true,
        showTileBoundaries: true,
        showRouteSearch: true,
      },
    });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Debug map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Debug map');
    expect(facade.debugOptions).toEqual({
      showCollisionBoxes: true,
      showTileBoundaries: true,
      showRouteSearch: true,
    });

    act(() => {
      useUiStore.setState({ developerMode: false });
    });
    expect(facade.debugOptions).toEqual({
      showCollisionBoxes: false,
      showTileBoundaries: false,
      showRouteSearch: false,
    });
  });

  it('shows the legend only while the desktop grade overlay is visible', async () => {
    tracksWorkspaceMock.activeProfile = gradeProfile;
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={new FakeMapFacade()}
          mapCanvas={<div>Gradient map</div>}
        />
      </RuntimeServicesProvider>,
    );

    const legend = await screen.findByRole('region', {
      name: 'Elevation grade legend',
    });
    const legendImage = within(legend).getByRole('img', {
      name: 'Track grade color thresholds',
    });

    const visibleThresholds = GRADE_BAND_THRESHOLDS_PCT.filter((_, index) => {
      const lowerBand = GRADE_BANDS_ASCENDING[index];
      const upperBand = GRADE_BANDS_ASCENDING[index + 1];
      return (
        lowerBand !== undefined &&
        upperBand !== undefined &&
        appColors.elevationGrade[lowerBand] !== appColors.elevationGrade[upperBand]
      );
    });
    const thresholdX = (threshold: number): number => {
      const label = `${threshold < 0 ? '−' : ''}${String(Math.abs(threshold))}`;
      const x = within(legend).getByText(label).getAttribute('x');
      expect(x).not.toBeNull();
      return Number(x);
    };

    for (const threshold of visibleThresholds) {
      expect(thresholdX(threshold)).toBeGreaterThan(0);
    }
    expect(within(legend).queryByText('30')).not.toBeInTheDocument();
    const zeroGradeX = (thresholdX(-3) + thresholdX(3)) / 2;
    expect(thresholdX(-3) + thresholdX(3)).toBeCloseTo(
      thresholdX(-10) + thresholdX(10),
    );
    expect(
      (thresholdX(3) - thresholdX(-3)) / (thresholdX(10) - thresholdX(-10)),
    ).toBeCloseTo(6 / 20);

    const gradeCurve = legendImage.querySelector('path[fill="none"]');
    const curveCoordinates = Array.from(
      gradeCurve?.getAttribute('d')?.matchAll(/-?\d+(?:\.\d+)?/g) ?? [],
      (match) => Number(match[0]),
    );
    expect(curveCoordinates).toHaveLength(6);
    const coordinate = (index: number): number => {
      const value = curveCoordinates[index];
      expect(value).toBeDefined();
      return value ?? 0;
    };
    const startX = coordinate(0);
    const startY = coordinate(1);
    const controlX = coordinate(2);
    const controlY = coordinate(3);
    const endX = coordinate(4);
    const endY = coordinate(5);
    const startGradePct = -((controlY - startY) / (controlX - startX)) * 100;
    const endGradePct = -((endY - controlY) / (endX - controlX)) * 100;
    expect(startGradePct).toBeCloseTo(-25);
    expect(endGradePct).toBeCloseTo(35);
    expect(
      startX + ((0 - startGradePct) / (endGradePct - startGradePct)) * (endX - startX),
    ).toBeCloseTo(zeroGradeX);

    const gradientStops = Array.from(legendImage.querySelectorAll('stop'));
    expect(gradientStops).toHaveLength(GRADE_BANDS_ASCENDING.length * 2);
    for (const [index, band] of GRADE_BANDS_ASCENDING.entries()) {
      expect(
        gradientStops
          .slice(index * 2, index * 2 + 2)
          .map((stop) => stop.getAttribute('stop-color')),
      ).toEqual([appColors.elevationGrade[band], appColors.elevationGrade[band]]);
    }
    for (const threshold of visibleThresholds) {
      const thresholdIndex = GRADE_BAND_THRESHOLDS_PCT.indexOf(threshold);
      const expectedOffset = ((thresholdX(threshold) - 7) / (245 - 7)) * 100;
      expect(
        Number(
          gradientStops[thresholdIndex * 2 + 1]
            ?.getAttribute('offset')
            ?.replace('%', ''),
        ),
      ).toBeCloseTo(expectedOffset);
      expect(
        Number(
          gradientStops[thresholdIndex * 2 + 2]
            ?.getAttribute('offset')
            ?.replace('%', ''),
        ),
      ).toBeCloseTo(expectedOffset);
    }

    act(() => {
      mapLayerStore.setState((state) => ({
        visibility: {
          ...state.visibility,
          'track-elevation-gradient': false,
        },
      }));
    });
    expect(
      screen.queryByRole('region', { name: 'Elevation grade legend' }),
    ).not.toBeInTheDocument();
  });

  it('hides the legend on smartphone viewports', async () => {
    tracksWorkspaceMock.activeProfile = gradeProfile;
    mockMatchingMediaQueries('(width < 900px)');
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={new FakeMapFacade()} mapCanvas={<div>Mobile map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Mobile map');
    expect(
      screen.queryByRole('region', { name: 'Elevation grade legend' }),
    ).not.toBeInTheDocument();
  });

  it('translates map placement and context-menu commands into transactional marker drafts', async () => {
    const services = createTestServices();
    const facade = new FakeMapFacade();
    facade.nearestPoi = {
      name: 'Mtatsminda',
      originalName: null,
      category: 'peak',
      distanceMeters: 24,
    };
    const user = userEvent.setup();
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MarkersWorkspaceProvider>
          <MapWorkspace facade={facade} />
        </MarkersWorkspaceProvider>
      </RuntimeServicesProvider>,
    );

    const nativeMap = await screen.findByTestId('native-map');
    act(() => {
      requestMarkerPlacement({ kind: 'saved-marker' });
    });
    expect(await screen.findByText('Click the map to place the marker')).toBeVisible();
    await waitFor(() => {
      expect(facade.interactionModes).toContain('marker-placement');
    });

    fireEvent.click(nativeMap);
    expect(await screen.findByRole('heading', { name: 'Create marker' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Marker name' })).toHaveValue(
      'Mtatsminda',
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('default');
    });

    fireEvent.contextMenu(nativeMap);
    await user.click(screen.getByRole('menuitem', { name: 'Create marker' }));
    const contextName = screen.getByRole('textbox', { name: 'Marker name' });
    expect(contextName).toHaveValue('Mtatsminda');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(services.database.listSavedMarkers()).resolves.toEqual([]);
  });

  it('copies point links with the stored share preferences and reports clipboard failures', async () => {
    // The camera looks elsewhere; the link centers on the right-clicked 41.7, 44.8.
    const facade = new FakeMapFacade();
    facade.setSnapshot({
      terrainMode: 'terrain',
      camera: { longitude: 43.5, latitude: 42.25, zoom: 11, bearing: 18, pitch: 35 },
    });
    mapLayerStore.setState({
      visibility: { ...mapLayerStore.getState().visibility, 'google-satellite': true },
    });
    const services = createTestServices();
    await services.database.saveMapSharePreferences({
      includeSatelliteLayer: false,
      includeSentinelImage: true,
      include3dCamera: true,
    });
    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );
    const nativeMap = await screen.findByTestId('native-map');

    fireEvent.contextMenu(nativeMap);
    await user.click(screen.getByRole('menuitem', { name: 'Copy link' }));
    await screen.findByText('Link copied');

    expect(writeText).toHaveBeenCalledOnce();
    const copiedUrl = writeText.mock.calls[0]?.[0];
    if (copiedUrl === undefined) throw new Error('Expected a copied point URL.');
    const url = new URL(copiedUrl);
    expect(url.searchParams.get('lat')).toBe('41.70000');
    expect(url.searchParams.get('lon')).toBe('44.80000');
    expect(url.searchParams.get('z')).toBe('11.00');
    expect(url.searchParams.get('view')).toBe('3d');
    expect(url.searchParams.get('bearing')).toBe('18.00');
    expect(url.searchParams.get('pitch')).toBe('35.00');
    expect(url.searchParams.get('base')).toBeNull();

    writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
    fireEvent.contextMenu(nativeMap);
    await user.click(screen.getByRole('menuitem', { name: 'Copy link' }));

    expect(
      await screen.findByText(
        'Clipboard access failed. Try again or use the Share dialog.',
      ),
    ).toBeVisible();
  });

  it('copies the current view link with Ctrl+C and shows the copied link', async () => {
    const facade = new FakeMapFacade();
    facade.setSnapshot({
      camera: { longitude: 43.5, latitude: 42.25, zoom: 11, bearing: 0, pitch: 0 },
    });
    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );
    await screen.findByTestId('native-map');

    await user.keyboard('{Control>}c{/Control}');

    await screen.findByText('Link copied');
    const copiedUrl = writeText.mock.calls[0]?.[0];
    if (copiedUrl === undefined) throw new Error('Expected a copied map URL.');
    const url = new URL(copiedUrl);
    expect(url.searchParams.get('lat')).toBe('42.25000');
    expect(url.searchParams.get('lon')).toBe('43.50000');
    expect(screen.getByText(copiedUrl)).toBeVisible();
  });

  it('keeps one map menu: right click closes the point popup and reopens the menu', async () => {
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );
    const nativeMap = await screen.findByTestId('native-map');
    act(() => {
      facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });
    });

    fireEvent.contextMenu(nativeMap, { clientX: 100, clientY: 120 });

    expect(facade.getPointInspection().status).toBe('closed');
    const menuPaper = () =>
      screen
        .getByRole('menu', { name: 'Map point actions' })
        .closest<HTMLElement>('.MuiPopover-paper');
    expect(menuPaper()).toHaveStyle({ left: '100px', top: '120px' });

    // A second right click lands on the open menu's layer; the map below it gets the
    // click and opens the menu there, and the browser menu stays hidden.
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: () => [nativeMap],
    });
    try {
      expect(
        fireEvent.contextMenu(screen.getByRole('menu', { name: 'Map point actions' }), {
          clientX: 300,
          clientY: 220,
        }),
      ).toBe(false);
    } finally {
      Reflect.deleteProperty(document, 'elementsFromPoint');
    }
    await waitFor(() => {
      expect(menuPaper()).toHaveStyle({ left: '300px', top: '220px' });
    });
    expect(screen.getAllByRole('menu', { name: 'Map point actions' })).toHaveLength(1);
  });

  it('starts a route plan at the right-clicked point when routing is available', async () => {
    tracksWorkspaceMock.provided = true;
    const user = userEvent.setup();
    const services = createTestServices({
      trailRouter: { route: vi.fn(), dispose: vi.fn() },
    });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={new FakeMapFacade()} />
      </RuntimeServicesProvider>,
    );
    fireEvent.contextMenu(await screen.findByTestId('native-map'));

    const planRoute = screen.getByRole('menuitem', { name: 'Plan route' });
    expect(planRoute.querySelector('kbd')?.textContent).toBe('T');
    await user.click(planRoute);

    expect(tracksWorkspaceMock.startRoutePlan).toHaveBeenCalledExactlyOnceWith([
      44.8, 41.7,
    ]);
    expect(useUiStore.getState().activeTab).toBe('tracks');
  });

  it('offers no route planning without routing data', async () => {
    tracksWorkspaceMock.provided = true;
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={new FakeMapFacade()} />
      </RuntimeServicesProvider>,
    );
    fireEvent.contextMenu(await screen.findByTestId('native-map'));

    expect(screen.getByRole('menuitem', { name: 'Create marker' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Plan route' })).toBeNull();
  });

  it('hints the related shortcuts in the context menu, but not on touch-first devices', async () => {
    const facade = new FakeMapFacade();
    const { unmount } = renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );
    fireEvent.contextMenu(await screen.findByTestId('native-map'));

    const keycapText = (name: string) => {
      const keys = screen.getByRole('menuitem', { name }).querySelectorAll('kbd');
      return keys.length === 0
        ? null
        : Array.from(keys, (key) => key.textContent).join(' ');
    };
    expect(keycapText('Copy link')).toBe('Ctrl C');
    expect(keycapText('Create marker')).toBe('P');
    expect(keycapText('Search satellite scenes')).toBe('S');
    expect(keycapText('Show weather forecast')).toBe('W');
    expect(keycapText('Copy coordinates')).toBeNull();
    expect(keycapText('Google Maps')).toBe('G');
    expect(keycapText('Yandex Maps')).toBe('Y');
    unmount();

    mockMatchingMediaQueries('(pointer: coarse)');
    const user = userEvent.setup();
    facade.setSnapshot({ lifecycle: 'ready' });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Touch map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Touch map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    expect(
      screen.getByRole('menuitemradio', { name: 'Vector OSM' }).querySelector('kbd'),
    ).toBeNull();
  });

  it('keeps a control name while its shortcut tooltip is open', async () => {
    const user = userEvent.setup();
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={new FakeMapFacade()} mapCanvas={<div>Map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Map');

    await user.hover(screen.getByRole('button', { name: 'Measure distance' }));

    expect(await screen.findByRole('tooltip')).toBeVisible();
    // The tooltip describes the button; its aria-hidden keycaps stay out of both texts.
    expect(
      screen.getByRole('button', { name: 'Measure distance' }),
    ).toHaveAccessibleDescription('Measure distance and elevation');
  });

  it('opens the share dialog on the right-clicked point', async () => {
    const facade = new FakeMapFacade();
    facade.setSnapshot({
      camera: { longitude: 43.5, latitude: 42.25, zoom: 11, bearing: 0, pitch: 0 },
    });
    const services = createTestServices();
    services.mapDiagnostics.update(facade.snapshot);
    const user = userEvent.setup();
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} />
        <MapShareDialog />
      </RuntimeServicesProvider>,
    );
    const nativeMap = await screen.findByTestId('native-map');

    fireEvent.contextMenu(nativeMap);
    await user.click(screen.getByRole('menuitem', { name: 'Share…' }));

    const dialog = await screen.findByRole('dialog', { name: 'Share' });
    const link = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: 'Link',
    });
    expect(
      await within(dialog).findByText('41.70000, 44.80000, zoom 11'),
    ).toBeVisible();
    expect(new URL(link.value).searchParams.get('lat')).toBe('41.70000');
    expect(new URL(link.value).searchParams.get('lon')).toBe('44.80000');
  });

  it('offers external map and weather links for the right-clicked point', async () => {
    const facade = new FakeMapFacade();
    facade.setSnapshot({
      camera: { longitude: 43.5, latitude: 42.25, zoom: 11.4, bearing: 28, pitch: 45 },
    });
    facade.nearestPoi = {
      name: 'Mtatsminda',
      originalName: null,
      category: 'peak',
      distanceMeters: 24,
    };
    const weatherMap = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({
      weatherMap: {
        ...weatherMap,
        enabled: true,
        status: 'ready',
        validTimes: ['2026-09-25T12:00Z'],
        selectedTimeIndex: 0,
      },
    });
    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );
    const nativeMap = await screen.findByTestId('native-map');

    fireEvent.contextMenu(nativeMap);
    const googleMaps = screen.getByRole('menuitem', { name: 'Google Maps' });
    const yandexMaps = screen.getByRole('menuitem', { name: 'Yandex Maps' });
    const googleUrl = new URL(googleMaps.getAttribute('href') ?? '');
    expect(googleUrl.pathname).toBe('/maps/@');
    expect(Object.fromEntries(googleUrl.searchParams)).toEqual({
      api: '1',
      map_action: 'map',
      center: '42.25,43.5',
      zoom: '12',
    });
    const yandexUrl = new URL(yandexMaps.getAttribute('href') ?? '');
    expect(Object.fromEntries(yandexUrl.searchParams)).toEqual({
      ll: '43.5,42.25',
      z: '12',
      l: 'map',
      pt: '44.8,41.7',
    });
    for (const link of [googleMaps, yandexMaps]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    expect(
      screen.getByRole('menuitem', { name: 'Open meteoblue.com' }),
    ).toHaveAttribute('href', 'https://www.meteoblue.com/en/weather/week/41.7N44.8E');
    expect(screen.getByRole('menuitem', { name: 'Open windy.com' })).toHaveAttribute(
      'href',
      'https://www.windy.com/41.7/44.8',
    );
    await user.click(screen.getByRole('menuitem', { name: 'Copy weather map link' }));
    await screen.findByText('Weather map link copied');
    const copiedUrl = writeText.mock.calls[0]?.[0];
    if (copiedUrl === undefined) throw new Error('Expected a copied weather URL.');
    const url = new URL(copiedUrl);
    expect(url.hash).toBe('#weather');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      lat: '41.70000',
      lon: '44.80000',
      weather: '1',
      weatherLat: '41.70000',
      weatherLon: '44.80000',
      weatherTime: '2026-09-25T12:00Z',
    });

    fireEvent.contextMenu(nativeMap);
    await user.click(screen.getByRole('menuitem', { name: 'Show weather forecast' }));
    expect(mapInteractionStore.getState().weatherForecastRequest).toMatchObject({
      coordinate: { longitude: 44.8, latitude: 41.7 },
      placeLabel: 'Mtatsminda',
    });
    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'weather',
      mobileWorkspaceOpen: true,
    });
    expect(window.location.hash).toBe('#weather');
  });

  it('shows mouse inspections in the popup and touch inspections in an action sheet that reveals the point', async () => {
    const facade = new FakeMapFacade();
    document.body.append(facade.pointInspectionContent);
    const openInspection = () => {
      act(() => {
        facade.setPointInspection({
          status: 'open',
          coordinate: { longitude: 44.8, latitude: 41.7 },
          elevation: { status: 'loading' },
          nearbyPoi: { status: 'loading' },
        });
      });
    };
    const user = userEvent.setup();
    const mouseView = renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );
    await screen.findByTestId('native-map');
    openInspection();
    const popup = within(facade.pointInspectionContent);
    expect(facade.pointInspectionPopupEnabled).toBe(true);
    expect(popup.getByText('Map point')).toBeVisible();
    expect(popup.queryByRole('menu')).toBeNull();
    expect(facade.pointInspectionRevealInsets).toEqual([]);
    mouseView.unmount();
    act(() => {
      facade.closePointInspection();
    });

    mockMatchingMediaQueries('(pointer: coarse)');
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );
    await screen.findByTestId('native-map');
    await waitFor(() => {
      expect(facade.pointInspectionPopupEnabled).toBe(false);
    });
    openInspection();
    const sheet = await screen.findByRole('dialog', { name: 'Map point' });
    expect(facade.pointInspectionContent).toBeEmptyDOMElement();
    expect(facade.pointInspectionRevealInsets).toHaveLength(1);
    const loadingInspection = facade.pointInspection;
    if (loadingInspection.status !== 'open') throw new Error('Inspection closed');
    act(() => {
      facade.setPointInspection({
        ...loadingInspection,
        elevation: { status: 'available', meters: 512 },
      });
    });
    expect(facade.pointInspectionRevealInsets).toHaveLength(1);
    const actions = within(sheet).getByRole('menu', { name: 'Map point actions' });
    expect(
      within(actions).getByRole('menuitem', { name: 'Open windy.com' }),
    ).toHaveAttribute('href', 'https://www.windy.com/41.7/44.8');
    await user.click(
      within(actions).getByRole('menuitem', { name: 'Show weather forecast' }),
    );

    expect(useUiStore.getState().activeTab).toBe('weather');
    expect(facade.pointInspection).toEqual({ status: 'closed' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Map point' })).toBeNull();
    });
    facade.pointInspectionContent.remove();
  });

  it('forwards facade clicks only while route planning owns map interaction', async () => {
    const facade = new FakeMapFacade();
    tracksWorkspaceMock.activePath = startRoutePlan('plan', 'New route');
    useUiStore.setState({ activeTab: 'tracks' });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Planning map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Planning map');
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('route-planning');
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    expect(tracksWorkspaceMock.placePathPoint).toHaveBeenCalledWith([44.64, 42.66]);
  });

  it('lets the ruler take map clicks from route planning and an enabled weather map', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) throw new Error('Expected map layer services.');
    const setPlannedLineGeometry = vi.spyOn(mapLayers, 'setPlannedLineGeometry');
    const clearPlannedLineGeometry = vi.spyOn(mapLayers, 'clearPlannedLineGeometry');
    tracksWorkspaceMock.activePath = placeTrackPathPoint(
      startRoutePlan('plan', 'New route'),
      [44.5, 42.5],
    );
    useUiStore.setState({ activeTab: 'tracks' });
    const weatherMap = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({ weatherMap: { ...weatherMap, enabled: true } });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Ruler map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Ruler map');
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('weather-point-selection');
    });

    await user.click(screen.getByRole('button', { name: 'Measure distance' }));
    expect(screen.getByRole('button', { name: 'Measure distance' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('measurement');
    });
    expect(screen.queryByRole('region')).toBeNull();

    act(() => {
      facade.emitPlanningClick({ longitude: 44, latitude: 42 });
      facade.emitPlanningClick({ longitude: 44, latitude: 42.01 });
      facade.emitPlanningClick({ longitude: 44, latitude: 42.02 });
    });
    expect(tracksWorkspaceMock.placePathPoint).not.toHaveBeenCalled();
    expect(setPlannedLineGeometry).toHaveBeenLastCalledWith(
      'measurement',
      [
        {
          kind: 'direct',
          coordinates: [
            [44, 42],
            [44, 42.01],
            [44, 42.02],
          ],
        },
      ],
      [
        [44, 42],
        [44, 42.01],
        [44, 42.02],
      ],
    );
    // The cursor readout continues from the last point with the distance measured so far.
    const preview = facade.planningPreviews.at(-1);
    expect(preview?.anchor).toEqual({ longitude: 44, latitude: 42.02 });
    expect(preview?.measurement?.origin).toEqual({ longitude: 44, latitude: 42 });
    expect(preview?.measurement?.distanceMeters).toBeCloseTo(2_223.9, 0);

    await user.click(screen.getByRole('button', { name: 'Measure distance' }));
    expect(clearPlannedLineGeometry).toHaveBeenLastCalledWith('measurement');
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('weather-point-selection');
    });
    // The open route plan's last waypoint anchors the cursor preview again.
    expect(facade.planningPreviews.at(-1)).toEqual({
      anchor: { longitude: 44.5, latitude: 42.5 },
    });
  });

  it('closes the Street View panorama before exiting the mode, and yields to the ruler', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    const panorama: StreetViewPanorama = {
      embedUrl:
        'https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1sCAISFmJmdzVRRTdKQnF3SFd2UHJrTjhHMVE!2m2!1d42.6575746!2d44.6433129!3f197.6!4f-0.8!5f0.78',
      longitude: 44.6433129,
      latitude: 42.6575746,
      heading: 197.6,
    };
    const findStreetViewPanorama = vi
      .fn<
        (coordinate: {
          longitude: number;
          latitude: number;
        }) => Promise<StreetViewPanorama | null>
      >()
      .mockResolvedValueOnce(panorama)
      .mockResolvedValueOnce(panorama)
      .mockResolvedValueOnce(null);
    const services = createTestServices({ findStreetViewPanorama });
    const mapLayers = services.mapLayers;
    if (mapLayers === null) throw new Error('Expected map layer services.');
    const setCoverageVisible = vi.spyOn(mapLayers, 'setStreetViewCoverageVisible');
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Street View map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Street View map');

    const streetViewButton = screen.getByRole('button', { name: 'Street View' });
    await user.click(streetViewButton);
    expect(streetViewButton).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('street-view');
    });
    expect(setCoverageVisible).toHaveBeenLastCalledWith(true);

    act(() => {
      facade.emitStreetViewClick({ longitude: 44.643, latitude: 42.657 });
    });
    expect(findStreetViewPanorama).toHaveBeenCalledWith(
      { longitude: 44.643, latitude: 42.657 },
      expect.any(AbortSignal),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Street View' });
    expect(within(dialog).getByTitle('Google Street View panorama')).toHaveAttribute(
      'src',
      panorama.embedUrl,
    );
    // The mini map marks the panorama and the direction it opened in.
    expect(within(dialog).getByText('Initial view direction')).toBeVisible();
    const miniMapMarker = within(dialog).getByTestId('weather-map-marker');
    expect(miniMapMarker).toHaveAttribute('data-latitude', String(panorama.latitude));
    expect(miniMapMarker).toHaveAttribute('data-longitude', String(panorama.longitude));
    expect(miniMapMarker).toHaveAttribute('data-rotation', String(panorama.heading));
    expect(miniMapMarker).toHaveAttribute('data-rotation-alignment', 'map');

    // Keys pressed in Google's viewer never reach the page. Tab from the dialog enters the
    // viewer for its own keys, even when the page blurs a task later, as it can for a
    // cross-origin frame; that Tab's keyup goes to the viewer, not the page.
    const panoramaFrame = within(dialog).getByTitle('Google Street View panorama');
    const nextTask = () =>
      act(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve);
          }),
      );
    await waitFor(() => {
      expect(dialog).toHaveFocus();
    });
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(panoramaFrame).toHaveFocus();
    await nextTask();
    fireEvent.blur(window);
    await nextTask();
    expect(panoramaFrame).toHaveFocus();

    // Once the page has focus again, focus that a pointer moves into the viewer returns
    // to the dialog, so Escape keeps working after a click or drag in the panorama.
    dialog.focus();
    fireEvent.focus(window);
    panoramaFrame.focus();
    fireEvent.blur(window);
    await waitFor(() => {
      expect(dialog).toHaveFocus();
    });

    // The dialog handles the first press. The map can handle the next one during the fade.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(streetViewButton).toHaveAttribute('aria-pressed', 'true');
    expect(setCoverageVisible).toHaveBeenLastCalledWith(true);
    expect(streetViewButton).toHaveFocus();

    fireEvent.keyDown(streetViewButton, { key: 'Escape', repeat: true });
    expect(streetViewButton).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(streetViewButton, { key: 'Escape' });
    expect(streetViewButton).toHaveAttribute('aria-pressed', 'false');
    expect(setCoverageVisible).toHaveBeenLastCalledWith(false);
    expect(facade.interactionModes.at(-1)).toBe('default');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Street View' })).toBeNull();
    });
    await user.click(streetViewButton);

    act(() => {
      facade.emitStreetViewClick({ longitude: 44.643, latitude: 42.657 });
    });
    const reopened = await screen.findByRole('dialog', { name: 'Street View' });
    await user.click(within(reopened).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Street View' })).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Street View' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(facade.interactionModes.at(-1)).toBe('street-view');

    act(() => {
      facade.emitStreetViewClick({ longitude: 44.5, latitude: 42.5 });
    });
    expect(
      await screen.findByText('No Street View panorama within 250 m of this point.'),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Measure distance' }));
    expect(screen.getByRole('button', { name: 'Street View' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(setCoverageVisible).toHaveBeenLastCalledWith(false);
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('measurement');
    });
  });

  it('shows only the latest Street View lookup and ends the mode on Escape', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    let resolveFirstLookup: (panorama: StreetViewPanorama | null) => void = () =>
      undefined;
    const findStreetViewPanorama = vi
      .fn<
        (coordinate: {
          longitude: number;
          latitude: number;
        }) => Promise<StreetViewPanorama | null>
      >()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstLookup = resolve;
        }),
      )
      .mockRejectedValueOnce(new Error('Synthetic lookup failure.'));
    renderWithI18n(
      <RuntimeServicesProvider
        services={createTestServices({ findStreetViewPanorama })}
      >
        <MapWorkspace facade={facade} mapCanvas={<div>Street View map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Street View map');
    await user.click(screen.getByRole('button', { name: 'Street View' }));
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('street-view');
    });

    act(() => {
      facade.emitStreetViewClick({ longitude: 44.6, latitude: 42.6 });
      facade.emitStreetViewClick({ longitude: 44.7, latitude: 42.7 });
    });
    expect(
      await screen.findByText('Street View could not be loaded. Try again.'),
    ).toBeVisible();
    // The superseded first lookup answers late and must not open its panorama.
    await act(async () => {
      resolveFirstLookup({
        embedUrl: 'https://www.google.com/maps/embed?pb=stale',
        longitude: 44.6,
        latitude: 42.6,
        heading: 0,
      });
      await Promise.resolve();
    });
    expect(screen.queryByRole('dialog', { name: 'Street View' })).toBeNull();

    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Street View' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('default');
    });
  });

  it('uses the one-shot Weather point mode while the forecast map is disabled', async () => {
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    tracksWorkspaceMock.activePath = startRoutePlan('plan', 'New route');
    useUiStore.setState({ activeTab: 'weather' });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );

    const nativeMap = await screen.findByTestId('native-map');
    fireEvent.click(nativeMap, { button: 0 });
    expect(mapInteractionStore.getState().weatherForecastRequest).toBeNull();
    expect(facade.interactionModes.at(-1)).toBe('default');
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(false);
    facade.nearestPoi = {
      name: 'Nearby weather POI',
      originalName: null,
      category: 'tourism',
      distanceMeters: 500,
    };

    act(() => {
      startWeatherPointSelection();
    });
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('weather-point-selection');
    });

    fireEvent.click(nativeMap, { button: 0 });
    const request = mapInteractionStore.getState().weatherForecastRequest;
    expect(request).toMatchObject({
      coordinate: { longitude: 44.8, latitude: 41.7 },
      placeLabel: 'Nearby weather POI',
    });
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(false);
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(true);
    expect(facade.pointInspectionRequests).toEqual([]);
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('default');
    });
    if (request === null) throw new Error('Expected a Weather request.');
    consumeWeatherForecastRequest(request.id);
    facade.nearestPoi = {
      name: 'Distant weather POI',
      originalName: null,
      category: 'tourism',
      distanceMeters: 500.01,
    };
    act(() => {
      startWeatherPointSelection();
    });
    fireEvent.click(nativeMap, { button: 0 });
    const distantRequest = mapInteractionStore.getState().weatherForecastRequest;
    expect(distantRequest).not.toHaveProperty('placeLabel');
    if (distantRequest === null) throw new Error('Expected a Weather request.');
    consumeWeatherForecastRequest(distantRequest.id);

    act(() => {
      startWeatherPointSelection();
      requestMarkerPlacement({ kind: 'saved-marker' });
    });
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(false);
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('marker-placement');
    });
    fireEvent.click(nativeMap, { button: 0 });
    expect(mapInteractionStore.getState().weatherForecastRequest).toBeNull();
    expect(mapInteractionStore.getState().markerCreationCommand).toMatchObject({
      coordinate: { longitude: 44.8, latitude: 41.7 },
      target: { kind: 'saved-marker' },
    });
  });

  it('gives enabled weather maps primary clicks instead of route planning or inspection', async () => {
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    tracksWorkspaceMock.activePath = startRoutePlan('plan', 'New route');
    useUiStore.setState({ activeTab: 'tracks' });
    const weatherMap = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({
      weatherMap: {
        ...weatherMap,
        enabled: true,
        status: 'ready',
        validTimes: ['2026-09-25T12:00Z'],
        selectedTimeIndex: 0,
      },
    });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} />
      </RuntimeServicesProvider>,
    );

    const nativeMap = await screen.findByTestId('native-map');
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('weather-point-selection');
    });
    act(() => {
      startWeatherPointSelection();
    });
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(true);
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    expect(tracksWorkspaceMock.placePathPoint).not.toHaveBeenCalled();

    fireEvent.click(nativeMap, { button: 0 });
    expect(mapInteractionStore.getState().weatherForecastRequest).toMatchObject({
      coordinate: { longitude: 44.8, latitude: 41.7 },
    });
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(false);
    expect(facade.pointInspectionRequests).toEqual([]);
    await waitFor(() => {
      expect(useUiStore.getState().activeTab).toBe('weather');
      expect(window.location.hash).toBe('#weather');
      expect(window.location.search).toContain('weather=1');
      expect(window.location.search).toContain('weatherLat=41.70000');
      expect(window.location.search).toContain('weatherLon=44.80000');
      expect(window.location.search).toContain('weatherTime=2026-09-25T12%3A00Z');
    });
    expect(facade.interactionModes.at(-1)).toBe('weather-point-selection');
  });

  it('restores enabled weather, its forecast point, and selected time from the URL', async () => {
    window.history.replaceState(
      null,
      '',
      '/?weather=1&weatherLat=41.71234&weatherLon=44.80123&weatherTime=2026-09-25T12%3A00Z#weather',
    );
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) throw new Error('Expected map layer services.');
    const setWeatherEnabled = vi
      .spyOn(mapLayers, 'setWeatherEnabled')
      .mockImplementation((_enabled, requestedTime) => {
        const weatherMap = mapLayerStore.getState().weatherMap;
        mapLayerStore.setState({
          weatherMap: {
            ...weatherMap,
            enabled: true,
            status: 'ready',
            validTimes: ['2026-09-25T12:00Z'],
            selectedTimeIndex: 0,
          },
        });
        expect(requestedTime?.toISOString()).toBe('2026-09-25T12:00:00.000Z');
        return Promise.resolve({ status: 'success' } as const);
      });
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Shared weather map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Shared weather map');
    await waitFor(() => {
      expect(setWeatherEnabled).toHaveBeenCalledOnce();
      expect(mapInteractionStore.getState().weatherForecastRequest).toMatchObject({
        coordinate: { longitude: 44.80123, latitude: 41.71234 },
      });
    });
    expect(window.location.search).toContain('weatherTime=2026-09-25T12%3A00Z');
  });

  it('shows a monochrome current-weather marker with temperature and precipitation', async () => {
    const services = createTestServices();
    const forecast = await services.pointWeatherForecast.execute(
      {
        coordinate: { longitude: 44.8271, latitude: 41.7151 },
        model: 'ecmwf_ifs',
      },
      new AbortController().signal,
    );
    act(() => {
      setWeatherMapForecastMarker({
        coordinate: forecast.selectedCoordinate,
        isDay: forecast.current.isDay,
        period: forecast.currentThreeHours,
      });
    });
    useUiStore.setState({ activeTab: 'weather' });

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={new FakeMapFacade()} />
      </RuntimeServicesProvider>,
    );

    const marker = await screen.findByTestId('weather-map-marker');
    expect(marker).toHaveAttribute('data-latitude', '41.7151');
    expect(marker).toHaveAttribute('data-longitude', '44.8271');
    expect(
      within(marker).getByRole('img', {
        name: 'Current weather: 20 °C, 0 mm precipitation',
      }),
    ).toBeVisible();
    expect(within(marker).getByText('20 °C')).toBeVisible();
    expect(within(marker).getByText('0 mm')).toBeVisible();
    expect(marker.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('/monochrome/clear-night.svg'),
    );
    expect(marker.querySelector('img')).toHaveAttribute('width', '56');
    expect(within(marker).getByRole('img')).toHaveStyle({
      backgroundColor: 'rgba(255, 255, 255, 0.94)',
    });
  });

  it('integrates configured interval weather with a saved marker on the map', async () => {
    const services = createTestServices();
    await services.database.saveSavedMarker({
      schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
      id: 'weather-marker',
      name: 'Weather summit',
      normalizedName: 'weather summit',
      coordinate: [44.8271, 41.7151],
      elevationMeters: 1_750,
      iconKey: 'place',
      colorKey: 'blue',
      createdAt: '2026-07-18T00:00:00.000Z',
      updatedAt: '2026-07-18T00:00:00.000Z',
    });
    useUiStore.setState({ activeTab: 'markers' });
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    facade.viewportSnapshot = {
      bounds: { west: 44.6, south: 41.6, east: 45, north: 41.8 },
      center: { longitude: 44.8, latitude: 41.7 },
      zoom: 8,
    };

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MarkersWorkspaceProvider>
          <MapWorkspace facade={facade} />
        </MarkersWorkspaceProvider>
      </RuntimeServicesProvider>,
    );

    const saturday = await screen.findByRole('button', {
      name: 'Open Sat weather for Weather summit: 20 °C, 0 mm precipitation',
    });
    const sunday = screen.getByRole('button', {
      name: 'Open Sun weather for Weather summit: 20 °C, 0 mm precipitation',
    });
    const marker = saturday.closest('[data-testid="weather-map-marker"]');
    expect(marker).toHaveAttribute('data-latitude', '41.7151');
    expect(marker).toHaveAttribute('data-longitude', '44.8271');
    expect(within(marker as HTMLElement).getByText('Weather summit')).toBeVisible();
    expect(within(saturday).queryByText('Sat')).toBeNull();
    expect(within(sunday).queryByText('Sun')).toBeNull();
    expect(saturday.compareDocumentPosition(sunday)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await user.click(saturday);
    const preview = await screen.findByRole('dialog', {
      name: '24-hour forecast · Day · Sat, Jul 18',
    });
    await user.click(within(preview).getByRole('button', { name: 'Open in Weather' }));
    expect(
      screen.queryByRole('button', {
        name: 'Open Sat weather for Weather summit: 20 °C, 0 mm precipitation',
      }),
    ).toBeNull();

    services.database.close();
    await services.database.delete();
  });

  it('mounts marker weather cards only within half a viewport of the settled view', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const markers = [
      { id: 'tbilisi', name: 'Tbilisi summit', coordinate: [44.8271, 41.7151] },
      { id: 'margin', name: 'Margin summit', coordinate: [45.15, 41.7] },
      { id: 'batumi', name: 'Batumi summit', coordinate: [41.64, 41.65] },
    ] as const;
    for (const marker of markers) {
      await services.database.saveSavedMarker({
        schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
        id: marker.id,
        name: marker.name,
        normalizedName: marker.name.toLowerCase(),
        coordinate: [...marker.coordinate],
        elevationMeters: 1_750,
        iconKey: 'place',
        colorKey: 'blue',
        createdAt: '2026-07-18T00:00:00.000Z',
        updatedAt: '2026-07-18T00:00:00.000Z',
      });
    }
    useUiStore.setState({ activeTab: 'markers' });
    const facade = new FakeMapFacade();
    facade.viewportSnapshot = {
      bounds: { west: 41, south: 41, east: 46, north: 43 },
      center: { longitude: 43.5, latitude: 42 },
      zoom: 8,
    };
    const cardNames = () =>
      screen
        .queryAllByTestId('weather-map-marker')
        .map((card) => card.querySelector('[title]')?.getAttribute('title'))
        .toSorted();

    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MarkersWorkspaceProvider>
          <MapWorkspace facade={facade} />
        </MarkersWorkspaceProvider>
      </RuntimeServicesProvider>,
    );
    await waitFor(() => {
      expect(cardNames()).toEqual(['Batumi summit', 'Margin summit', 'Tbilisi summit']);
    });

    const tbilisiView = {
      bounds: { west: 44.6, south: 41.6, east: 45, north: 41.8 },
      center: { longitude: 44.8, latitude: 41.7 },
      zoom: 8,
    };
    // A view over Batumi in the next world copy east, as MapLibre reports it.
    const wrappedBatumiView = {
      bounds: { west: 401.5, south: 41.55, east: 401.8, north: 41.75 },
      center: { longitude: 401.65, latitude: 41.65 },
      zoom: 8,
    };

    // Margin summit is east of the view but within half its width.
    act(() => {
      facade.emitViewportSettled(tbilisiView);
    });
    expect(cardNames()).toEqual(['Margin summit', 'Tbilisi summit']);

    act(() => {
      facade.emitViewportSettled(wrappedBatumiView);
    });
    expect(cardNames()).toEqual(['Batumi summit']);

    // The card anchoring an open forecast panel stays mounted away from the view.
    act(() => {
      facade.emitViewportSettled(tbilisiView);
    });
    await user.click(
      screen.getByRole('button', {
        name: 'Open Sat weather for Tbilisi summit: 20 °C, 0 mm precipitation',
      }),
    );
    expect(await screen.findByRole('dialog')).toBeVisible();
    act(() => {
      facade.emitViewportSettled(wrappedBatumiView);
    });
    expect(cardNames()).toEqual(['Batumi summit', 'Tbilisi summit']);

    services.database.close();
    await services.database.delete();
  });

  it('applies the Sentinel preset when an applied scene is hidden', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const setMapLayerPreset = vi
      .spyOn(mapLayers, 'setMapLayerPreset')
      .mockReturnValue({ status: 'success' });
    vi.spyOn(mapLayers, 'getAppliedScene').mockReturnValue(sharedScene);
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    act(() => {
      mapLayerStore.setState({
        appliedImagery: {
          status: 'hidden',
          sceneId: sharedScene.id,
          sceneKey: `${sharedScene.collection}:${sharedScene.id}`,
          visible: false,
        },
      });
    });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Hidden Sentinel map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Hidden Sentinel map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Sentinel-2' }));

    expect(setMapLayerPreset).toHaveBeenCalledWith('sentinel-2');
  });

  it('recognizes a hidden Mosaic and reapplies the Sentinel preset', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const setMapLayerPreset = vi
      .spyOn(mapLayers, 'setMapLayerPreset')
      .mockReturnValue({ status: 'success' });
    vi.spyOn(mapLayers, 'getAppliedScene').mockReturnValue(null);
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    act(() => {
      mapLayerStore.setState({
        visibility: {
          ...mapLayerStore.getState().visibility,
          'google-satellite': false,
          'napr-orthophoto': false,
          'satellite-imagery': false,
        },
        appliedMosaic: {
          status: 'ready',
          selectedDate: '2026-07-20',
          sceneKeys: ['sentinel-2-l2a:mosaic-scene'],
          coveragePercent: 100,
          oldestAcquisitionDate: '2026-07-20',
        },
      });
    });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Hidden Mosaic map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Hidden Mosaic map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    expect(screen.getByRole('menuitemradio', { name: 'Vector OSM' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await user.click(screen.getByRole('menuitemradio', { name: 'Sentinel-2' }));

    expect(setMapLayerPreset).toHaveBeenCalledWith('sentinel-2');
  });

  it('applies static raster quick presets without opening the Satellite workspace', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const setMapLayerPreset = vi
      .spyOn(mapLayers, 'setMapLayerPreset')
      .mockReturnValue({ status: 'success' });
    vi.spyOn(mapLayers, 'getAppliedScene').mockReturnValue(null);
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    useUiStore.setState({
      activeTab: 'layers',
      mobileWorkspaceOpen: false,
      navigationCollapsed: true,
    });
    act(() => {
      mapLayerStore.setState({
        visibility: {
          ...mapLayerStore.getState().visibility,
          'napr-orthophoto': true,
        },
        openStreetMapOpacity: 1,
      });
    });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>NAPR map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('NAPR map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    expect(
      screen.getByRole('menuitemradio', { name: 'NAPR Orthophoto' }),
    ).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('menuitemradio', { name: 'Bing Aerial' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'NAPR Orthophoto' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Soviet Topographic' }));

    expect(setMapLayerPreset).toHaveBeenNthCalledWith(1, 'bing-satellite');
    expect(setMapLayerPreset).toHaveBeenNthCalledWith(2, 'napr-orthophoto');
    expect(setMapLayerPreset).toHaveBeenNthCalledWith(3, 'soviet-topographic');
    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'layers',
      mobileWorkspaceOpen: false,
      navigationCollapsed: true,
    });
  });

  it('switches and cycles basemaps with the digit keys', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) throw new Error('Expected map layer services.');
    const setMapLayerPreset = vi
      .spyOn(mapLayers, 'setMapLayerPreset')
      .mockReturnValue({ status: 'success' });
    vi.spyOn(mapLayers, 'getAppliedScene').mockReturnValue(null);
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    useUiStore.setState({ activeTab: 'layers', mobileWorkspaceOpen: false });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Shortcut map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Shortcut map');

    // The mocked layer service keeps Vector OSM active between the keys.
    await user.keyboard('2');
    await user.keyboard('0');
    await user.keyboard('{Shift>}0{/Shift}');
    expect(setMapLayerPreset.mock.calls).toEqual([
      ['google-satellite'],
      ['google-satellite'],
      ['soviet-topographic'],
    ]);

    // Without a scene or mosaic, 7 neither applies Sentinel-2 nor opens Satellite.
    await user.keyboard('7');
    expect(setMapLayerPreset).toHaveBeenCalledTimes(3);
    expect(useUiStore.getState().activeTab).toBe('layers');
  });

  it('opens external maps from the current camera with G and Y without stealing text input', async () => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const facade = new FakeMapFacade();
    facade.setSnapshot({
      lifecycle: 'ready',
      camera: { longitude: 43.5, latitude: 42.25, zoom: 11.4, bearing: 28, pitch: 45 },
    });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace
          facade={facade}
          mapCanvas={<input aria-label="Map text fixture" />}
        />
      </RuntimeServicesProvider>,
    );
    const input = await screen.findByRole('textbox', { name: 'Map text fixture' });
    await user.keyboard('g');
    expect(open).toHaveBeenCalledOnce();
    const googleUrl = new URL(String(open.mock.calls[0]?.[0]));
    expect(googleUrl.hostname).toBe('www.google.com');
    expect(googleUrl.searchParams.get('center')).toBe('42.25,43.5');
    expect(googleUrl.searchParams.get('zoom')).toBe('12');
    expect(open.mock.calls[0]?.slice(1)).toEqual(['_blank', 'noopener,noreferrer']);

    act(() => {
      facade.setSnapshot({
        camera: { longitude: 45.25, latitude: 43.75, zoom: 14.8, bearing: 0, pitch: 0 },
      });
    });
    await user.keyboard('y');
    expect(open).toHaveBeenCalledTimes(2);
    const yandexUrl = new URL(String(open.mock.calls[1]?.[0]));
    expect(yandexUrl.hostname).toBe('yandex.com');
    expect(yandexUrl.searchParams.get('ll')).toBe('45.25,43.75');
    expect(yandexUrl.searchParams.get('z')).toBe('16');
    expect(yandexUrl.searchParams.has('pt')).toBe(false);
    expect(open.mock.calls[1]?.slice(1)).toEqual(['_blank', 'noopener,noreferrer']);

    await user.click(input);
    await user.keyboard('gy');
    expect(input).toHaveValue('gy');
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('toggles sun shadows with D and steps their time with brackets, peeking at the panel', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Sun keys map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Sun keys map');
    const startMs = mapLayerStore.getState().sunShadow.instantMs;

    // Sun shadows are the default relief shading, so D first switches to the hillshade.
    await user.keyboard('d');
    expect(mapLayerStore.getState().sunShadow).toMatchObject({
      enabled: false,
      instantMs: startMs,
    });
    await user.keyboard('d');
    expect(mapLayerStore.getState().sunShadow.enabled).toBe(true);
    await user.keyboard('d');
    expect(mapLayerStore.getState().sunShadow.enabled).toBe(false);

    // A time key turns hidden shadows on and shows the panel while it is held.
    await user.keyboard('[BracketRight>]');
    expect(mapLayerStore.getState().sunShadow).toMatchObject({
      enabled: true,
      instantMs: startMs + 60_000,
    });
    const panel = screen.getByRole('dialog', { name: 'Sun shadows' });
    expect(panel).toBeVisible();
    expect(panel).not.toContainElement(document.activeElement as HTMLElement | null);
    await user.keyboard('{Shift>}[BracketLeft]{/Shift}');
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(startMs - 9 * 60_000);

    // Shortly after the keys are released the panel hides again.
    await user.keyboard('[/BracketRight]');
    await waitFor(
      () => {
        expect(
          screen.queryByRole('dialog', { name: 'Sun shadows' }),
        ).not.toBeInTheDocument();
      },
      { timeout: 2_000 },
    );
  });
  it('names a recorded day video by the local date at the map center', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) throw new Error('Expected map layer services.');
    vi.spyOn(mapLayers, 'recordSunShadowDay').mockResolvedValue(new Uint8Array([1]));
    const downloads: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Video map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Video map');
    // 03:30 in Tbilisi (UTC+4) on June 21 is still June 20 in UTC.
    act(() => {
      mapLayerStore.setState((state) => ({
        sunShadow: {
          ...state.sunShadow,
          enabled: true,
          instantMs: Date.parse('2026-06-20T23:30:00Z'),
        },
      }));
    });

    await user.click(screen.getByRole('button', { name: 'Capture the map' }));
    await user.click(screen.getByRole('button', { name: 'Record a video of the day' }));

    await waitFor(() => {
      expect(downloads).toEqual(['sun-shadows-2026-06-21.mp4']);
    });
    click.mockRestore();
  });
  it('turns north, toggles 3D, and runs the ruler from the keyboard', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Keyboard map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Keyboard map');

    await user.keyboard('n');
    expect(facade.northResets).toBe(1);

    await user.keyboard('o');
    await waitFor(() => {
      expect(facade.terrainModeRequests).toEqual(['terrain']);
    });

    await user.keyboard('r');
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('measurement');
    });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('default');
    });
    expect(screen.getByRole('button', { name: 'Measure distance' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('moves the camera with the arrow and zoom keys while a map button has focus', async () => {
    const user = userEvent.setup();
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready', terrainMode: 'flat' });
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={facade} mapCanvas={<div>Keyboard map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Keyboard map');
    screen.getByRole('button', { name: 'Measure distance' }).focus();

    await user.keyboard('{ArrowLeft}{Shift>}{ArrowUp}{/Shift}[Equal][Minus]');

    expect(facade.cameraSteps).toEqual(['pan-left', 'pitch-up', 'zoom-in', 'zoom-out']);
  });

  it('toggles the OSM overlay independently and opens the full Layers tab', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const setOpenStreetMapOpacity = vi
      .spyOn(mapLayers, 'setOpenStreetMapOpacity')
      .mockReturnValue({ status: 'success' });
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    useUiStore.setState({
      activeTab: 'satellite',
      mobileWorkspaceOpen: false,
      navigationCollapsed: true,
    });
    act(() => {
      mapLayerStore.setState({
        visibility: {
          ...mapLayerStore.getState().visibility,
          'google-satellite': true,
          'satellite-imagery': false,
        },
        openStreetMapOpacity: 1,
      });
    });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Hybrid map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Hybrid map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'OSM overlay' }));
    expect(setOpenStreetMapOpacity).toHaveBeenCalledWith(0);
    await user.click(screen.getByRole('menuitem', { name: 'Layers tab' }));

    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'layers',
      mobileWorkspaceOpen: true,
      navigationCollapsed: false,
    });
    expect(window.location.hash).toBe('#layers');
  });

  it('toggles ski mode from the quick menu and the 9 key, but not while typing', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const setLayerVisibility = vi
      .spyOn(mapLayers, 'setLayerVisibility')
      .mockImplementation((layerId, visible) => {
        mapLayerStore.setState((state) => ({
          visibility: { ...state.visibility, [layerId]: visible },
        }));
        return { status: 'success' };
      });
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <input aria-label="Notes" />
        <MapWorkspace facade={facade} mapCanvas={<div>Ski map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Ski map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    const skiToggle = screen.getByRole('menuitemcheckbox', { name: /Ski mode/ });
    expect(skiToggle).toHaveAttribute('aria-checked', 'false');
    await user.click(skiToggle);

    expect(setLayerVisibility).toHaveBeenLastCalledWith('ski-runs', true);
    expect(skiToggle).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('9');
    expect(setLayerVisibility).toHaveBeenLastCalledWith('ski-runs', false);
    expect(skiToggle).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByRole('textbox', { name: 'Notes' }));
    await user.keyboard('9');
    expect(setLayerVisibility).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('9');
  });

  it.each([
    ['a desktop outside ski mode', false, false, 1],
    ['a desktop in ski mode', false, true, 1],
    ['a phone outside ski mode', true, false, 0],
    ['a phone in ski mode', true, true, 1],
  ] as const)(
    'renders %s with exactly the credits control it needs',
    async (_, phone, skiMode, controls) => {
      if (phone) mockMatchingMediaQueries('(width < 900px)');
      // Stored and shown alike, so a preference restore keeps the tested mode.
      const services = createTestServices();
      const preferences = await services.database.loadMapLayerPreferences();
      await services.database.saveMapLayerPreferences({
        ...preferences,
        visibility: { ...preferences.visibility, 'ski-runs': skiMode },
      });
      act(() => {
        mapLayerStore.setState((state) => ({
          visibility: { ...state.visibility, 'ski-runs': skiMode },
        }));
      });
      renderWithI18n(
        <RuntimeServicesProvider services={services}>
          <MapWorkspace facade={new FakeMapFacade()} />
        </RuntimeServicesProvider>,
      );

      const nativeMap = await screen.findByTestId('native-map');
      // MapLibre never creates its own control, which would ignore later layout changes.
      expect(nativeMap).toHaveAttribute('data-attribution-control', 'false');
      const explicit = screen.queryAllByTestId('explicit-attribution');
      expect(explicit).toHaveLength(controls);
      for (const control of explicit) {
        expect(control).toMatchObject({
          dataset: { compact: 'true', position: 'bottom-right' },
        });
      }
    },
  );

  it('adds the phone credits control when ski mode turns on, without a new map', async () => {
    mockMatchingMediaQueries('(width < 900px)');
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <MapWorkspace facade={new FakeMapFacade()} />
      </RuntimeServicesProvider>,
    );
    const nativeMap = await screen.findByTestId('native-map');
    expect(screen.queryByTestId('explicit-attribution')).not.toBeInTheDocument();

    act(() => {
      mapLayerStore.setState((state) => ({
        visibility: { ...state.visibility, 'ski-runs': true },
      }));
    });

    expect(screen.getAllByTestId('explicit-attribution')).toHaveLength(1);
    expect(screen.getByTestId('native-map')).toBe(nativeMap);
  });

  it('opens the image comparison in Satellite, in the stored layout, from the map controls', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    await services.database.saveComparisonLayout(2);
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    useUiStore.setState({
      activeTab: 'tracks',
      mobileWorkspaceOpen: false,
      navigationCollapsed: true,
    });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Tracks map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Tracks map');
    await waitFor(() => {
      expect(satelliteCompareStore.getState().preferredLayout).toBe(2);
    });
    await user.click(screen.getByRole('button', { name: 'Open image comparison' }));

    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'satellite',
      navigationCollapsed: false,
    });
    expect(window.location.hash).toBe('#satellite/compare');
    expect(satelliteCompareStore.getState().slots).toEqual([null, null]);

    // Back leaves the comparison for the Satellite search; Forward opens it again.
    act(() => {
      window.history.replaceState(null, '', '/#satellite');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(satelliteCompareStore.getState().slots).toEqual([]);
    act(() => {
      window.history.replaceState(null, '', '/#satellite/compare');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(satelliteCompareStore.getState().slots).toEqual([null, null]);
  });

  it('opens the comparison from its URL hash once the map is ready and returns to Satellite when it closes', async () => {
    window.history.replaceState(null, '', '/#satellite/compare');
    const services = createTestServices();
    await services.database.saveComparisonLayout(4);
    const facade = new FakeMapFacade();
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Satellite map</div>} />
      </RuntimeServicesProvider>,
    );
    await screen.findByText('Satellite map');
    await waitFor(() => {
      expect(satelliteCompareStore.getState().preferredLayout).toBe(4);
    });
    expect(satelliteCompareStore.getState().slots).toEqual([]);

    act(() => {
      facade.setSnapshot({ lifecycle: 'ready' });
    });
    expect(satelliteCompareStore.getState().slots).toHaveLength(4);
    expect(window.location.hash).toBe('#satellite/compare');

    act(() => {
      closeComparison();
    });
    expect(window.location.hash).toBe('#satellite');
  });

  it('opens Satellite instead of applying the Sentinel preset without an applied scene', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const setMapLayerPreset = vi.spyOn(mapLayers, 'setMapLayerPreset');
    vi.spyOn(mapLayers, 'getAppliedScene').mockReturnValue(null);
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    useUiStore.setState({
      activeTab: 'layers',
      mobileWorkspaceOpen: false,
      navigationCollapsed: true,
    });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Empty Sentinel map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Empty Sentinel map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Sentinel-2' }));

    expect(setMapLayerPreset).not.toHaveBeenCalled();
    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'satellite',
      mobileWorkspaceOpen: true,
      navigationCollapsed: false,
    });
    expect(window.location.hash).toBe('#satellite');
  });

  it('shows a preset failure message without closing the chooser', async () => {
    const user = userEvent.setup();
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    vi.spyOn(mapLayers, 'setMapLayerPreset').mockReturnValue({
      status: 'failed',
      problem: { code: 'map-not-ready' },
    });
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <MapWorkspace facade={facade} mapCanvas={<div>Preset failure map</div>} />
      </RuntimeServicesProvider>,
    );

    await screen.findByText('Preset failure map');
    await user.click(screen.getByRole('button', { name: 'Choose map layer preset' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Google Satellite' }));

    expect(
      screen.getByText('The map layer could not be changed. Try again.'),
    ).toBeVisible();
    expect(screen.getByRole('menu')).toBeVisible();
  });
});
