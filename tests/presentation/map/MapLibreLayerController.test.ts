import type { ErrorEvent as MapLibreErrorEvent, Map as MapLibreMap } from 'maplibre-gl';
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentBounds } from '@openmeteo/weather-map-layer';
import lookupTimeZone from '@photostructure/tz-lookup';

import { defaultSunShadowStartTime } from '@/application/ports/MapLayerPreferencesRepository';
import {
  SAVED_MARKER_SCHEMA_VERSION,
  type SavedMarker,
} from '@/domain/markers/savedMarker';
import { solarPosition } from '@/domain/terrain/solarPosition';
import type { TrackMarker } from '@/domain/tracks/localTrack';
import type { SatelliteScene } from '@/domain/satellite/SatelliteScene';
import { maximumSatelliteMosaicSceneCount } from '@/domain/satellite/selectSatelliteMosaicScenes';
import type { TerrainComputeQueueState } from '@/infrastructure/elevation/TerrainComputeBackend';
import { terrainShadowPlaybackTileLimit } from '@/infrastructure/terrainShadow/TerrainShadowProtocol';
import {
  isSentinelDirectFallbackError,
  MapLibreLayerController,
} from '@/presentation/map/MapLibreLayerController';
import { streetViewCoverageTileUrl } from '@/presentation/map/StreetViewCoverageProtocol';
import type { BorderZoneCollection } from '@/domain/borders/borderZones';
import {
  basemapImageIds,
  borderZoneLayerIds,
  importedTrackEndpointImageIds,
  importedTrackLayerIds,
  importedTrackTimeLabelImageId,
  mapLayerIds,
  mapSourceIds,
  measurementLayerIds,
  naprOrthophotoLayerIds,
  naprOrthophotoSourceIds,
  satelliteBasemapLayerIds,
  sovietTopographicLayerIds,
  sovietTopographicSourceIds,
  savedMarkerLayerIds,
  routePlanLayerIds,
  routeSearchLayerIds,
  sentinelMapLayerIds,
  sentinelMosaicIdPrefixes,
  streetViewLayerIds,
  terrainOverlayLayerIds,
  trackPointSelectionLayerIds,
  weatherMapLayerIds,
} from '@/presentation/map/mapIds';
import * as markerCatalog from '@/presentation/markers/markerCatalog';
import { mapLayerStore, resetMapLayerStore } from '@/presentation/map/mapLayerStore';
import {
  mapVisualModePaint,
  mapVisualPalette,
} from '@/presentation/map/mapVisualPalette';
import {
  daylightFrameInstants,
  daylightWindow,
} from '@/presentation/map/sunShadowDaylight';
import {
  defaultTerrainLightingTuning,
  setTerrainLightingValue,
  terrainLightingTuningStore,
} from '@/presentation/map/terrainLightingTuning';
import { createTestServices } from '@test/helpers/createTestServices';
import { FakeTerrainShadowTileProvider } from '@test/helpers/fakeTerrainShadowTileProvider';
import type { RuntimeServices } from '@/bootstrap/createRuntimeServices';

// jsdom has no 2D canvas or rendering loop: a frame is "drawn" on the next microtask and
// records the shadow minute, map center, and trace point shown at that moment.
const videoCapture = vi.hoisted(() => ({
  capturedInstants: [] as number[],
  capturedCenters: [] as { readonly lng: number; readonly lat: number }[],
  capturedTracePoints: [] as unknown[],
  canceledRecordings: 0,
  /** Runs while the file finalizes, after every frame was encoded. */
  duringFinish: null as (() => void) | null,
}));
vi.mock('@/presentation/map/mapCapture', () => ({
  videoFrameRate: 30,
  keepDrawingInBackground: () => () => undefined,
  MapVideoRecorder: class {
    public static start(): Promise<object> {
      return Promise.resolve(new this());
    }

    public addFrame(): Promise<void> {
      videoCapture.capturedInstants.push(mapLayerStore.getState().sunShadow.instantMs);
      return Promise.resolve();
    }

    public finish(): Promise<Uint8Array> {
      videoCapture.duringFinish?.();
      return Promise.resolve(Uint8Array.of(0x6d, 0x70, 0x34));
    }

    public cancel(): Promise<void> {
      videoCapture.canceledRecordings += 1;
      return Promise.resolve();
    }
  },
  readWhenMapIdle: async (
    map: {
      getCanvas: () => HTMLCanvasElement;
      getCenter: () => { readonly lng: number; readonly lat: number };
      readonly sources: ReadonlyMap<string, unknown>;
    },
    signal: AbortSignal,
    read: (canvas: HTMLCanvasElement) => unknown,
  ) => {
    await Promise.resolve();
    if (signal.aborted) throw new DOMException('Aborted.', 'AbortError');
    videoCapture.capturedCenters.push(map.getCenter());
    videoCapture.capturedTracePoints.push(map.sources.get('imported-track-trace'));
    return read(map.getCanvas());
  },
}));

type Listener = (event: never) => void;

class FakeLayerMap {
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly sources = new Map<string, unknown>();
  readonly images = new Map<string, unknown>();
  readonly imageOptions = new Map<string, unknown>();
  missingImageResolver: ((imageId: string) => Promise<void>) | null = null;
  readonly layers = new Map<string, Record<string, unknown>>();
  readonly visibility = new Map<string, string>();
  readonly paint = new Map<string, unknown>();
  readonly paintProperties = new Map<string, unknown>();
  paintUpdateCount = 0;
  readonly setDataSourceIds: string[] = [];
  readonly moves: { readonly id: string; readonly beforeId?: string }[] = [];
  fitOptions: Record<string, unknown> | null = null;
  sourceLoaded = true;
  terrain: unknown = null;
  readonly terrainCalls: unknown[] = [];
  sky: unknown = undefined;
  skyCalls = 0;
  bearing = 17;
  loadSourceOnNextSourceDataSubscription = false;
  styleLoaded = true;
  directRasterSourceAdds = 0;
  failNextRasterSourceAdd = false;
  readonly refreshTilesCalls: {
    readonly sourceId: string;
    readonly tileIds?: readonly {
      readonly x: number;
      readonly y: number;
      readonly z: number;
    }[];
  }[] = [];
  bounds = { west: 44, south: 41, east: 45, north: 42 };
  coveringTileIds: { readonly z: number; readonly x: number; readonly y: number }[] =
    [];
  center = { lng: 43.14, lat: 42.71 };
  moving = false;
  zoom = 12;
  /** Layers `queryRenderedFeatures` reports a feature for. */
  readonly renderedLayerIds = new Set<string>();
  readonly failingLayerAdds = new Set<string>();

  public constructor() {
    for (const id of Object.values(mapLayerIds)) this.layers.set(id, { id });
    this.sources.set(mapSourceIds.satelliteBasemap, { type: 'raster' });
    this.sources.set(mapSourceIds.bingSatelliteBasemap, { type: 'raster' });
    this.sources.set(mapSourceIds.esriSatelliteBasemap, { type: 'raster' });
    for (const sourceId of Object.values(naprOrthophotoSourceIds)) {
      this.sources.set(sourceId, { type: 'raster' });
    }
    for (const sourceId of Object.values(sovietTopographicSourceIds)) {
      this.sources.set(sourceId, { type: 'raster' });
    }
    const layers = [...this.layers.entries()];
    layers.splice(
      1,
      0,
      [satelliteBasemapLayerIds.imagery, { id: satelliteBasemapLayerIds.imagery }],
      [satelliteBasemapLayerIds.bing, { id: satelliteBasemapLayerIds.bing }],
      [satelliteBasemapLayerIds.esri, { id: satelliteBasemapLayerIds.esri }],
      ...Object.values(naprOrthophotoLayerIds).map(
        (id): [string, Record<string, unknown>] => [id, { id }],
      ),
      ...Object.values(sovietTopographicLayerIds).map(
        (id): [string, Record<string, unknown>] => [id, { id }],
      ),
    );
    this.layers.clear();
    for (const [id, layer] of layers) this.layers.set(id, layer);
  }

  public on(type: string, listener: Listener): this {
    const listeners = this.#listeners.get(type) ?? new Set<Listener>();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
    if (type === 'sourcedata' && this.loadSourceOnNextSourceDataSubscription) {
      this.loadSourceOnNextSourceDataSubscription = false;
      this.sourceLoaded = true;
    }
    return this;
  }

  public once(type: string, listener: Listener): this {
    const once: Listener = (event) => {
      this.off(type, once);
      listener(event);
    };
    return this.on(type, once);
  }

  public off(type: string, listener: Listener): this {
    this.#listeners.get(type)?.delete(listener);
    return this;
  }

  public fire(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event as never);
  }

  public getLayer(id: string): unknown {
    return this.layers.get(id);
  }

  public addLayer(layer: Record<string, unknown>, beforeId?: string): void {
    const id = String(layer.id);
    if (this.failingLayerAdds.has(id)) throw new Error(`Synthetic ${id} add failure.`);
    if (beforeId === undefined || !this.layers.has(beforeId)) {
      this.layers.set(id, layer);
      return;
    }
    const reordered = [...this.layers.entries()];
    const beforeIndex = reordered.findIndex(([layerId]) => layerId === beforeId);
    reordered.splice(beforeIndex, 0, [id, layer]);
    this.layers.clear();
    for (const [layerId, value] of reordered) this.layers.set(layerId, value);
  }

  public moveLayer(id: string, beforeId?: string): void {
    if (!this.layers.has(id)) throw new Error(`Layer ${id} is unavailable.`);
    this.moves.push(beforeId === undefined ? { id } : { id, beforeId });
    const layer = this.layers.get(id);
    if (layer === undefined) return;
    const reordered = [...this.layers.entries()].filter(([layerId]) => layerId !== id);
    const beforeIndex = reordered.findIndex(([layerId]) => layerId === beforeId);
    reordered.splice(beforeIndex < 0 ? reordered.length : beforeIndex, 0, [id, layer]);
    this.layers.clear();
    for (const [layerId, value] of reordered) this.layers.set(layerId, value);
  }

  public hasImage(id: string): boolean {
    return this.images.has(id);
  }

  public addImage(id: string, image: unknown, options?: unknown): void {
    this.images.set(id, image);
    this.imageOptions.set(id, options);
  }

  public setMissingStyleImageResolver(
    resolver: ((imageId: string) => Promise<void>) | null,
  ): void {
    this.missingImageResolver = resolver;
  }

  public removeImage(id: string): void {
    this.images.delete(id);
  }

  public getLayersOrder(): string[] {
    return [...this.layers.keys()];
  }

  public removeLayer(id: string): void {
    this.layers.delete(id);
  }

  public setLayoutProperty(id: string, _name: string, value: unknown): void {
    this.visibility.set(id, String(value));
  }

  public getLayoutProperty(id: string, name: string): unknown {
    if (name === 'visibility' && this.visibility.has(id))
      return this.visibility.get(id);
    const layout = this.layers.get(id)?.layout as Record<string, unknown> | undefined;
    return layout?.[name];
  }

  public getZoom(): number {
    return this.zoom;
  }

  public queryRenderedFeatures(options: { readonly layers: readonly string[] }) {
    return options.layers
      .filter((id) => this.renderedLayerIds.has(id))
      .map((id) => ({ layer: { id } }));
  }

  public getFilter(id: string): unknown {
    return this.layers.get(id)?.filter;
  }

  public setFilter(id: string, filter: unknown): void {
    const layer = this.layers.get(id);
    if (layer === undefined) return;
    if (filter === null) delete layer.filter;
    else layer.filter = filter;
  }

  public getCenter(): { readonly lng: number; readonly lat: number } {
    return this.center;
  }

  public isMoving(): boolean {
    return this.moving;
  }

  /** Like MapLibre's `jumpTo`: one synchronous move with its start and end events. */
  public jumpTo(
    options: { readonly center: readonly [number, number] },
    eventData: object = {},
  ): void {
    this.fire('movestart', eventData);
    this.center = { lng: options.center[0], lat: options.center[1] };
    this.fire('moveend', eventData);
  }

  public coveringTiles(): {
    readonly canonical: { readonly z: number; readonly x: number; readonly y: number };
  }[] {
    return this.coveringTileIds.map((canonical) => ({ canonical }));
  }

  public setLayerZoomRange(id: string, minzoom: number, maxzoom: number): void {
    const layer = this.layers.get(id);
    if (layer === undefined) throw new Error(`Layer ${id} is unavailable.`);
    layer.minzoom = minzoom;
    layer.maxzoom = maxzoom;
  }

  public setPaintProperty(id: string, name: string, value: unknown): void {
    if (!this.layers.has(id)) throw new Error(`Layer ${id} is unavailable.`);
    this.paint.set(id, value);
    this.paintProperties.set(`${id}.${name}`, value);
    this.paintUpdateCount += 1;
  }

  public getSource(id: string): unknown {
    return this.sources.get(id);
  }

  public addSource(id: string, source: unknown): void {
    const isRasterSource =
      typeof source === 'object' &&
      source !== null &&
      'type' in source &&
      source.type === 'raster';
    if (isRasterSource && this.failNextRasterSourceAdd) {
      this.failNextRasterSourceAdd = false;
      throw new Error('Synthetic raster add failure.');
    }
    if (
      typeof source === 'object' &&
      source !== null &&
      'type' in source &&
      source.type === 'geojson'
    ) {
      this.sources.set(id, {
        ...source,
        setData: (data: unknown) => {
          this.setDataSourceIds.push(id);
          const current = this.sources.get(id);
          if (typeof current === 'object' && current !== null) {
            this.sources.set(id, { ...current, data });
          }
        },
      });
      return;
    }
    if (
      typeof source === 'object' &&
      source !== null &&
      'tiles' in source &&
      Array.isArray(source.tiles) &&
      source.tiles.some(
        (tile) => typeof tile === 'string' && tile.startsWith('test-satellite-cog:'),
      )
    ) {
      this.directRasterSourceAdds += 1;
    }
    this.sources.set(
      id,
      typeof source === 'object' && source !== null && 'tiles' in source
        ? {
            ...source,
            setTiles: (tiles: string[]) => {
              const current = this.sources.get(id);
              if (typeof current === 'object' && current !== null) {
                this.sources.set(id, { ...current, tiles });
              }
            },
          }
        : source,
    );
  }

  public removeSource(id: string): void {
    this.sources.delete(id);
  }

  public isSourceLoaded(id: string): boolean {
    return this.sourceLoaded && this.sources.has(id);
  }

  public getTerrain(): unknown {
    return this.terrain;
  }

  public setTerrain(terrain: unknown): void {
    this.terrainCalls.push(terrain);
    this.terrain = terrain;
    this.fire('terrain', { terrain });
  }

  public getSky(): unknown {
    return this.sky;
  }

  public setSky(sky: unknown): void {
    this.skyCalls += 1;
    this.sky = sky;
  }

  public getCenterElevation(): number {
    return 0;
  }

  public getBounds(): {
    readonly getWest: () => number;
    readonly getSouth: () => number;
    readonly getEast: () => number;
    readonly getNorth: () => number;
  } {
    return {
      getWest: () => this.bounds.west,
      getSouth: () => this.bounds.south,
      getEast: () => this.bounds.east,
      getNorth: () => this.bounds.north,
    };
  }

  public isStyleLoaded(): boolean {
    return this.styleLoaded;
  }

  public refreshTiles(
    sourceId: string,
    tileIds?: readonly { readonly x: number; readonly y: number; readonly z: number }[],
  ): void {
    this.refreshTilesCalls.push(
      tileIds === undefined ? { sourceId } : { sourceId, tileIds },
    );
  }

  public fitBounds(_bounds: unknown, options: Record<string, unknown>): void {
    this.fitOptions = options;
  }

  public getBearing(): number {
    return this.bearing;
  }

  public getPitch(): number {
    return 34;
  }

  readonly #canvasContainer = document.createElement('div');
  readonly #canvas = this.#canvasContainer.appendChild(
    document.createElement('canvas'),
  );

  public getCanvasContainer(): HTMLElement {
    return this.#canvasContainer;
  }

  public getCanvas(): HTMLCanvasElement {
    return this.#canvas;
  }

  public getRoll(): number {
    return 0;
  }

  public getVerticalFieldOfView(): number {
    return 36.87;
  }

  public getPadding(): Record<'top' | 'right' | 'bottom' | 'left', number> {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
}

function scene(
  id: string,
  bounds: readonly [west: number, south: number, east: number, north: number] = [
    44, 42, 45, 43,
  ],
  acquiredAt = '2026-07-12T10:12:00.000Z',
): SatelliteScene {
  return {
    id,
    collection: 'sentinel-2-l2a',
    platform: 'sentinel-2a',
    productLevel: 'L2A',
    acquiredAt,
    cloudCoverPercent: 4,
    footprint: {
      type: 'Polygon',
      coordinates: [
        [
          [bounds[0], bounds[1]],
          [bounds[2], bounds[1]],
          [bounds[2], bounds[3]],
          [bounds[0], bounds[3]],
          [bounds[0], bounds[1]],
        ],
      ],
    },
    tileId: '38TMN',
    orbit: 'R036',
    productId: `S2A_${id}`,
    thumbnailHref: null,
    visualAsset: {
      kind: 'sentinel-l2a',
      itemHref: `https://earth-search.example.test/items/${id}`,
      visualHref: `https://sentinel.example.test/${id}/TCI.tif`,
      mediaType: 'image/tiff; application=geotiff; profile=cloud-optimized',
      projectionEpsg: 32638,
    },
    attribution: 'Synthetic test data',
  };
}

function createSunShadowController(
  availability: 'available' | 'unavailable' = 'available',
): {
  readonly controller: MapLibreLayerController;
  readonly shadows: FakeTerrainShadowTileProvider;
  readonly services: RuntimeServices;
} {
  const services = createTestServices();
  const configuration = services.mapProviderConfiguration;
  if (configuration.status !== 'valid') throw new Error('Invalid test configuration.');
  const shadows = new FakeTerrainShadowTileProvider(availability);
  const controller = new MapLibreLayerController(
    configuration.value.satellite.renderer,
    configuration.value.terrain,
    {
      createTileUrl: () => 'test-contour://tiles/{z}/{x}/{y}',
      setInteractionActive: () => undefined,
      getStatus: () => 'worker',
      getQueueState: () => ({
        executionMode: 'worker',
        activeCount: 0,
        queuedContourCount: 0,
        queueCapacity: 32,
      }),
      subscribeStatus: () => () => undefined,
      subscribeQueueState: () => () => undefined,
      subscribeMetrics: () => () => undefined,
      dispose: () => undefined,
    },
    shadows,
    {
      registerScene: () => undefined,
      createTileUrl: () => 'test-satellite-cog://tiles/{z}/{x}/{y}.webp',
      dispose: () => undefined,
    },
    services.logger,
    services.idGenerator,
    services.sentinelQueryDiagnostics,
    services.database,
  );
  return { controller, shadows, services };
}

function expectReliefShadowContourStack(map: FakeLayerMap): void {
  const order = [...map.layers.keys()];
  const shadowIndex = order.indexOf(terrainOverlayLayerIds.sunShadow);
  expect(order.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
    order.indexOf(terrainOverlayLayerIds.contourMinor),
  );
  expect(order.indexOf(terrainOverlayLayerIds.contourIndex)).toBeLessThan(shadowIndex);
  expect(order.slice(shadowIndex - 4, shadowIndex)).toEqual([
    mapLayerIds.water,
    mapLayerIds.waterOutlines,
    mapLayerIds.intermittentWaterOutlines,
    mapLayerIds.buildings,
  ]);
  expect(order.indexOf(mapLayerIds.boundaries)).toBeGreaterThan(shadowIndex);
}

const shadowInstantMs = Date.UTC(2026, 6, 1, 8, 30, 15);
const mosaicViewport = {
  bounds: { west: 44, south: 42, east: 46, north: 43 },
  center: { longitude: 45, latitude: 42.5 },
} as const;

beforeEach(async () => {
  const services = createTestServices();
  await services.database.delete();
  resetMapLayerStore();
  terrainLightingTuningStore.setState({
    values: defaultTerrainLightingTuning,
    showDefaults: false,
    panelOpen: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MapLibreLayerController', () => {
  it('keeps clouds, precipitation, and wind on one metadata-selected frame', async () => {
    const metadataUrl =
      'https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs025/latest.json';
    const validTimes = [
      '2026-09-24T00:00Z',
      '2026-09-24T06:00Z',
      '2026-09-24T12:00Z',
      '2026-09-24T18:00Z',
      '2026-09-25T00:00Z',
      '2026-09-25T06:00Z',
      '2026-09-25T12:00Z',
    ];
    const loadMetadata = vi.fn().mockResolvedValue({
      referenceTime: '2026-09-24T00:00Z',
      validTimes,
    });
    const services = createTestServices({
      weatherMap: { model: 'ecmwf_ifs025', metadataUrl, loadMetadata },
    });
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(controller.setLayerVisibility('elevation-isolines', false)).toEqual({
      status: 'success',
    });
    await expect(
      controller.setWeatherEnabled(true, new Date('2026-09-24T10:30:00Z')),
    ).resolves.toEqual({ status: 'success' });

    expect(loadMetadata).toHaveBeenCalledOnce();
    expect(mapLayerStore.getState().weatherMap).toMatchObject({
      enabled: true,
      status: 'ready',
      selectedTimeIndex: 2,
      validTimes,
    });
    expect(mapLayerStore.getState().weatherMap.renderProgress).toEqual({
      loadedSourceCount: 0,
      totalSourceCount: 3,
    });
    const sourceUrls = [
      map.sources.get(mapSourceIds.weatherClouds),
      map.sources.get(mapSourceIds.weatherPrecipitation),
      map.sources.get(mapSourceIds.weatherWind),
    ].map((source) =>
      typeof source === 'object' && source !== null && 'url' in source
        ? String(source.url)
        : '',
    );
    expect(sourceUrls).toEqual([
      `om://${metadataUrl}?time_step=valid_times_2&tile_size=256&variable=cloud_cover&color_blend=true`,
      `om://${metadataUrl}?time_step=valid_times_2&tile_size=256&variable=precipitation&color_blend=true`,
      `om://${metadataUrl}?time_step=valid_times_2&tile_size=256&variable=wind_u_component_10m&arrows=true`,
    ]);
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'terrain-relief': false,
      'elevation-isolines': false,
    });
    expect(map.visibility.get(terrainOverlayLayerIds.reliefShade)).toBe('none');
    expect(map.visibility.get(terrainOverlayLayerIds.contourMinor)).toBe('none');
    const initialWeatherBounds =
      currentBounds === undefined ? null : [...currentBounds];
    expect(initialWeatherBounds).not.toBeNull();
    map.bounds = { west: 10, south: 10, east: 20, north: 20 };
    map.fire('dataloading', {});
    const zoomedWeatherBounds = currentBounds === undefined ? null : [...currentBounds];
    expect(zoomedWeatherBounds).not.toEqual(initialWeatherBounds);
    map.bounds = { west: 20, south: 10, east: 30, north: 20 };
    map.fire('dataloading', {});
    expect(currentBounds).not.toEqual(zoomedWeatherBounds);
    expect(map.layers.get(weatherMapLayerIds.wind)).toMatchObject({
      source: mapSourceIds.weatherWind,
      'source-layer': 'wind-arrows',
      type: 'line',
    });
    expect(map.layers.get(weatherMapLayerIds.wind)?.paint).toMatchObject({
      'line-width': [
        'interpolate',
        ['linear'],
        ['to-number', ['get', 'value']],
        0,
        0.08,
        5,
        0.12,
        10,
        0.55,
        20,
        0.9,
        35,
        1.15,
      ],
    });
    const layerOrder = [...map.layers.keys()];
    expect(layerOrder.indexOf(weatherMapLayerIds.clouds)).toBeLessThan(
      layerOrder.indexOf(weatherMapLayerIds.precipitation),
    );
    expect(layerOrder.indexOf(weatherMapLayerIds.precipitation)).toBeLessThan(
      layerOrder.indexOf(weatherMapLayerIds.wind),
    );
    expect(layerOrder.indexOf(weatherMapLayerIds.wind)).toBeLessThan(
      layerOrder.indexOf(mapLayerIds.roadCasings),
    );
    const weatherBeforeIndex = layerOrder.indexOf(mapLayerIds.roadCasings);
    expect(layerOrder.slice(weatherBeforeIndex - 3, weatherBeforeIndex)).toEqual([
      weatherMapLayerIds.clouds,
      weatherMapLayerIds.precipitation,
      weatherMapLayerIds.wind,
    ]);
    map.fire('styledata', {});
    map.moves.splice(0);
    const paintUpdateCount = map.paintUpdateCount;
    map.fire('styledata', {});
    map.fire('styledata', {});
    expect(map.moves).toEqual([]);
    expect(map.paintUpdateCount).toBe(paintUpdateCount);
    map.fire('sourcedata', {
      sourceId: mapSourceIds.weatherClouds,
      sourceDataType: 'content',
      isSourceLoaded: true,
    });
    expect(mapLayerStore.getState().weatherMap.renderProgress).toEqual({
      loadedSourceCount: 1,
      totalSourceCount: 3,
    });
    for (const sourceId of [
      mapSourceIds.weatherPrecipitation,
      mapSourceIds.weatherWind,
    ]) {
      map.fire('sourcedata', {
        sourceId,
        sourceDataType: 'content',
        isSourceLoaded: true,
      });
    }
    expect(mapLayerStore.getState().weatherMap.renderProgress).toBeNull();

    expect(
      controller.selectWeatherForecastTime(new Date('2026-09-24T18:00:00Z')),
    ).toEqual({ status: 'success' });
    for (const sourceId of [
      mapSourceIds.weatherClouds,
      mapSourceIds.weatherPrecipitation,
      mapSourceIds.weatherWind,
    ]) {
      const source = map.sources.get(sourceId);
      expect(
        typeof source === 'object' && source !== null && 'url' in source
          ? String(source.url)
          : '',
      ).toContain('time_step=valid_times_3');
    }
    expect(controller.setWeatherOpacity(0.5)).toEqual({ status: 'success' });
    expect(map.paintProperties.get(`${weatherMapLayerIds.clouds}.raster-opacity`)).toBe(
      0.5,
    );
    expect(
      map.paintProperties.get(`${weatherMapLayerIds.precipitation}.raster-opacity`),
    ).toBe(0.38);
    expect(map.paintProperties.get(`${weatherMapLayerIds.wind}.line-opacity`)).toEqual([
      'interpolate',
      ['linear'],
      ['to-number', ['get', 'value']],
      0,
      0,
      5,
      0.0116,
      8,
      0.1595,
      15,
      0.29,
    ]);
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        visibility: {
          'terrain-relief': true,
          'elevation-isolines': false,
        },
        weatherMapOpacity: 0.5,
      });
    });
    expect(controller.setWeatherOpacity(1.5)).toEqual({
      status: 'failed',
      problem: 'opacity-out-of-range',
    });
    expect(mapLayerStore.getState().weatherMap.enabled).toBe(true);
    expect(map.sources.has(mapSourceIds.weatherClouds)).toBe(true);

    await controller.setWeatherEnabled(false);
    expect(map.sources.has(mapSourceIds.weatherClouds)).toBe(false);
    expect(map.sources.has(mapSourceIds.weatherPrecipitation)).toBe(false);
    expect(map.sources.has(mapSourceIds.weatherWind)).toBe(false);
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'terrain-relief': true,
      'elevation-isolines': false,
    });
    expect(map.visibility.get(terrainOverlayLayerIds.reliefShade)).toBe('visible');
    expect(map.visibility.get(terrainOverlayLayerIds.contourMinor)).toBe('none');
    services.dispose();
  });

  it('retries an active satellite raster with bounded exponential recovery', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.setRenderingMode('server', new AbortController().signal);
    await controller.applyScene(scene('scene-retry'), new AbortController().signal);

    const event = {
      sourceId: 'sentinel-raster-a',
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
      error: {
        message: 'AJAXError: Service Unavailable (503): https://private.example/tile',
        status: 503,
      },
    } as unknown as Parameters<typeof controller.handleRasterSourceFailure>[0];
    expect(controller.handleRasterSourceFailure(event)).toEqual({
      state: 'scheduled',
      retryAttempt: 1,
      retryDelayMs: 1_000,
    });
    expect(controller.handleRasterSourceFailure(event)).toEqual({
      state: 'scheduled',
      retryAttempt: 1,
      retryDelayMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(map.refreshTilesCalls).toEqual([
      {
        sourceId: 'sentinel-raster-a',
        tileIds: [{ x: 123, y: 456, z: 12 }],
      },
    ]);
    expect(services.logger.getEvents().at(-1)).toMatchObject({
      name: 'satellite.imagery.retry-requested',
      data: { attempt: 1, count: 1, reason: 'http-server', status: 503 },
    });
    expect(JSON.stringify(services.logger.getEvents())).not.toContain(
      'private.example',
    );

    expect(controller.handleRasterSourceFailure(event)).toEqual({
      state: 'scheduled',
      retryAttempt: 2,
      retryDelayMs: 2_000,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(controller.handleRasterSourceFailure(event)).toEqual({
      state: 'scheduled',
      retryAttempt: 3,
      retryDelayMs: 4_000,
    });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(map.refreshTilesCalls).toHaveLength(3);
    expect(controller.handleRasterSourceFailure(event)).toEqual({
      state: 'exhausted',
      retryAttempt: 3,
      retryDelayMs: 0,
    });

    controller.handleRasterSourceRecovered('sentinel-raster-a');
    expect(controller.handleRasterSourceFailure(event)).toEqual({
      state: 'scheduled',
      retryAttempt: 1,
      retryDelayMs: 1_000,
    });
  });

  it('requires successful data for the failed tile before declaring recovery', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(
      scene('scene-recovery-proof'),
      new AbortController().signal,
    );

    controller.handleRasterSourceFailure({
      sourceId: 'sentinel-raster-a',
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
      error: { message: 'AJAXError: Service Unavailable', status: 503 },
    } as never);

    expect(
      controller.handleRasterSourceData({
        sourceId: 'sentinel-raster-a',
        isSourceLoaded: true,
        sourceDataType: 'content',
        tile: { tileID: { canonical: { x: 124, y: 456, z: 12 } } },
      } as never),
    ).toBe(false);
    expect(
      controller.handleRasterSourceData({
        sourceId: 'sentinel-raster-a',
        isSourceLoaded: true,
        sourceDataType: 'content',
        tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
      } as never),
    ).toBe(true);
  });

  it('maps logical controls to allowlisted native style layers', () => {
    const services = createTestServices();
    const configuration = services.mapProviderConfiguration;
    expect(configuration.status).toBe('valid');
    if (configuration.status !== 'valid') return;
    const map = new FakeLayerMap();
    const controller = new MapLibreLayerController(
      configuration.value.satellite.renderer,
      configuration.value.terrain,
      {
        createTileUrl: (intervalMeters) =>
          `test-contour://tiles/{z}/{x}/{y}?minor=${String(intervalMeters)}&major=200`,
        setInteractionActive: () => undefined,
        getStatus: () => 'inline',
        getQueueState: () => ({
          executionMode: 'inline',
          activeCount: 0,
          queuedContourCount: 0,
          queueCapacity: 0,
        }),
        subscribeStatus: () => () => undefined,
        subscribeQueueState: () => () => undefined,
        subscribeMetrics: () => () => undefined,
        dispose: () => undefined,
      },
      new FakeTerrainShadowTileProvider(),
      {
        registerScene: () => undefined,
        createTileUrl: (sceneKey) =>
          `test-satellite-cog://tiles/${encodeURIComponent(sceneKey)}/{z}/{x}/{y}.webp`,
        dispose: () => undefined,
      },
      services.logger,
      services.idGenerator,
      services.sentinelQueryDiagnostics,
      services.database,
    );
    controller.attach(map as unknown as MapLibreMap);

    expect(controller.setLayerVisibility('roads', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(mapLayerIds.roadCasings)).toBe('none');
    expect(map.visibility.get(mapLayerIds.roads)).toBe('none');
    expect(map.visibility.get(mapLayerIds.roadLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.hikingPathLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.aerialwayLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.aerialways)).toBe('none');
    expect(map.visibility.get(mapLayerIds.hikingPaths)).toBe('visible');
    expect(controller.setLayerVisibility('hiking-paths', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(mapLayerIds.hikingPaths)).toBe('none');
    expect(map.visibility.get(mapLayerIds.hikingPathDetails)).toBe('none');
    expect(map.visibility.get(mapLayerIds.hikingBridleways)).toBe('none');
    expect(map.visibility.get(mapLayerIds.hikingSteps)).toBe('none');
    expect(map.visibility.get(mapLayerIds.fords)).toBe('none');
    expect(controller.setLayerVisibility('detail-context', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(mapLayerIds.brownfieldAreas)).toBe('none');
    expect(map.visibility.get(mapLayerIds.buildings)).toBe('none');
    expect(mapLayerStore.getState().visibility.roads).toBe(false);

    expect(controller.setLayerVisibility('terrain-relief', false)).toEqual({
      status: 'success',
    });
    expect(controller.setLayerVisibility('elevation-isolines', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(terrainOverlayLayerIds.reliefShade)).toBe('none');
    expect(map.visibility.get(terrainOverlayLayerIds.contourMinor)).toBe('none');
    expect(map.visibility.get(terrainOverlayLayerIds.contourIndex)).toBe('none');
    expect(map.visibility.get(terrainOverlayLayerIds.contourLabels)).toBe('none');

    expect(controller.setLayerVisibility('natural-features', false)).toEqual({
      status: 'success',
    });
    expect(controller.setLayerVisibility('restricted-areas', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(mapLayerIds.landcover)).toBe('none');
    expect(map.visibility.get(mapLayerIds.glacierAreas)).toBe('none');
    expect(map.visibility.get(mapLayerIds.waterways)).toBe('none');
    expect(map.visibility.get(mapLayerIds.intermittentWaterways)).toBe('none');
    expect(map.visibility.get(mapLayerIds.landcoverDetails)).toBe('none');
    expect(map.visibility.get(mapLayerIds.landcoverPatterns)).toBe('none');
    expect(map.visibility.get(mapLayerIds.landcoverPatternDetails)).toBe('none');
    expect(map.visibility.get(mapLayerIds.ridges)).toBe('none');
    expect(map.visibility.get(mapLayerIds.cliffs)).toBe('none');
    expect(map.visibility.get(mapLayerIds.riverLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.ridgeLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.water)).toBe('none');
    expect(map.visibility.get(mapLayerIds.waterLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.restrictedAreas)).toBe('none');
    expect(map.visibility.get(mapLayerIds.protectedAreaOutlines)).toBe('visible');

    expect(controller.setLayerVisibility('protected-areas', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(mapLayerIds.protectedAreaOutlines)).toBe('none');
    expect(map.visibility.get(mapLayerIds.protectedAreaLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.countryBorders)).not.toBe('none');
    expect(map.visibility.get(mapLayerIds.disputedBorders)).not.toBe('none');

    expect(controller.setLayerVisibility('places-and-pois', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(mapLayerIds.hikingPois)).toBe('none');
    expect(map.visibility.get(mapLayerIds.mountainPasses)).toBe('none');
  });

  const skiLayerIds = [
    mapLayerIds.skiForests,
    mapLayerIds.skiForestPatterns,
    mapLayerIds.skiRunAreas,
    mapLayerIds.skiRunCasing,
    mapLayerIds.skiRuns,
    mapLayerIds.skiRunArrows,
    mapLayerIds.skiRunLabels,
    mapLayerIds.skiRunAreaLabels,
    mapLayerIds.skiLiftStations,
    mapLayerIds.skiPois,
  ];
  const skiMaskedLayerIds = [
    mapLayerIds.hikingPaths,
    mapLayerIds.hikingPathDetails,
    mapLayerIds.hikingBridleways,
    mapLayerIds.hikingSteps,
    mapLayerIds.fords,
    mapLayerIds.zipLines,
    mapLayerIds.hikingPathLabels,
    mapLayerIds.landcover,
    mapLayerIds.landcoverDetails,
    mapLayerIds.landcoverPatterns,
    mapLayerIds.landcoverPatternDetails,
  ];
  const skiUntouchedLayerIds = [
    mapLayerIds.water,
    mapLayerIds.waterways,
    mapLayerIds.glacierAreas,
    mapLayerIds.protectedAreas,
    mapLayerIds.cemeteries,
    mapLayerIds.buildings,
    mapLayerIds.hikingPois,
  ];

  it('swaps paths and vegetation for pistes in ski mode without rewriting other choices', () => {
    const controller = createTestServices().mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setLayerVisibility('roads', false);
    for (const layerId of skiLayerIds) {
      expect(map.visibility.get(layerId)).toBe('none');
    }

    expect(controller.setLayerVisibility('ski-runs', true)).toEqual({
      status: 'success',
    });

    for (const layerId of skiLayerIds) {
      expect(map.visibility.get(layerId), layerId).toBe('visible');
    }
    for (const layerId of skiMaskedLayerIds) {
      expect(map.visibility.get(layerId), layerId).toBe('none');
    }
    for (const layerId of skiUntouchedLayerIds) {
      expect(map.visibility.get(layerId), layerId).toBe('visible');
    }
    // Lifts show in ski mode even with Roads off; roads themselves stay hidden.
    expect(map.visibility.get(mapLayerIds.aerialways)).toBe('visible');
    expect(map.visibility.get(mapLayerIds.aerialwayLabels)).toBe('visible');
    expect(map.visibility.get(mapLayerIds.roads)).toBe('none');
    expect(map.visibility.get(mapLayerIds.roadLabels)).toBe('none');
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'ski-runs': true,
      roads: false,
      'hiking-paths': true,
      'natural-features': true,
      'natural-feature-patterns': true,
    });

    controller.setLayerVisibility('roads', true);
    expect(map.visibility.get(mapLayerIds.roads)).toBe('visible');
    controller.setLayerVisibility('roads', false);
    expect(map.visibility.get(mapLayerIds.roads)).toBe('none');
    expect(map.visibility.get(mapLayerIds.aerialways)).toBe('visible');
    expect(map.visibility.get(mapLayerIds.aerialwayLabels)).toBe('visible');
    expect(map.visibility.get(mapLayerIds.hikingPathLabels)).toBe('none');
    // Ski-mode forests are vegetation too: Natural features off hides them.
    controller.setLayerVisibility('natural-features', false);
    expect(map.visibility.get(mapLayerIds.skiForests)).toBe('none');
    expect(map.visibility.get(mapLayerIds.skiRuns)).toBe('visible');
    controller.setLayerVisibility('natural-features', true);
    expect(map.visibility.get(mapLayerIds.skiForests)).toBe('visible');

    expect(controller.setLayerVisibility('ski-runs', false)).toEqual({
      status: 'success',
    });

    for (const layerId of skiLayerIds) {
      expect(map.visibility.get(layerId), layerId).toBe('none');
    }
    expect(map.visibility.get(mapLayerIds.aerialways)).toBe('none');
    expect(map.visibility.get(mapLayerIds.aerialwayLabels)).toBe('none');
    expect(map.visibility.get(mapLayerIds.hikingPathLabels)).toBe('none');
    for (const layerId of [
      mapLayerIds.hikingPaths,
      mapLayerIds.hikingPathDetails,
      mapLayerIds.hikingBridleways,
      mapLayerIds.hikingSteps,
      mapLayerIds.fords,
      mapLayerIds.landcover,
      mapLayerIds.landcoverDetails,
      mapLayerIds.landcoverPatterns,
      mapLayerIds.landcoverPatternDetails,
    ]) {
      expect(map.visibility.get(layerId), layerId).toBe('visible');
    }
  });

  it('restores saved ski mode on a newly attached map', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const preferences = await services.database.loadMapLayerPreferences();
    await services.database.saveMapLayerPreferences({
      ...preferences,
      visibility: { ...preferences.visibility, 'ski-runs': true, roads: false },
    });
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    await controller.restorePersistedState();

    expect(mapLayerStore.getState().visibility).toMatchObject({
      'ski-runs': true,
      roads: false,
      'hiking-paths': true,
    });
    for (const layerId of skiLayerIds) {
      expect(map.visibility.get(layerId), layerId).toBe('visible');
    }
    for (const layerId of skiMaskedLayerIds) {
      expect(map.visibility.get(layerId), layerId).toBe('none');
    }
    expect(map.visibility.get(mapLayerIds.aerialways)).toBe('visible');
    expect(map.visibility.get(mapLayerIds.roads)).toBe('none');
  });

  it('hides area patterns on their own and keeps that choice under natural features', () => {
    const controller = createTestServices().mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const patternLayerIds = [
      mapLayerIds.landcoverPatterns,
      mapLayerIds.landcoverPatternDetails,
      mapLayerIds.cemeteries,
    ];

    expect(controller.setLayerVisibility('natural-feature-patterns', false)).toEqual({
      status: 'success',
    });
    for (const layerId of patternLayerIds) {
      expect(map.visibility.get(layerId)).toBe('none');
    }
    expect(map.visibility.get(mapLayerIds.landcover)).toBe('visible');

    // Natural features off and on again restores fills but not the hidden patterns.
    controller.setLayerVisibility('natural-features', false);
    controller.setLayerVisibility('natural-features', true);
    expect(map.visibility.get(mapLayerIds.landcover)).toBe('visible');
    for (const layerId of patternLayerIds) {
      expect(map.visibility.get(layerId)).toBe('none');
    }

    // Patterns on again only draw while natural features are visible.
    controller.setLayerVisibility('natural-feature-patterns', true);
    for (const layerId of patternLayerIds) {
      expect(map.visibility.get(layerId)).toBe('visible');
    }
    controller.setLayerVisibility('natural-features', false);
    for (const layerId of patternLayerIds) {
      expect(map.visibility.get(layerId)).toBe('none');
    }
  });

  it('draws the protected-area NR sign only while area patterns and protected areas are on', () => {
    const controller = createTestServices().mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    controller.setLayerVisibility('natural-feature-patterns', false);
    expect(map.visibility.get(mapLayerIds.protectedAreas)).toBe('none');
    expect(map.visibility.get(mapLayerIds.protectedAreaOutlines)).not.toBe('none');

    // Turning protected areas back on must not bring back the sign hidden by patterns.
    controller.setLayerVisibility('protected-areas', false);
    controller.setLayerVisibility('protected-areas', true);
    expect(map.visibility.get(mapLayerIds.protectedAreas)).toBe('none');
    expect(map.visibility.get(mapLayerIds.protectedAreaOutlines)).toBe('visible');

    controller.setLayerVisibility('natural-feature-patterns', true);
    expect(map.visibility.get(mapLayerIds.protectedAreas)).toBe('visible');
    controller.setLayerVisibility('protected-areas', false);
    expect(map.visibility.get(mapLayerIds.protectedAreas)).toBe('none');
  });

  it('keeps separate area pattern choices for 2D and 3D, off in 3D by default', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.restorePersistedState();
    const patternsVisibility = () => map.visibility.get(mapLayerIds.landcoverPatterns);
    const terrain = { source: 'terrain-dem', exaggeration: 1.15 };

    // Patterns follow the native terrain, not a later published 3D mode.
    map.setTerrain(terrain);
    expect(mapLayerStore.getState().visibility['natural-feature-patterns']).toBe(false);
    expect(patternsVisibility()).toBe('none');

    controller.setLayerVisibility('natural-feature-patterns', true);
    map.setTerrain(null);
    controller.setLayerVisibility('natural-feature-patterns', false);
    map.setTerrain(terrain);
    expect(patternsVisibility()).toBe('visible');
    map.setTerrain(null);
    expect(patternsVisibility()).toBe('none');

    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        visibility: { 'natural-feature-patterns': false },
        naturalFeaturePatternsIn3d: true,
      });
    });

    // A reload that starts in 3D restores the 3D choice from the same browser database.
    const reloaded = createTestServices().mapLayers;
    if (reloaded === null) return;
    const reloadedMap = new FakeLayerMap();
    reloadedMap.terrain = terrain;
    reloaded.attach(reloadedMap as unknown as MapLibreMap);
    await reloaded.restorePersistedState();
    expect(reloadedMap.visibility.get(mapLayerIds.landcoverPatterns)).toBe('visible');
  });

  it('generates basemap images on demand and leaves other images to their owners', async () => {
    const controller = createTestServices().mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const resolveMissingImage = map.missingImageResolver;
    expect(resolveMissingImage).not.toBeNull();
    if (resolveMissingImage === null) return;

    await resolveMissingImage(basemapImageIds.cliffPattern);
    await resolveMissingImage('saved-marker-place-blue');

    expect(map.hasImage(basemapImageIds.cliffPattern)).toBe(true);
    expect(map.hasImage('saved-marker-place-blue')).toBe(false);

    controller.detach(map as unknown as MapLibreMap);
    expect(map.missingImageResolver).toBeNull();
  });

  it('publishes bursts of terrain queue updates at a bounded rate with the final state', () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const configuration = services.mapProviderConfiguration;
    expect(configuration.status).toBe('valid');
    if (configuration.status !== 'valid') return;
    const queueState = (activeCount: number): TerrainComputeQueueState => ({
      executionMode: 'worker',
      activeCount,
      queuedContourCount: activeCount,
      queueCapacity: 16,
    });
    let publishQueueState: (state: TerrainComputeQueueState) => void = () => undefined;
    const controller = new MapLibreLayerController(
      configuration.value.satellite.renderer,
      configuration.value.terrain,
      {
        createTileUrl: () => 'test-contour://tiles/{z}/{x}/{y}',
        setInteractionActive: () => undefined,
        getStatus: () => 'worker',
        getQueueState: () => queueState(0),
        subscribeStatus: () => () => undefined,
        subscribeQueueState: (listener) => {
          publishQueueState = listener;
          return () => undefined;
        },
        subscribeMetrics: () => () => undefined,
        dispose: () => undefined,
      },
      new FakeTerrainShadowTileProvider(),
      {
        registerScene: () => undefined,
        createTileUrl: () => 'test-satellite-cog://tiles/{z}/{x}/{y}.webp',
        dispose: () => undefined,
      },
      services.logger,
      services.idGenerator,
      services.sentinelQueryDiagnostics,
      services.database,
    );
    const published: number[] = [];
    const unsubscribe = mapLayerStore.subscribe((state, previous) => {
      if (state.terrainComputeQueue !== previous.terrainComputeQueue) {
        published.push(state.terrainComputeQueue.activeCount);
      }
    });

    for (let activeCount = 1; activeCount <= 40; activeCount += 1) {
      publishQueueState(queueState(activeCount));
      vi.advanceTimersByTime(10);
    }
    publishQueueState(queueState(0));
    vi.advanceTimersByTime(1_000);

    expect(published[0]).toBe(1);
    expect(published.length).toBeLessThanOrEqual(4);
    expect(published.at(-1)).toBe(0);
    expect(mapLayerStore.getState().terrainComputeQueue.activeCount).toBe(0);
    unsubscribe();
    controller.dispose();
  });

  it('keeps Google and Sentinel imagery mutually exclusive and persists the active choice', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(
      scene('sentinel-before-google'),
      new AbortController().signal,
    );

    expect(controller.setLayerVisibility('google-satellite', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(satelliteBasemapLayerIds.imagery)).toBe('visible');
    expect(map.visibility.get(sentinelMapLayerIds.rasterA)).toBe('none');
    expect(mapLayerStore.getState()).toMatchObject({
      visibility: { 'google-satellite': true, 'satellite-imagery': false },
      appliedImagery: { status: 'hidden', visible: false },
    });

    expect(controller.setLayerVisibility('napr-orthophoto', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(satelliteBasemapLayerIds.imagery)).toBe('none');
    for (const layerId of Object.values(naprOrthophotoLayerIds)) {
      expect(map.visibility.get(layerId)).toBe('visible');
    }
    expect(map.visibility.get(sentinelMapLayerIds.rasterA)).toBe('none');
    expect(mapLayerStore.getState()).toMatchObject({
      visibility: {
        'google-satellite': false,
        'napr-orthophoto': true,
        'satellite-imagery': false,
      },
      appliedImagery: { status: 'hidden', visible: false },
    });

    expect(controller.setLayerVisibility('soviet-topographic', true)).toEqual({
      status: 'success',
    });
    for (const layerId of Object.values(sovietTopographicLayerIds)) {
      expect(map.visibility.get(layerId)).toBe('visible');
    }
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'napr-orthophoto': false,
      'soviet-topographic': true,
      'satellite-imagery': false,
    });

    expect(controller.setLayerVisibility('satellite-imagery', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(satelliteBasemapLayerIds.imagery)).toBe('none');
    expect(map.visibility.get(sentinelMapLayerIds.rasterA)).toBe('visible');
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'google-satellite': false,
      'satellite-imagery': true,
      'napr-orthophoto': false,
    });

    expect(controller.setLayerVisibility('satellite-imagery', false)).toEqual({
      status: 'success',
    });
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'google-satellite': false,
      'satellite-imagery': false,
    });
    expect(controller.setLayerVisibility('google-satellite', true)).toEqual({
      status: 'success',
    });
    expect(controller.setLayerVisibility('google-satellite', false)).toEqual({
      status: 'success',
    });
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'google-satellite': false,
      'satellite-imagery': false,
      'napr-orthophoto': false,
    });

    expect(controller.setLayerVisibility('google-satellite', true)).toEqual({
      status: 'success',
    });
    await controller.applyScene(
      scene('sentinel-replaces-google'),
      new AbortController().signal,
    );
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        visibility: {
          'google-satellite': false,
          'napr-orthophoto': false,
          'satellite-imagery': true,
        },
      });
    });
  });

  it('switches only the selected imagery source and preserves the OSM overlay', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('preset-scene'), new AbortController().signal);
    expect(controller.setLayerVisibility('roads', false)).toEqual({
      status: 'success',
    });
    expect(controller.setOpenStreetMapOpacity(0.35)).toEqual({ status: 'success' });
    const log = vi.spyOn(services.logger, 'log');

    expect(controller.setMapLayerPreset('vector-osm')).toEqual({
      status: 'success',
    });
    expect(mapLayerStore.getState()).toMatchObject({
      visibility: {
        'google-satellite': false,
        'bing-satellite': false,
        'esri-satellite': false,
        'napr-orthophoto': false,
        'satellite-imagery': false,
        'soviet-topographic': false,
        roads: false,
      },
      openStreetMapOpacity: 0.35,
      appliedImagery: { status: 'hidden', sceneId: 'preset-scene', visible: false },
    });

    expect(controller.setMapLayerPreset('google-satellite')).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(satelliteBasemapLayerIds.imagery)).toBe('visible');

    expect(controller.setMapLayerPreset('bing-satellite')).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(satelliteBasemapLayerIds.imagery)).toBe('none');
    expect(map.visibility.get(satelliteBasemapLayerIds.bing)).toBe('visible');

    expect(controller.setMapLayerPreset('esri-satellite')).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(satelliteBasemapLayerIds.bing)).toBe('none');
    expect(map.visibility.get(satelliteBasemapLayerIds.esri)).toBe('visible');

    expect(controller.setMapLayerPreset('napr-orthophoto')).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(satelliteBasemapLayerIds.esri)).toBe('none');
    for (const layerId of Object.values(naprOrthophotoLayerIds)) {
      expect(map.visibility.get(layerId)).toBe('visible');
    }

    expect(controller.setMapLayerPreset('soviet-topographic')).toEqual({
      status: 'success',
    });
    for (const layerId of Object.values(sovietTopographicLayerIds)) {
      expect(map.visibility.get(layerId)).toBe('visible');
    }

    expect(controller.setMapLayerPreset('sentinel-2')).toEqual({
      status: 'success',
    });
    expect(mapLayerStore.getState()).toMatchObject({
      visibility: {
        'google-satellite': false,
        'bing-satellite': false,
        'esri-satellite': false,
        'napr-orthophoto': false,
        'satellite-imagery': true,
        'soviet-topographic': false,
        roads: false,
      },
      openStreetMapOpacity: 0.35,
      appliedImagery: { status: 'ready', sceneId: 'preset-scene', visible: true },
    });
    expect(controller.getAppliedScene()).toMatchObject({ id: 'preset-scene' });
    expect(map.visibility.get(satelliteBasemapLayerIds.imagery)).toBe('none');
    expect(map.visibility.get(satelliteBasemapLayerIds.bing)).toBe('none');
    expect(map.visibility.get(satelliteBasemapLayerIds.esri)).toBe('none');
    expect(map.visibility.get(sentinelMapLayerIds.rasterA)).toBe('visible');
    expect(log).toHaveBeenLastCalledWith({
      level: 'info',
      name: 'map.layer-preset.changed',
      data: { preset: 'sentinel-2' },
    });
  });

  it('rejects the Sentinel preset without an applied scene or native changes', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const visibility = mapLayerStore.getState().visibility;
    const nativeVisibility = new Map(map.visibility);
    const savePreferences = vi
      .spyOn(services.database, 'saveMapLayerPreferences')
      .mockResolvedValue(undefined);

    expect(controller.setMapLayerPreset('sentinel-2')).toEqual({
      status: 'failed',
      problem: { code: 'preset-requires-scene' },
    });
    expect(mapLayerStore.getState().visibility).toBe(visibility);
    expect(map.visibility).toEqual(nativeVisibility);
    expect(savePreferences).not.toHaveBeenCalled();
  });

  it('preserves vector paints until Google source content arrives and orders relief around it', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(controller.setLayerVisibility('google-satellite', true)).toEqual({
      status: 'success',
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(1);

    map.fire('sourcedata', {
      sourceId: mapSourceIds.satelliteBasemap,
      sourceDataType: 'content',
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    const belowOrder = [...map.layers.keys()];
    expect(belowOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      belowOrder.indexOf(satelliteBasemapLayerIds.imagery),
    );

    expect(
      controller.setTerrainOverlayPreferences({
        contourIntervalMeters: 50,
        shadeAboveSatellite: true,
        demTileSize: 512,
      }),
    ).toEqual({ status: 'success' });
    const aboveOrder = [...map.layers.keys()];
    expect(aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeGreaterThan(
      aboveOrder.indexOf(satelliteBasemapLayerIds.imagery),
    );
    expect(aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      aboveOrder.indexOf(terrainOverlayLayerIds.contourMinor),
    );
  });

  it('waits for the nationwide Soviet map and orders relief around both raster layers', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(controller.setLayerVisibility('soviet-topographic', true)).toEqual({
      status: 'success',
    });
    map.fire('sourcedata', {
      sourceId: sovietTopographicSourceIds.detailed10k,
      sourceDataType: 'content',
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(1);

    const belowOrder = map.getLayersOrder();
    expect(belowOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      belowOrder.indexOf(sovietTopographicLayerIds.nationwide25k),
    );
    expect(belowOrder.indexOf(sovietTopographicLayerIds.nationwide25k)).toBeLessThan(
      belowOrder.indexOf(sovietTopographicLayerIds.detailed10k),
    );

    map.fire('sourcedata', {
      sourceId: sovietTopographicSourceIds.nationwide25k,
      sourceDataType: 'content',
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );

    expect(
      controller.setTerrainOverlayPreferences({
        contourIntervalMeters: 50,
        shadeAboveSatellite: true,
        demTileSize: 512,
      }),
    ).toEqual({ status: 'success' });
    const aboveOrder = map.getLayersOrder();
    expect(aboveOrder.indexOf(sovietTopographicLayerIds.detailed10k)).toBeLessThan(
      aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade),
    );
    expect(aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      aboveOrder.indexOf(terrainOverlayLayerIds.contourMinor),
    );
  });

  it.each(Object.values(naprOrthophotoSourceIds))(
    'uses NAPR source %s readiness and clears it after recreation',
    (sourceId) => {
      const services = createTestServices();
      const controller = services.mapLayers;
      if (controller === null) return;
      const map = new FakeLayerMap();
      controller.attach(map as unknown as MapLibreMap);

      expect(controller.setLayerVisibility('napr-orthophoto', true)).toEqual({
        status: 'success',
      });
      map.fire('sourcedata', {
        sourceId,
        sourceDataType: 'content',
      });
      expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
        mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
      );

      map.removeSource(sourceId);
      map.fire('styledata', {});
      expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(1);

      map.addSource(sourceId, { type: 'raster' });
      map.fire('styledata', {});
      expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(1);

      map.fire('sourcedata', {
        sourceId,
        sourceDataType: 'content',
      });
      expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
        mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
      );
    },
  );

  it('renders independent imported-track lines with shared visibility and opacity', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(
      controller.setImportedTrackGeometry([
        [
          [
            [44, 42],
            [44.1, 42.1],
          ],
          [
            [44.2, 42.2],
            [44.3, 42.3],
          ],
        ],
        [
          [
            [45, 43],
            [45.1, 43.1],
          ],
        ],
      ]),
    ).toEqual({ status: 'success' });

    const source = map.sources.get('imported-track');
    expect(source).toHaveProperty('data.geometry.coordinates', [
      [
        [44, 42],
        [44.1, 42.1],
      ],
      [
        [44.2, 42.2],
        [44.3, 42.3],
      ],
      [
        [45, 43],
        [45.1, 43.1],
      ],
    ]);
    expect(map.sources.get(mapSourceIds.importedTrackEndpoints)).toHaveProperty(
      'data.features',
      [
        ['finish', [44.3, 42.3]],
        ['start', [44, 42]],
        ['finish', [45.1, 43.1]],
        ['start', [45, 43]],
      ].map(([endpoint, coordinates]) => ({
        type: 'Feature',
        properties: { endpoint },
        geometry: { type: 'Point', coordinates },
      })),
    );
    expect(map.layers.get(importedTrackLayerIds.endpoints)).toHaveProperty(
      'layout.icon-image',
      [
        'match',
        ['get', 'endpoint'],
        'start',
        importedTrackEndpointImageIds.start,
        importedTrackEndpointImageIds.finish,
      ],
    );
    expect(map.hasImage(importedTrackEndpointImageIds.start)).toBe(true);
    expect(map.hasImage(importedTrackEndpointImageIds.finish)).toBe(true);
    expect(map.layers.get(importedTrackLayerIds.casing)).toHaveProperty(
      'paint.line-width',
      7,
    );
    expect(map.layers.get(importedTrackLayerIds.line)).toHaveProperty(
      'paint.line-width',
      4,
    );
    expect(map.layers.get(importedTrackLayerIds.highlight)).toHaveProperty(
      'paint.line-width',
      4,
    );
    const importedTrackLineLayerIdsInOrder = [
      importedTrackLayerIds.casing,
      importedTrackLayerIds.line,
      importedTrackLayerIds.highlight,
      importedTrackLayerIds.focusCasingA,
      importedTrackLayerIds.focusLineA,
      importedTrackLayerIds.focusHighlightA,
      importedTrackLayerIds.focusCasingB,
      importedTrackLayerIds.focusLineB,
      importedTrackLayerIds.focusHighlightB,
    ].map((layerId) => [...map.layers.keys()].indexOf(layerId));
    expect(importedTrackLineLayerIdsInOrder).toEqual(
      [...importedTrackLineLayerIdsInOrder].sort((left, right) => left - right),
    );
    const labelLayerIds = [
      mapLayerIds.hikingPoiLabels,
      mapLayerIds.peakLabels,
      mapLayerIds.roadLabels,
      mapLayerIds.riverLabels,
      mapLayerIds.waterLabels,
      mapLayerIds.placeLabels,
    ];
    const labelLayerIndices = labelLayerIds.map((layerId) =>
      [...map.layers.keys()].indexOf(layerId),
    );
    expect(Math.max(...importedTrackLineLayerIdsInOrder)).toBeLessThan(
      Math.min(...labelLayerIndices),
    );
    // Track lines end the 3D-draped line stack directly below the first basemap icons.
    expect(Math.max(...importedTrackLineLayerIdsInOrder)).toBeLessThan(
      [...map.layers.keys()].indexOf(mapLayerIds.fords),
    );
    expect(Math.min(...importedTrackLineLayerIdsInOrder)).toBeGreaterThan(
      [...map.layers.keys()].indexOf(mapLayerIds.cliffs),
    );
    // Endpoint icons, like the hover trace, sit above basemap labels so those yield.
    for (const layerId of [
      importedTrackLayerIds.endpoints,
      importedTrackLayerIds.trace,
    ]) {
      expect([...map.layers.keys()].indexOf(layerId)).toBeGreaterThan(
        Math.max(...labelLayerIndices),
      );
    }
    const moveCount = map.moves.length;
    map.fire('styledata', {});
    expect(map.moves).toHaveLength(moveCount);
    expect(controller.setImportedTrackOpacity(0.45)).toEqual({ status: 'success' });
    expect(map.paintProperties.get(`${importedTrackLayerIds.line}.line-opacity`)).toBe(
      0.45,
    );
    expect(
      map.paintProperties.get(`${importedTrackLayerIds.highlight}.line-opacity`),
    ).toBe(0.45);
    expect(
      map.paintProperties.get(`${importedTrackLayerIds.endpoints}.icon-opacity`),
    ).toBe(0.45);
    expect(controller.setLayerVisibility('imported-tracks', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(importedTrackLayerIds.casing)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.line)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.endpoints)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.trace)).toBe('none');
    await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
      visibility: { 'imported-tracks': false },
      importedTrackOpacity: 0.45,
    });

    controller.clearImportedTrackGeometry();
    expect(map.sources.get('imported-track')).toHaveProperty(
      'data.geometry.coordinates',
      [],
    );
    expect(map.sources.get(mapSourceIds.importedTrackEndpoints)).toHaveProperty(
      'data.features',
      [],
    );
  });

  it('draws track time labels between the lines and endpoint icons with track opacity', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setImportedTrackGeometry([
      [
        [
          [44, 42],
          [44.1, 42.1],
        ],
      ],
    ]);

    controller.setImportedTrackTimeLabels([
      { placement: 'right', coordinate: [44, 42], time: '09:00' },
      { placement: 'left', coordinate: [44.1, 42.1], time: '10:30' },
      { placement: 'hour', coordinate: [44.07, 42.07], time: '10:00' },
    ]);

    expect(map.sources.get(mapSourceIds.importedTrackTimeLabels)).toHaveProperty(
      'data.features',
      [
        ['right', [44, 42], '09:00'],
        ['left', [44.1, 42.1], '10:30'],
        ['hour', [44.07, 42.07], '10:00'],
      ].map(([placement, coordinates, time]) => ({
        type: 'Feature',
        properties: { placement, time },
        geometry: { type: 'Point', coordinates },
      })),
    );
    expect(map.hasImage(importedTrackTimeLabelImageId)).toBe(true);
    // Endpoint times always show; hourly times give way to labels placed before them.
    expect(map.layers.get(importedTrackLayerIds.endpointTimes)).toHaveProperty(
      'layout.text-allow-overlap',
      true,
    );
    expect(map.layers.get(importedTrackLayerIds.hourTimes)).not.toHaveProperty(
      'layout.text-allow-overlap',
    );
    // Labels sit above the basemap labels, so a road name never covers a track time.
    const layerOrder = [
      importedTrackLayerIds.line,
      mapLayerIds.fords,
      mapLayerIds.roadLabels,
      mapLayerIds.placeLabels,
      importedTrackLayerIds.hourTimes,
      importedTrackLayerIds.endpointTimes,
      importedTrackLayerIds.endpoints,
    ].map((layerId) => [...map.layers.keys()].indexOf(layerId));
    expect(layerOrder).toEqual([...layerOrder].sort((left, right) => left - right));

    expect(controller.setImportedTrackOpacity(0.4)).toEqual({ status: 'success' });
    for (const layerId of [
      importedTrackLayerIds.hourTimes,
      importedTrackLayerIds.endpointTimes,
    ]) {
      expect(map.paintProperties.get(`${layerId}.text-opacity`)).toBe(0.4);
      expect(map.paintProperties.get(`${layerId}.icon-opacity`)).toBe(0.4);
    }
    controller.setLayerVisibility('imported-tracks', false);
    expect(map.visibility.get(importedTrackLayerIds.hourTimes)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.endpointTimes)).toBe('none');

    controller.setTrackTimeMarkers(false);
    expect(mapLayerStore.getState().trackTimeMarkers).toBe(false);
    await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
      trackTimeMarkers: false,
    });
  });

  it('pushes GeoJSON data only when it changed or the style recreated the source', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setImportedTrackGeometry([
      [
        [
          [44, 42],
          [44.1, 42.1],
        ],
      ],
    ]);
    controller.setPlannedLineGeometry(
      'route-plan',
      [
        {
          kind: 'routed',
          coordinates: [
            [44, 42],
            [44.2, 42.2],
          ],
        },
      ],
      [[44, 42]],
    );
    map.setDataSourceIds.splice(0);

    map.fire('styledata', {});
    map.fire('styledata', {});
    expect(map.setDataSourceIds).toEqual([]);

    // A style reload replaces the native source object with one holding stale data.
    const reloadedSource = map.sources.get(mapSourceIds.importedTrack);
    map.sources.set(mapSourceIds.importedTrack, {
      ...(reloadedSource as Record<string, unknown>),
      data: { type: 'Feature', properties: {}, geometry: null },
    });
    map.fire('styledata', {});
    expect(map.setDataSourceIds).toEqual([mapSourceIds.importedTrack]);
    expect(map.sources.get(mapSourceIds.importedTrack)).toHaveProperty(
      'data.geometry.coordinates',
      [
        [
          [44, 42],
          [44.1, 42.1],
        ],
      ],
    );

    map.removeSource(mapSourceIds.routePlan);
    map.fire('styledata', {});
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features.length',
      2,
    );
  });

  it('moves the elevation trace point without redundant pushes or layer moves', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    map.fire('styledata', {});
    map.setDataSourceIds.splice(0);
    map.moves.splice(0);

    controller.setImportedTrackTracePoint([44.5, 42.5]);
    controller.setImportedTrackTracePoint([44.5, 42.5]);
    expect(map.setDataSourceIds).toEqual([mapSourceIds.importedTrackTrace]);
    controller.setImportedTrackTracePoint([44.6, 42.6]);
    expect(map.setDataSourceIds).toHaveLength(2);
    expect(map.sources.get(mapSourceIds.importedTrackTrace)).toHaveProperty(
      'data.features.0.geometry.coordinates',
      [44.6, 42.6],
    );
    expect(map.moves).toEqual([]);
  });

  it('persists and logs slider opacity only when the change is committed', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const savePreferences = vi
      .spyOn(services.database, 'saveMapLayerPreferences')
      .mockResolvedValue(undefined);
    const log = vi.spyOn(services.logger, 'log');

    for (const opacity of [0.9, 0.7, 0.5]) {
      expect(controller.setImportedTrackOpacity(opacity, 'live')).toEqual({
        status: 'success',
      });
      controller.setOpenStreetMapOpacity(opacity, 'live');
      controller.setWeatherOpacity(opacity, 'live');
    }
    expect(map.paintProperties.get(`${importedTrackLayerIds.line}.line-opacity`)).toBe(
      0.5,
    );
    expect(mapLayerStore.getState()).toMatchObject({
      importedTrackOpacity: 0.5,
      openStreetMapOpacity: 0.5,
      weatherMap: { opacity: 0.5 },
    });
    expect(savePreferences).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalledWith(
      expect.objectContaining({ name: 'map.layer-group.opacity-changed' }),
    );

    controller.setImportedTrackOpacity(0.5, 'commit');
    expect(savePreferences).toHaveBeenCalledTimes(1);
    expect(savePreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ importedTrackOpacity: 0.5 }),
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'map.layer-group.opacity-changed',
        data: { category: 'imported-tracks', opacityPercent: 50 },
      }),
    );
  });
  it('renders routed sections solid, direct sections dashed, and numbered waypoints', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(
      controller.setPlannedLineGeometry(
        'route-plan',
        [
          {
            kind: 'direct',
            coordinates: [
              [44.64, 42.66],
              [44.641, 42.661],
            ],
          },
          {
            kind: 'routed',
            coordinates: [
              [44.641, 42.661],
              [44.649, 42.669],
            ],
          },
          {
            kind: 'direct',
            coordinates: [
              [44.649, 42.669],
              [44.65, 42.67],
            ],
          },
        ],
        [
          [44.64, 42.66],
          [44.65, 42.67],
        ],
      ),
    ).toEqual({ status: 'success' });
    const routePlanSource = map.sources.get(mapSourceIds.routePlan);
    expect(routePlanSource).toHaveProperty('data.features.0.properties.kind', 'direct');
    expect(routePlanSource).toHaveProperty('data.features.0.geometry.coordinates', [
      [44.64, 42.66],
      [44.641, 42.661],
    ]);
    expect(routePlanSource).toHaveProperty('data.features.1.properties.kind', 'routed');
    expect(routePlanSource).toHaveProperty('data.features.1.geometry.coordinates', [
      [44.641, 42.661],
      [44.649, 42.669],
    ]);
    expect(routePlanSource).toHaveProperty('data.features.2.properties.kind', 'direct');
    expect(routePlanSource).toHaveProperty('data.features.2.geometry.coordinates', [
      [44.649, 42.669],
      [44.65, 42.67],
    ]);
    expect(routePlanSource).toHaveProperty('data.features.3.properties', {
      kind: 'waypoint',
      number: '1',
    });
    expect(routePlanSource).toHaveProperty('data.features.4.properties', {
      kind: 'waypoint',
      number: '2',
    });
    expect(map.layers.get(routePlanLayerIds.routed)).toMatchObject({
      type: 'line',
      source: mapSourceIds.routePlan,
      filter: ['==', ['get', 'kind'], 'routed'],
      paint: { 'line-color': '#168BFF' },
    });
    expect(map.layers.get(routePlanLayerIds.direct)).toMatchObject({
      type: 'line',
      source: mapSourceIds.routePlan,
      filter: ['==', ['get', 'kind'], 'direct'],
      paint: { 'line-color': '#168BFF', 'line-dasharray': [2, 2] },
    });
    expect(map.layers.get(routePlanLayerIds.waypoints)).toMatchObject({
      type: 'circle',
      source: mapSourceIds.routePlan,
      filter: ['match', ['get', 'kind'], ['waypoint', 'anchor'], true, false],
    });
    expect(map.layers.get(routePlanLayerIds.waypointLabels)).toMatchObject({
      type: 'symbol',
      source: mapSourceIds.routePlan,
      filter: ['==', ['get', 'kind'], 'waypoint'],
      layout: { 'text-field': ['get', 'number'] },
    });

    controller.setPlannedLinePreview(
      'route-plan',
      [44.64, 42.66],
      [44.66, 42.68],
      '1.2 km',
    );
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features',
      expect.arrayContaining([
        expect.objectContaining({
          properties: { kind: 'preview' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [44.64, 42.66],
              [44.66, 42.68],
            ],
          },
        }),
        expect.objectContaining({
          properties: { kind: 'preview-label', distanceLabel: '1.2 km' },
          geometry: { type: 'Point', coordinates: [44.66, 42.68] },
        }),
      ]),
    );
    expect(map.layers.get(routePlanLayerIds.preview)).toMatchObject({
      filter: ['==', ['get', 'kind'], 'preview'],
      paint: { 'line-width': 2, 'line-dasharray': [2, 2] },
    });
    expect(map.layers.get(routePlanLayerIds.previewLabel)).toMatchObject({
      filter: ['==', ['get', 'kind'], 'preview-label'],
      layout: {
        'text-field': ['get', 'distanceLabel'],
        'text-anchor': 'top',
        'text-offset': [0, 1.6],
      },
    });
    controller.setPlannedLineGeometry(
      'route-plan',
      [],
      [
        [44.64, 42.66],
        [44.65, 42.67],
      ],
    );
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features',
      expect.arrayContaining([
        expect.objectContaining({ properties: { kind: 'preview' } }),
      ]),
    );
    controller.clearPlannedLinePreview('route-plan');
    expect(map.sources.get(mapSourceIds.routePlan)).not.toHaveProperty(
      'data.features.2.properties.kind',
      'preview',
    );

    map.sources.delete(mapSourceIds.routePlan);
    for (const layerId of Object.values(routePlanLayerIds)) {
      map.layers.delete(layerId);
    }
    map.fire('styledata', {});
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features',
      expect.arrayContaining([
        expect.objectContaining({ properties: { kind: 'waypoint', number: '1' } }),
      ]),
    );
    expect(map.layers.has(routePlanLayerIds.routed)).toBe(true);
    expect(map.layers.has(routePlanLayerIds.direct)).toBe(true);

    controller.clearPlannedLineGeometry('route-plan');
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty('data.features', []);
  });

  it('keeps the ruler overlay independent from an open route plan', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const routeLine = {
      kind: 'direct',
      coordinates: [
        [44.64, 42.66],
        [44.65, 42.67],
      ],
    } as const;
    const rulerLine = {
      kind: 'direct',
      coordinates: [
        [44.7, 42.7],
        [44.71, 42.71],
        [44.72, 42.7],
      ],
    } as const;
    controller.setPlannedLineGeometry('route-plan', [routeLine], routeLine.coordinates);

    controller.setPlannedLineGeometry(
      'measurement',
      [rulerLine],
      rulerLine.coordinates,
    );
    controller.setPlannedLinePreview(
      'measurement',
      [44.72, 42.7],
      [44.73, 42.7],
      '820 m',
    );

    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features.length',
      3,
    );
    expect(map.sources.get(mapSourceIds.measurement)).toHaveProperty(
      'data.features',
      expect.arrayContaining([
        expect.objectContaining({ properties: { kind: 'waypoint', number: '3' } }),
        expect.objectContaining({
          properties: { kind: 'preview-label', distanceLabel: '820 m' },
        }),
      ]),
    );
    expect(map.layers.get(measurementLayerIds.direct)).toMatchObject({
      source: mapSourceIds.measurement,
      paint: { 'line-color': '#168BFF' },
    });
    expect(map.layers.get(measurementLayerIds.waypoints)).toMatchObject({
      source: mapSourceIds.measurement,
      paint: { 'circle-color': '#168BFF' },
    });

    controller.clearPlannedLineGeometry('measurement');
    expect(map.sources.get(mapSourceIds.measurement)).toHaveProperty(
      'data.features',
      [],
    );
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features.length',
      3,
    );
  });

  it('draws saved-track anchors as one unlabelled dot feature', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const anchors = [
      [44.64, 42.66],
      [44.645, 42.665],
      [44.65, 42.67],
    ] as const;

    expect(
      controller.setPlannedLineGeometry(
        'route-plan',
        [{ kind: 'direct', coordinates: anchors }],
        anchors,
        'dots',
      ),
    ).toEqual({ status: 'success' });
    const routePlanSource = map.sources.get(mapSourceIds.routePlan);
    expect(routePlanSource).toHaveProperty('data.features.length', 2);
    expect(routePlanSource).toHaveProperty('data.features.1', {
      type: 'Feature',
      properties: { kind: 'anchor' },
      geometry: { type: 'MultiPoint', coordinates: anchors },
    });
    expect(JSON.stringify(routePlanSource)).not.toContain('"number"');
    // The label layer only matches numbered waypoints, so dots never get numbers.
    expect(map.layers.get(routePlanLayerIds.waypointLabels)).toMatchObject({
      filter: ['==', ['get', 'kind'], 'waypoint'],
    });
    expect(map.layers.get(routePlanLayerIds.waypoints)).toMatchObject({
      paint: {
        'circle-radius': ['match', ['get', 'kind'], 'anchor', 4.5, 10],
        'circle-color': '#168BFF',
      },
    });

    controller.setPlannedLinePreview('route-plan', anchors[2], [44.66, 42.68], '1 km');
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features.1.properties.kind',
      'anchor',
    );
    controller.setPlannedLineGeometry('route-plan', [], anchors);
    expect(map.sources.get(mapSourceIds.routePlan)).toHaveProperty(
      'data.features.0.properties',
      { kind: 'waypoint', number: '1' },
    );
  });

  it('highlights selected track points above tracks and route plans and clears them', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setImportedTrackGeometry([
      [
        [
          [44, 42],
          [44.1, 42.1],
          [44.2, 42.2],
        ],
      ],
    ]);
    const selection = {
      lines: [
        [
          [44, 42],
          [44.1, 42.1],
        ],
        [[44.2, 42.2]],
      ],
      points: [
        [44, 42],
        [44.1, 42.1],
      ],
    } as const;
    controller.setTrackPointSelection(selection);
    // Route-plan layers created after the selection must still draw below it.
    controller.setPlannedLineGeometry(
      'route-plan',
      [
        {
          kind: 'routed',
          coordinates: [
            [44, 42],
            [44.2, 42.2],
          ],
        },
      ],
      [
        [44, 42],
        [44.2, 42.2],
      ],
      'dots',
    );
    controller.setPlannedLineGeometry(
      'measurement',
      [],
      [
        [44.3, 42.3],
        [44.4, 42.4],
      ],
    );

    expect(map.sources.get(mapSourceIds.trackPointSelection)).toHaveProperty(
      'data.features',
      [
        {
          type: 'Feature',
          properties: { kind: 'line' },
          geometry: { type: 'MultiLineString', coordinates: [selection.lines[0]] },
        },
        {
          type: 'Feature',
          properties: { kind: 'points' },
          geometry: { type: 'MultiPoint', coordinates: selection.points },
        },
      ],
    );
    expect(map.layers.get(trackPointSelectionLayerIds.line)).toMatchObject({
      type: 'line',
      filter: ['==', ['get', 'kind'], 'line'],
      paint: { 'line-color': mapVisualPalette.userGeometry.gpxTrackHighlight },
    });
    expect(map.layers.get(trackPointSelectionLayerIds.points)).toMatchObject({
      type: 'circle',
      filter: ['==', ['get', 'kind'], 'points'],
      paint: { 'circle-color': mapVisualPalette.userGeometry.gpxTrackHighlight },
    });

    const expectSelectionOnTop = () => {
      const order = map.getLayersOrder();
      const lineIndex = order.indexOf(trackPointSelectionLayerIds.line);
      const pointsIndex = order.indexOf(trackPointSelectionLayerIds.points);
      for (const layerId of [
        importedTrackLayerIds.casing,
        importedTrackLayerIds.line,
        importedTrackLayerIds.highlight,
        routePlanLayerIds.routed,
        routePlanLayerIds.direct,
        measurementLayerIds.direct,
      ]) {
        expect(order.indexOf(layerId)).toBeGreaterThanOrEqual(0);
        expect(order.indexOf(layerId)).toBeLessThan(lineIndex);
      }
      // Lines stay below the first basemap icons for the 3D terrain draping batch.
      expect(lineIndex).toBeLessThan(order.indexOf(mapLayerIds.fords));
      for (const layerId of [
        importedTrackLayerIds.endpoints,
        routePlanLayerIds.waypoints,
        routePlanLayerIds.waypointLabels,
        measurementLayerIds.waypoints,
        measurementLayerIds.waypointLabels,
      ]) {
        expect(order.indexOf(layerId)).toBeLessThan(pointsIndex);
      }
    };
    expectSelectionOnTop();
    map.fire('styledata', {});
    expectSelectionOnTop();
    map.moves.splice(0);
    map.fire('styledata', {});
    expect(map.moves).toEqual([]);

    map.setDataSourceIds.splice(0);
    controller.setTrackPointSelection({
      lines: selection.lines.map((line) => [...line]),
      points: [...selection.points],
    });
    expect(map.setDataSourceIds).toEqual([]);
    controller.setTrackPointSelection({ lines: [], points: [[44.2, 42.2]] });
    expect(map.setDataSourceIds).toEqual([mapSourceIds.trackPointSelection]);
    expect(map.moves).toEqual([]);
    expect(map.sources.get(mapSourceIds.trackPointSelection)).toHaveProperty(
      'data.features.1.geometry.coordinates',
      [[44.2, 42.2]],
    );

    controller.setTrackPointSelection(null);
    expect(map.sources.get(mapSourceIds.trackPointSelection)).toHaveProperty(
      'data.features',
      [],
    );
    expect(map.setDataSourceIds).toEqual([
      mapSourceIds.trackPointSelection,
      mapSourceIds.trackPointSelection,
    ]);
  });

  it('draws route search arcs per side below the route plan and removes them', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(
      controller.setRouteSearchTrace({
        forward: [
          [
            [44, 42],
            [200, 42],
          ],
        ],
        backward: [],
      }),
    ).toMatchObject({ status: 'failed' });
    expect(map.sources.has(mapSourceIds.routeSearch)).toBe(false);

    controller.setRouteSearchTrace({
      forward: [
        [
          [44.64, 42.66],
          [44.641, 42.661],
        ],
        [
          [44.641, 42.661],
          [44.642, 42.661],
        ],
      ],
      backward: [
        [
          [44.65, 42.67],
          [44.649, 42.669],
        ],
      ],
    });
    expect(map.sources.get(mapSourceIds.routeSearch)).toHaveProperty('data.features', [
      {
        type: 'Feature',
        properties: { side: 'forward' },
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [
              [44.64, 42.66],
              [44.641, 42.661],
            ],
            [
              [44.641, 42.661],
              [44.642, 42.661],
            ],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { side: 'backward' },
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [
              [44.65, 42.67],
              [44.649, 42.669],
            ],
          ],
        },
      },
    ]);
    const layerOrder = map.getLayersOrder();
    expect(layerOrder.indexOf(routeSearchLayerIds.arcs)).toBeLessThan(
      layerOrder.indexOf(routePlanLayerIds.routed),
    );

    map.sources.delete(mapSourceIds.routeSearch);
    map.layers.delete(routeSearchLayerIds.arcs);
    map.fire('styledata', {});
    expect(map.sources.get(mapSourceIds.routeSearch)).toHaveProperty(
      'data.features.length',
      2,
    );
    expect(map.layers.has(routeSearchLayerIds.arcs)).toBe(true);

    controller.setRouteSearchTrace(null);
    expect(map.sources.has(mapSourceIds.routeSearch)).toBe(false);
    expect(map.layers.has(routeSearchLayerIds.arcs)).toBe(false);
  });

  it('draws track and viewport border zones as a tint with a dashed edge below borders and tracks', async () => {
    const { controller, services } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setImportedTrackGeometry([
      [
        [
          [44, 42],
          [44.1, 42.1],
        ],
      ],
    ]);
    const zones = (country: string, count: number): BorderZoneCollection => ({
      type: 'FeatureCollection',
      features: Array.from({ length: count }, () => ({
        type: 'Feature' as const,
        properties: { country },
        geometry: {
          type: 'Polygon' as const,
          coordinates: [
            [
              [44, 42],
              [44.1, 42],
              [44.1, 42.1],
              [44, 42],
            ],
          ],
        },
      })),
    });

    controller.setBorderZones('track', zones('GEO', 2));
    controller.setBorderZones('viewport', zones('ARM', 1));
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });

    expect(map.sources.get(mapSourceIds.borderZones)).toHaveProperty(
      'data.features.length',
      3,
    );
    expect(map.layers.get(borderZoneLayerIds.fill)).toMatchObject({
      type: 'fill',
      paint: { 'fill-color': mapVisualPalette.borderZone.color },
    });
    const edge = map.layers.get(borderZoneLayerIds.edge);
    expect(edge?.type).toBe('line');
    expect(edge?.paint).toHaveProperty('line-dasharray');
    expect(map.layers.get(borderZoneLayerIds.edgeHalo)).toMatchObject({
      type: 'line',
      paint: { 'line-color': mapVisualPalette.borderZone.halo },
    });
    const layerOrder = map.getLayersOrder();
    const zoneIndex = layerOrder.indexOf(borderZoneLayerIds.fill);
    // The continuous halo sits under the dashed edge, both below the basemap borders.
    expect(layerOrder.slice(zoneIndex - 1, zoneIndex + 4)).toEqual([
      terrainOverlayLayerIds.sunShadow,
      borderZoneLayerIds.fill,
      borderZoneLayerIds.edgeHalo,
      borderZoneLayerIds.edge,
      mapLayerIds.boundaries,
    ]);
    const trackLayerIds = Object.values(importedTrackLayerIds).filter((id) =>
      map.layers.has(id),
    );
    expect(trackLayerIds).not.toHaveLength(0);
    for (const trackLayerId of trackLayerIds) {
      expect(layerOrder.indexOf(trackLayerId)).toBeGreaterThan(zoneIndex);
    }

    controller.setBorderZones('track', null);
    expect(map.sources.get(mapSourceIds.borderZones)).toHaveProperty(
      'data.features.length',
      1,
    );
    controller.setBorderZones('viewport', null);
    expect(map.sources.has(mapSourceIds.borderZones)).toBe(false);

    for (const layerId of Object.values(borderZoneLayerIds)) {
      expect(map.layers.has(layerId)).toBe(false);
    }
    expectReliefShadowContourStack(map);

    controller.setBorderZones('viewport', zones('ARM', 1));
    const movesBefore = map.moves.length;
    map.fire('styledata', {});
    expect(map.moves.slice(movesBefore).map(({ id }) => id)).not.toContain(
      terrainOverlayLayerIds.sunShadow,
    );
    const restoredOrder = map.getLayersOrder();
    expect(restoredOrder.indexOf(borderZoneLayerIds.fill)).toBe(
      restoredOrder.indexOf(terrainOverlayLayerIds.sunShadow) + 1,
    );

    controller.setBorderZonesEnabled(false);
    await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
      borderZones: false,
    });
  });

  it('draws the main map content in a track video window as the main map does', async () => {
    vi.spyOn(markerCatalog, 'createMarkerIconImage').mockResolvedValue(
      {} as HTMLImageElement,
    );
    const main = createTestServices().mapLayers;
    if (main === null) return;
    const mainMap = new FakeLayerMap();
    main.attach(mainMap as unknown as MapLibreMap);
    main.setImportedTrackGeometry([
      [
        [
          [44, 42],
          [44.1, 42.1],
        ],
      ],
    ]);
    main.setImportedTrackTimeLabels([
      { placement: 'hour', coordinate: [44.05, 42.05], time: '10:00' },
    ]);
    main.setImportedTrackHighlight([
      {
        color: '#D6A100',
        coordinates: [
          [44, 42],
          [44.1, 42.1],
        ],
      },
    ]);
    main.setSavedMarkers([
      {
        schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
        id: 'alpha',
        name: 'Alpha',
        normalizedName: 'alpha',
        coordinate: [44.8, 41.7],
        elevationMeters: null,
        iconKey: 'place',
        colorKey: 'blue',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
      },
    ]);
    main.setTrackMarkers([{ id: 'summit', name: 'Summit', coordinate: [44.6, 41.5] }]);
    main.setBorderZones('viewport', {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { country: 'ARM' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [44, 42],
                [44.1, 42],
                [44.1, 42.1],
                [44, 42],
              ],
            ],
          },
        },
      ],
    });
    main.setLayerVisibility('google-satellite', true);
    // Slider drags that were never released are drawn but not stored.
    main.setOpenStreetMapOpacity(0.4, 'live');
    main.setImportedTrackOpacity(0.6, 'live');
    const content = structuredClone(main.createTrackVideoMapContent());
    expect(content.sentinel).toBeNull();

    // The window is another page with its own store.
    resetMapLayerStore();
    const recorder = createTestServices().mapLayers;
    if (recorder === null) return;
    await recorder.restorePersistedState();
    recorder.showTrackVideoMapContent(content);
    const recorderMap = new FakeLayerMap();
    recorder.attach(recorderMap as unknown as MapLibreMap);

    const drawnSourceIds = [
      mapSourceIds.importedTrack,
      mapSourceIds.importedTrackEndpoints,
      mapSourceIds.importedTrackTimeLabels,
      mapSourceIds.importedTrackHighlight,
      mapSourceIds.savedMarkers,
      mapSourceIds.borderZones,
    ];
    const sourceData = (map: FakeLayerMap, sourceId: string): unknown =>
      (map.sources.get(sourceId) as { readonly data?: unknown } | undefined)?.data;
    await waitFor(() => {
      for (const sourceId of drawnSourceIds) {
        expect(sourceData(mainMap, sourceId)).toBeDefined();
        expect(sourceData(recorderMap, sourceId)).toEqual(
          sourceData(mainMap, sourceId),
        );
      }
    });
    expect(recorderMap.visibility.get(satelliteBasemapLayerIds.imagery)).toBe(
      'visible',
    );
    expect(mapLayerStore.getState()).toMatchObject({
      visibility: { 'google-satellite': true, 'satellite-imagery': false },
      openStreetMapOpacity: 0.4,
      importedTrackOpacity: 0.6,
    });
  });

  it('hands a visible Sentinel scene to a track video window, even one still loading, and keeps a hidden one hidden', async () => {
    const controller = createTestServices().mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const applied = scene('video-scene');
    await controller.applyScene(applied, new AbortController().signal);

    expect(controller.createTrackVideoMapContent().sentinel).toEqual({
      kind: 'scene',
      scene: applied,
    });
    controller.setLayerVisibility('satellite-imagery', false);
    expect(controller.createTrackVideoMapContent().sentinel).toBeNull();

    map.sourceLoaded = false;
    const loading = scene('loading-scene');
    const stop = new AbortController();
    const application = controller.applyScene(loading, stop.signal);
    await vi.waitFor(() => {
      expect(controller.createTrackVideoMapContent().sentinel).toEqual({
        kind: 'scene',
        scene: loading,
      });
    });
    stop.abort();
    await application;
  });

  it('applies the main map mosaic in a track video window', async () => {
    const main = createTestServices().mapLayers;
    if (main === null) return;
    main.attach(new FakeLayerMap() as unknown as MapLibreMap);
    const scenes = [
      scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z'),
      scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z'),
    ];
    main.beginMosaic('2026-07-20', mosaicViewport);
    await main.applyMosaic(
      scenes,
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    const { sentinel } = structuredClone(main.createTrackVideoMapContent());
    expect(sentinel).toEqual({
      kind: 'mosaic',
      scenes,
      viewport: mosaicViewport,
      selectedDate: '2026-07-20',
    });

    resetMapLayerStore();
    const recorder = createTestServices().mapLayers;
    if (recorder === null) return;
    const recorderMap = new FakeLayerMap();
    recorder.attach(recorderMap as unknown as MapLibreMap);
    await expect(
      recorder.applyTrackVideoSentinel(sentinel, new AbortController().signal),
    ).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'ready',
      selectedDate: '2026-07-20',
      sceneKeys: ['sentinel-2-l2a:newest', 'sentinel-2-l2a:older'],
    });
    expect(recorderMap.sources.has(`${sentinelMosaicIdPrefixes.source}1`)).toBe(true);
  });

  it('draws Street View coverage above roads but below route plans and tracks, also after a style reload', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setImportedTrackGeometry([
      [
        [
          [44, 42],
          [44.1, 42.1],
        ],
      ],
    ]);
    controller.setPlannedLineGeometry(
      'route-plan',
      [
        {
          kind: 'direct',
          coordinates: [
            [44.2, 42.2],
            [44.3, 42.3],
          ],
        },
      ],
      [
        [44.2, 42.2],
        [44.3, 42.3],
      ],
    );
    const expectCoverageBelowUserLines = () => {
      const layerOrder = map.getLayersOrder();
      const coverageIndex = layerOrder.indexOf(streetViewLayerIds.coverage);
      expect(coverageIndex).toBeGreaterThan(layerOrder.indexOf(mapLayerIds.roads));
      const routePlanLines = Object.values(routePlanLayerIds).filter((id) =>
        map.layers.has(id),
      );
      expect(routePlanLines).not.toHaveLength(0);
      for (const userLineId of [...routePlanLines, importedTrackLayerIds.casing]) {
        expect(layerOrder.indexOf(userLineId)).toBeGreaterThan(coverageIndex);
      }
    };

    controller.setStreetViewCoverageVisible(true);

    expect(map.sources.get(mapSourceIds.streetViewCoverage)).toMatchObject({
      type: 'raster',
      tiles: [streetViewCoverageTileUrl],
      maxzoom: 19,
    });
    expectCoverageBelowUserLines();

    map.layers.delete(streetViewLayerIds.coverage);
    map.sources.delete(mapSourceIds.streetViewCoverage);
    map.fire('styledata', {});
    expectCoverageBelowUserLines();

    controller.setStreetViewCoverageVisible(false);
    expect(map.layers.has(streetViewLayerIds.coverage)).toBe(false);
    expect(map.sources.has(mapSourceIds.streetViewCoverage)).toBe(false);
  });

  it('renders and gates a multicolor imported-track grade zebra', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    const zebra = [
      {
        color: '#D6A100',
        coordinates: [
          [44.2, 42.2],
          [44.3, 42.3],
        ] as const,
      },
      {
        color: '#0F766E',
        coordinates: [
          [44.3, 42.3],
          [44.4, 42.4],
        ] as const,
      },
    ];
    controller.setImportedTrackHighlight(zebra);

    expect(map.sources.get('imported-track-highlight')).toHaveProperty(
      'data.features',
      [
        {
          type: 'Feature',
          properties: { color: '#D6A100' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [44.2, 42.2],
              [44.3, 42.3],
            ],
          },
        },
        {
          type: 'Feature',
          properties: { color: '#0F766E' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [44.3, 42.3],
              [44.4, 42.4],
            ],
          },
        },
      ],
    );
    expect(map.layers.get(importedTrackLayerIds.highlight)).toMatchObject({
      type: 'line',
      source: 'imported-track-highlight',
      paint: { 'line-color': ['get', 'color'] },
    });
    expect(controller.setLayerVisibility('imported-tracks', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(importedTrackLayerIds.casing)).toBe('visible');
    expect(map.visibility.get(importedTrackLayerIds.line)).toBe('visible');
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('visible');
    expect(map.visibility.get(importedTrackLayerIds.trace)).toBe('visible');

    expect(controller.setLayerVisibility('track-elevation-gradient', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(importedTrackLayerIds.casing)).toBe('visible');
    expect(map.visibility.get(importedTrackLayerIds.line)).toBe('visible');
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.trace)).toBe('visible');

    expect(controller.setLayerVisibility('track-elevation-gradient', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('visible');

    expect(controller.setLayerVisibility('imported-tracks', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(importedTrackLayerIds.casing)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.line)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('none');
    expect(map.visibility.get(importedTrackLayerIds.trace)).toBe('none');

    expect(controller.setLayerVisibility('track-elevation-gradient', false)).toEqual({
      status: 'success',
    });
    expect(controller.setLayerVisibility('track-elevation-gradient', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('none');

    expect(controller.setLayerVisibility('imported-tracks', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('visible');
    controller.attach(map as unknown as MapLibreMap);
    expect(map.visibility.get(importedTrackLayerIds.highlight)).toBe('visible');
    await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
      visibility: {
        'imported-tracks': true,
        'track-elevation-gradient': true,
      },
    });
    const paintUpdateCount = map.paintUpdateCount;
    controller.setImportedTrackHighlight(zebra);
    expect(map.paintUpdateCount).toBe(paintUpdateCount);

    controller.setImportedTrackHighlight(null);
    expect(map.sources.get('imported-track-highlight')).toHaveProperty(
      'data.features',
      [],
    );
  });

  it('fades focus in, across segments, and out frame by frame', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setImportedTrackGeometry([
      [
        [
          [44.2, 42.2],
          [44.3, 42.3],
          [44.4, 42.4],
        ],
      ],
    ]);
    controller.setImportedTrackOpacity(0.8);
    const climb = {
      color: '#D6A100',
      coordinates: [
        [44.3, 42.3],
        [44.4, 42.4],
      ] as const,
    };
    const descent = {
      color: '#0F766E',
      coordinates: [
        [44.2, 42.2],
        [44.3, 42.3],
      ] as const,
    };
    const opacityOf = (layerId: string) =>
      map.paintProperties.get(`${layerId}.line-opacity`);
    const track = () => opacityOf(importedTrackLayerIds.line);
    const slotA = () => opacityOf(importedTrackLayerIds.focusLineA);
    const slotB = () => opacityOf(importedTrackLayerIds.focusLineB);

    controller.setImportedTrackFocus([climb]);

    expect(map.sources.get(mapSourceIds.importedTrackFocusA)).toHaveProperty(
      'data.features.0.properties.color',
      '#D6A100',
    );
    expect(track()).toBe(0.8);
    vi.advanceTimersByTime(150);
    // Halfway through the fade the track is partly dimmed and the segment partly shown.
    expect(track()).toBeLessThan(0.8);
    expect(track()).toBeGreaterThan(0.12);
    expect(slotA()).toBeGreaterThan(0);
    expect(slotA()).toBeLessThan(0.8);
    vi.advanceTimersByTime(300);
    expect(track()).toBeCloseTo(0.12);
    expect(slotA()).toBe(0.8);
    expect(
      map.paintProperties.get(`${importedTrackLayerIds.endpoints}.icon-opacity`),
    ).toBe(0.8);

    controller.setImportedTrackFocus([descent]);
    vi.advanceTimersByTime(150);
    // A cross-fade keeps the track dimmed while one segment replaces the other.
    expect(map.sources.get(mapSourceIds.importedTrackFocusB)).toHaveProperty(
      'data.features.0.properties.color',
      '#0F766E',
    );
    expect(track()).toBeCloseTo(0.12);
    expect(slotA()).toBeGreaterThan(0);
    expect(slotB()).toBeGreaterThan(0);
    expect((slotA() as number) + (slotB() as number)).toBeCloseTo(0.8);
    vi.advanceTimersByTime(300);
    expect(slotA()).toBe(0);
    expect(slotB()).toBe(0.8);

    controller.setImportedTrackFocus(null);
    vi.advanceTimersByTime(450);
    expect(track()).toBe(0.8);
    expect(slotB()).toBe(0);

    controller.setImportedTrackFocus([climb]);
    vi.advanceTimersByTime(450);
    controller.setImportedTrackGeometry([
      [
        [
          [45, 43],
          [45.1, 43.1],
        ],
      ],
    ]);

    // A newly drawn track drops the previous track's focus at once.
    expect(track()).toBe(0.8);
    expect(slotA()).toBe(0);
    expect(slotB()).toBe(0);
    vi.useRealTimers();
  });

  it('moves and clears the imported-track trace point', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    controller.setImportedTrackTracePoint([44.5, 42.5]);

    expect(map.sources.get('imported-track-trace')).toHaveProperty(
      'data.features.0.geometry.coordinates',
      [44.5, 42.5],
    );
    expect(map.layers.get(importedTrackLayerIds.trace)).toMatchObject({
      type: 'circle',
      source: 'imported-track-trace',
    });

    controller.setImportedTrackTracePoint(null);
    expect(map.sources.get('imported-track-trace')).toHaveProperty('data.features', []);
  });

  it('applies one opacity preference to every map reference layer over satellite imagery', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(controller.setOpenStreetMapOpacity(0.5)).toEqual({ status: 'success' });
    expect(map.paintProperties.get(`${mapLayerIds.roads}.line-opacity`)).toBe(0.86);

    await controller.applyScene(scene('opacity-scene'), new AbortController().signal);

    // Over imagery, visible fills and lines draw features opaque and take the mode opacity
    // times the overlay opacity as layer opacity, so overlapping features do not darken.
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(0);
    expect(map.paintProperties.get(`${mapLayerIds.water}.fill-opacity`)).toBe(0);
    const expectedLayerOpacity: readonly (readonly [string, string, number])[] = [
      [mapLayerIds.restrictedAreas, 'line', 0.4],
      [mapLayerIds.waterways, 'line', 0.5],
      [mapLayerIds.waterOutlines, 'line', 0.5],
      [mapLayerIds.intermittentWaterOutlines, 'line', 0.5],
      [mapLayerIds.boundaries, 'line', 0.35],
      [mapLayerIds.roads, 'line', 0.48],
      [mapLayerIds.hikingPathDetails, 'line', 0.48],
      [mapLayerIds.hikingBridleways, 'line', 0.48],
      [mapLayerIds.cliffs, 'line', 0.5],
      [terrainOverlayLayerIds.contourMinor, 'line', 0.36],
      [terrainOverlayLayerIds.contourIndex, 'line', 0.45],
      [mapLayerIds.protectedAreas, 'fill', 0.25],
    ];
    for (const [layerId, type, opacity] of expectedLayerOpacity) {
      expect(map.paintProperties.get(`${layerId}.${type}-layer-opacity`)).toBe(opacity);
      if (layerId !== mapLayerIds.cliffs) {
        expect(map.paintProperties.get(`${layerId}.${type}-opacity`)).toBe(1);
      }
    }
    expect(map.paintProperties.get(`${mapLayerIds.hikingPois}.icon-opacity`)).toBe(0.5);
    expect(map.paintProperties.get(`${mapLayerIds.mountainPasses}.icon-opacity`)).toBe(
      0.5,
    );
    expect(map.paintProperties.get(`${mapLayerIds.waterLabels}.text-opacity`)).toBe(
      0.5,
    );
    expect(map.paintProperties.get(`${mapLayerIds.riverLabels}.text-opacity`)).toBe(
      0.5,
    );
    expect(map.paintProperties.get(`${mapLayerIds.placeLabels}.text-opacity`)).toBe(
      0.5,
    );
    expect(
      map.paintProperties.get(`${terrainOverlayLayerIds.contourLabels}.text-opacity`),
    ).toBe(0.5);
    expect(mapLayerStore.getState().openStreetMapOpacity).toBe(0.5);
    await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
      openStreetMapOpacity: 0.5,
    });
  });

  it('creates one relief layer and deterministically orders it around satellite imagery', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();

    controller.attach(map as unknown as MapLibreMap);
    controller.attach(map as unknown as MapLibreMap);

    expect(map.sources.has('terrain-dem')).toBe(true);
    expect(map.layers.has('terrain-relief-shade')).toBe(true);
    expect(
      [...map.layers.keys()].filter((id) => id === 'terrain-relief-shade'),
    ).toHaveLength(1);

    await controller.applyScene(scene('scene-relief-a'), new AbortController().signal);
    const visibleOrder = [...map.layers.keys()];
    expect(visibleOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      visibleOrder.indexOf(sentinelMapLayerIds.rasterA),
    );

    expect(controller.setLayerVisibility('satellite-imagery', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(sentinelMapLayerIds.rasterA)).toBe('none');
    const hiddenOrder = [...map.layers.keys()];
    for (const basemapLayerId of [
      mapLayerIds.landcover,
      mapLayerIds.glacierAreas,
      mapLayerIds.landuse,
    ]) {
      expect(hiddenOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeGreaterThan(
        hiddenOrder.indexOf(basemapLayerId),
      );
    }
    expect(
      hiddenOrder[hiddenOrder.indexOf(terrainOverlayLayerIds.reliefShade) + 1],
    ).toBe(terrainOverlayLayerIds.contourMinor);

    expect(controller.setLayerVisibility('satellite-imagery', true)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(sentinelMapLayerIds.rasterA)).toBe('visible');
    const restoredOrder = [...map.layers.keys()];
    expect(restoredOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      restoredOrder.indexOf(sentinelMapLayerIds.rasterA),
    );

    expect(controller.setLayerVisibility('satellite-imagery', false)).toEqual({
      status: 'success',
    });
    await controller.applyScene(scene('scene-relief-b'), new AbortController().signal);
    expect(map.layers.get(sentinelMapLayerIds.rasterA)).toMatchObject({
      layout: { visibility: 'visible' },
    });
    expect(mapLayerStore.getState()).toMatchObject({
      appliedImagery: {
        status: 'ready',
        sceneId: 'scene-relief-b',
        visible: true,
      },
      visibility: { 'satellite-imagery': true },
    });
    const replacementOrder = [...map.layers.keys()];
    expect(replacementOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      replacementOrder.indexOf(sentinelMapLayerIds.rasterA),
    );

    expect(
      controller.setTerrainOverlayPreferences({
        contourIntervalMeters: 50,
        shadeAboveSatellite: true,
        demTileSize: 512,
      }),
    ).toEqual({ status: 'success' });
    const aboveOrder = [...map.layers.keys()];
    expect(aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeGreaterThan(
      aboveOrder.indexOf(sentinelMapLayerIds.rasterA),
    );
    expect(aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      aboveOrder.indexOf(mapLayerIds.boundaries),
    );
    expect(aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeGreaterThan(
      aboveOrder.indexOf(mapLayerIds.landcover),
    );
    expect(mapLayerStore.getState().terrainOverlays).toMatchObject({
      initialized: true,
      preferences: { shadeAboveSatellite: true },
    });
  });

  it('adds sun shadows over lakes, contours, and buildings and redraws them only per minute', async () => {
    const { controller, services } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });

    const minute = Math.floor(shadowInstantMs / 60_000);
    const source = map.sources.get(mapSourceIds.terrainSunShadow) as {
      readonly tiles: readonly string[];
      readonly setTiles: (tiles: string[]) => void;
    };
    expect(source.tiles).toEqual([`terrain-shadow://${String(minute)}/{z}/{x}/{y}`]);
    expectReliefShadowContourStack(map);
    expect(mapLayerStore.getState().sunShadow).toEqual({
      enabled: true,
      instantMs: minute * 60_000,
      availability: 'available',
      playback: { status: 'idle' },
      noticePending: false,
      startTime: defaultSunShadowStartTime,
    });
    const setTiles = vi.spyOn(source, 'setTiles');
    const movesBefore = map.moves.length;

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs + 20_000 });
    for (let index = 0; index < 3; index += 1) map.fire('styledata', {});
    expect(setTiles).not.toHaveBeenCalled();
    expect(map.moves).toHaveLength(movesBefore);

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs + 600_000 });
    expect(setTiles).toHaveBeenCalledExactlyOnceWith([
      `terrain-shadow://${String(minute + 10)}/{z}/{x}/{y}`,
    ]);
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        reliefShadingStyle: 'sun-shadows',
      });
    });

    controller.setSunShadow({ enabled: false, instantMs: shadowInstantMs + 600_000 });
    expect(map.layers.has(terrainOverlayLayerIds.sunShadow)).toBe(false);
    expect(map.sources.has(mapSourceIds.terrainSunShadow)).toBe(false);
    const order = [...map.layers.keys()];
    expect(order[order.indexOf(terrainOverlayLayerIds.reliefShade) + 1]).toBe(
      terrainOverlayLayerIds.contourMinor,
    );
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        reliefShadingStyle: 'hillshade',
      });
    });
  });

  it('starts a session three hours after sunrise of today at the map center', () => {
    vi.useFakeTimers();
    // 14:20 in Tbilisi (UTC+4): the user's clock no longer picks the instant.
    vi.setSystemTime(Date.UTC(2026, 6, 1, 10, 20));
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();

    controller.attach(map as unknown as MapLibreMap);

    const window = daylightWindow(
      Date.UTC(2026, 6, 1, 10, 20),
      { latitude: 42.71, longitude: 43.14 },
      'Asia/Tbilisi',
    );
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(
      Math.floor(((window?.sunriseMs ?? 0) + 3 * 60 * 60_000) / 60_000) * 60_000,
    );
    // A time the user picks afterwards is never replaced, only kept within the range.
    const userEveningMs = Date.UTC(2026, 6, 1, 17, 0);
    controller.setSunShadow({ enabled: true, instantMs: userEveningMs });
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(userEveningMs);
    controller.dispose();
  });

  it('opens a hike date moved in before the map on that day’s start time', () => {
    vi.useFakeTimers();
    // A reload at 21:30 in Tbilisi (UTC+4) with a track whose hike date is three days on.
    vi.setSystemTime(Date.UTC(2026, 11, 2, 17, 30));
    const { controller } = createSunShadowController();
    const hikeDayEveningMs = Date.UTC(2026, 11, 5, 17, 30);

    controller.setSunShadow({ enabled: true, instantMs: hikeDayEveningMs });
    controller.attach(new FakeLayerMap() as unknown as MapLibreMap);

    const window = daylightWindow(
      hikeDayEveningMs,
      { latitude: 42.71, longitude: 43.14 },
      'Asia/Tbilisi',
    );
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(
      Math.floor(((window?.sunriseMs ?? 0) + 3 * 60 * 60_000) / 60_000) * 60_000,
    );
    controller.dispose();
  });

  it('moves the shown instant to a new start time and opens later sessions there', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 6, 1, 10, 20));
    const place = { latitude: 42.71, longitude: 43.14 };
    const window = daylightWindow(Date.UTC(2026, 6, 1, 10, 20), place, 'Asia/Tbilisi');
    const sunsetStart =
      Math.floor(((window?.sunsetMs ?? 0) - 60 * 60_000) / 60_000) * 60_000;
    const first = createSunShadowController();
    first.controller.attach(new FakeLayerMap() as unknown as MapLibreMap);

    first.controller.setSunShadowStartTime({ anchor: 'sunset', offsetMinutes: -60 });

    expect(mapLayerStore.getState().sunShadow).toMatchObject({
      instantMs: sunsetStart,
      startTime: { anchor: 'sunset', offsetMinutes: -60 },
    });
    await vi.waitFor(async () => {
      await expect(
        first.services.database.loadMapLayerPreferences(),
      ).resolves.toMatchObject({
        sunShadowStartTime: { anchor: 'sunset', offsetMinutes: -60 },
      });
    });
    first.controller.dispose();

    // A reload whose map opened before the stored preferences finished loading.
    resetMapLayerStore();
    const reload = createSunShadowController();
    await reload.services.database.saveMapLayerPreferences(
      await first.services.database.loadMapLayerPreferences(),
    );
    reload.controller.attach(new FakeLayerMap() as unknown as MapLibreMap);
    await reload.controller.restorePersistedState();
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(sunsetStart);
    reload.controller.dispose();
  });

  it('moves a night instant to two hours after sunset at the map center', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    // 23:30 in Tbilisi (UTC+4).
    const nightMs = Date.UTC(2026, 6, 1, 19, 30);
    const window = daylightWindow(
      nightMs,
      { latitude: 42.71, longitude: 43.14 },
      'Asia/Tbilisi',
    );

    controller.setSunShadow({ enabled: true, instantMs: nightMs });

    const lastMinuteMs =
      Math.floor((window?.sunsetMs ?? 0) / 60_000) * 60_000 + 2 * 60 * 60_000;
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(lastMinuteMs);
    expect(map.sources.get(mapSourceIds.terrainSunShadow)).toMatchObject({
      tiles: [`terrain-shadow://${String(lastMinuteMs / 60_000)}/{z}/{x}/{y}`],
    });
  });

  it.each([false, true])(
    'refines only after a draft is drawn and skips replaced sources (replace=%s)',
    (replace) => {
      const { controller, shadows } = createSunShadowController();
      const map = new FakeLayerMap();
      controller.attach(map as unknown as MapLibreMap);
      controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
      vi.spyOn(shadows, 'takeDraftTile').mockReturnValueOnce(true);
      const tile = { z: 12, x: 2541, y: 1514 };
      map.fire('sourcedata', {
        sourceId: mapSourceIds.terrainSunShadow,
        coord: { canonical: tile },
      });
      expect(map.refreshTilesCalls).toEqual([]);
      if (replace)
        controller.setSunShadow({ enabled: false, instantMs: shadowInstantMs });
      map.fire('render', {});
      expect(map.refreshTilesCalls).toEqual(
        replace
          ? []
          : [
              {
                sourceId: mapSourceIds.terrainSunShadow,
                tileIds: [tile],
              },
            ],
      );
      map.fire('render', {});
      expect(map.refreshTilesCalls).toHaveLength(replace ? 0 : 1);
      controller.dispose();
    },
  );

  it('hides the fixed-light relief through its zoom range only while sun shadows draw', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const reliefVisibility = map.visibility.get(terrainOverlayLayerIds.reliefShade);
    const storedVisibility = mapLayerStore.getState().visibility['terrain-relief'];

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    expect(map.layers.get(terrainOverlayLayerIds.reliefShade)).toMatchObject({
      minzoom: 24,
    });

    controller.setSunShadow({ enabled: false, instantMs: shadowInstantMs });
    expect(map.layers.get(terrainOverlayLayerIds.reliefShade)).toMatchObject({
      minzoom: 0,
    });
    expect(map.visibility.get(terrainOverlayLayerIds.reliefShade)).toBe(
      reliefVisibility,
    );
    expect(mapLayerStore.getState().visibility['terrain-relief']).toBe(
      storedVisibility,
    );
  });

  it('draws sun shadows only while relief shading shows and shows hidden relief for them', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    expect(map.layers.has(terrainOverlayLayerIds.sunShadow)).toBe(true);

    expect(controller.setLayerVisibility('terrain-relief', false)).toEqual({
      status: 'success',
    });
    expect(map.layers.has(terrainOverlayLayerIds.sunShadow)).toBe(false);
    expect(map.visibility.get(terrainOverlayLayerIds.reliefShade)).toBe('none');
    expect(mapLayerStore.getState().sunShadow.enabled).toBe(true);

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    expect(mapLayerStore.getState().visibility['terrain-relief']).toBe(true);
    expect(map.layers.has(terrainOverlayLayerIds.sunShadow)).toBe(true);
    expect(map.layers.get(terrainOverlayLayerIds.reliefShade)).toMatchObject({
      minzoom: 24,
    });
  });

  it.each([
    [
      'dismissal',
      (controller: MapLibreLayerController) => {
        controller.dismissSunShadowNotice();
      },
    ],
    [
      'the classic style',
      (controller: MapLibreLayerController) => {
        controller.setSunShadow({ enabled: false, instantMs: shadowInstantMs });
      },
    ],
  ])('answers the sun-shadow notice for good by %s', async (_name, answer) => {
    const { controller, services } = createSunShadowController();
    const stored = await services.database.loadMapLayerPreferences();
    await services.database.saveMapLayerPreferences({
      ...stored,
      sunShadowNoticePending: true,
    });
    controller.attach(new FakeLayerMap() as unknown as MapLibreMap);
    await controller.restorePersistedState();
    expect(mapLayerStore.getState().sunShadow.noticePending).toBe(true);

    answer(controller);

    expect(mapLayerStore.getState().sunShadow.noticePending).toBe(false);
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        sunShadowNoticePending: false,
      });
    });
  });

  it('tints the sky for the shadow instant, skips unchanged skies, and clears it when off', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    // Sun shadows are the default style, so the map starts on the hillshade here.
    controller.setSunShadow({ enabled: false, instantMs: shadowInstantMs });
    controller.attach(map as unknown as MapLibreMap);
    // A map that never drew shadows keeps a style without sky.
    expect(map.skyCalls).toBe(0);

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    expect(map.sky).toMatchObject({
      'sky-color': 'rgb(93, 155, 219)',
      'horizon-color': 'rgb(213, 228, 240)',
    });
    const callsAtNoon = map.skyCalls;
    for (let index = 0; index < 3; index += 1) map.fire('styledata', {});
    expect(map.skyCalls).toBe(callsAtNoon);

    const window = daylightWindow(
      shadowInstantMs,
      { latitude: 42.71, longitude: 43.14 },
      'Asia/Tbilisi',
    );
    if (window === null) throw new Error('The Caucasus has a sunset.');
    const sunsetGlowMs = window.sunsetMs - 5 * 60_000;
    map.bearing = solarPosition(new Date(sunsetGlowMs), 42.71, 43.14).azimuthDegrees;
    controller.setSunShadow({ enabled: true, instantMs: sunsetGlowMs });
    const horizon = () =>
      /^rgb\((\d+), (\d+), (\d+)\)$/u
        .exec(String((map.sky as Record<string, unknown>)['horizon-color']))
        ?.slice(1)
        .map(Number) ?? [];
    // Facing the Sun: warm sunset glow, red well above blue, unlike the pale noon horizon.
    const [sunRed = 0, sunGreen = 0, sunBlue = 0] = horizon();
    expect(sunRed - sunBlue).toBeGreaterThan(80);
    expect(sunGreen).toBeGreaterThan(sunBlue);

    // Rotating to face away turns the horizon rose without waiting for the camera to settle.
    map.bearing += 180;
    map.fire('rotate', {});
    const [awayRed = 0, awayGreen = 0, awayBlue = 0] = horizon();
    expect(awayRed).toBeLessThan(sunRed);
    expect(awayBlue).toBeGreaterThan(awayGreen);

    controller.setSunShadow({ enabled: false, instantMs: window.sunsetMs });
    expect(map.sky).toMatchObject({
      'sky-color': 'transparent',
      'fog-color': 'transparent',
      'fog-ground-blend': 1,
    });
  });

  it('tints the sky again for the center elevation once 3D terrain tiles load', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    // 3D terrain with no DEM tile drawn yet, so the center still reads sea level.
    map.terrain = {
      source: 'terrain-dem',
      exaggeration: 1,
      getCoverageIndex: () => null,
    };
    controller.attach(map as unknown as MapLibreMap);
    const window = daylightWindow(
      shadowInstantMs,
      { latitude: 42.71, longitude: 43.14 },
      'Asia/Tbilisi',
    );
    if (window === null) throw new Error('The Caucasus has a sunset.');
    const sunsetGlowMs = window.sunsetMs - 5 * 60_000;
    map.bearing = solarPosition(new Date(sunsetGlowMs), 42.71, 43.14).azimuthDegrees;
    controller.setSunShadow({ enabled: true, instantMs: sunsetGlowMs });
    const seaLevelSky = map.sky;

    vi.spyOn(map, 'getCenterElevation').mockReturnValue(3000);
    map.fire('idle', {});
    expect(map.sky).not.toEqual(seaLevelSky);
    const skyCalls = map.skyCalls;
    map.fire('idle', {});
    expect(map.skyCalls).toBe(skyCalls);
    controller.dispose();
  });

  it('applies lighting tuning: opacity and sky at once, tile shading once edits settle', () => {
    vi.useFakeTimers();
    const { controller, shadows } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    const source = map.sources.get(mapSourceIds.terrainSunShadow) as {
      readonly tiles: readonly string[];
      readonly setTiles: (tiles: string[]) => void;
    };
    const defaultUrl = source.tiles[0];
    const setTiles = vi.spyOn(source, 'setTiles');
    const opacity = () =>
      map.paintProperties.get(`${terrainOverlayLayerIds.sunShadow}.raster-opacity`);

    setTerrainLightingValue('sunShadowOpacity', 0.8);
    setTerrainLightingValue('sunSky.day.sky', '#102030');
    expect(opacity()).toBe(0.8);
    expect(map.sky).toMatchObject({ 'sky-color': 'rgb(16, 32, 48)' });
    vi.runAllTimers();
    // Layer and sky values leave the tiles alone.
    expect(setTiles).not.toHaveBeenCalled();

    setTerrainLightingValue('sunHighlightOpacity', 0.3);
    setTerrainLightingValue('skyOcclusionStrength', 2.5);
    vi.advanceTimersByTime(199);
    expect(setTiles).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(shadows.shading.palette.highlightOpacity).toBe(0.3);
    expect(shadows.shading.lighting.skyOcclusionStrength).toBe(2.5);
    expect(setTiles).toHaveBeenCalledOnce();
    const tunedUrl = setTiles.mock.lastCall?.[0][0];
    expect(tunedUrl).not.toBe(defaultUrl);

    // Before draws the defaults at once and keeps the tuned values; After restores them.
    terrainLightingTuningStore.setState({ showDefaults: true });
    expect(setTiles).toHaveBeenLastCalledWith([defaultUrl]);
    expect(opacity()).toBe(defaultTerrainLightingTuning.sunShadowOpacity);
    expect(map.sky).toMatchObject({ 'sky-color': 'rgb(93, 155, 219)' });
    expect(terrainLightingTuningStore.getState().values.sunShadowOpacity).toBe(0.8);
    terrainLightingTuningStore.setState({ showDefaults: false });
    expect(setTiles).toHaveBeenLastCalledWith([tunedUrl]);
    expect(opacity()).toBe(0.8);

    // A layer added later starts at the tuned opacity.
    controller.setSunShadow({ enabled: false, instantMs: shadowInstantMs });
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    expect(map.layers.get(terrainOverlayLayerIds.sunShadow)).toMatchObject({
      paint: { 'raster-opacity': 0.8 },
    });
    controller.dispose();
  });

  describe('day playback', () => {
    const center = { latitude: 42.71, longitude: 43.14 };

    function startPlayback(tileIds = [{ z: 12, x: 2541, y: 1514 }]) {
      vi.useFakeTimers();
      const { controller, shadows, services } = createSunShadowController();
      const map = new FakeLayerMap();
      map.coveringTileIds = tileIds;
      controller.attach(map as unknown as MapLibreMap);
      controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
      const window = daylightWindow(shadowInstantMs, center, 'Asia/Tbilisi');
      if (window === null) throw new Error('The Caucasus has a sunrise and sunset.');
      const frames = daylightFrameInstants(window, 10);
      // Playback and its prefetch run from the current frame to sunset, then from sunrise.
      const startIndex = frames.findIndex(
        (frame) => frame >= Math.floor(shadowInstantMs / 60_000) * 60_000,
      );
      const playbackFrames = [
        ...frames.slice(startIndex),
        ...frames.slice(0, startIndex),
      ];
      const litFrames = playbackFrames.map(
        (frame) =>
          frame >= window.sunriseMs - 45 * 60_000 &&
          frame <= window.sunsetMs + 45 * 60_000,
      );
      controller.playSunShadowDay();
      return { controller, shadows, services, map, frames, playbackFrames, litFrames };
    }

    it('precomputes deduplicated tiles for every daylight frame, then plays them', async () => {
      const { controller, shadows, playbackFrames } = startPlayback([
        { z: 12, x: 2541, y: 1514 },
        { z: 12, x: 2541, y: 1514 },
        { z: 12, x: 2542, y: 1514 },
      ]);

      expect(mapLayerStore.getState().sunShadow.playback).toEqual({
        status: 'loading',
        progress: 0,
      });
      const call = shadows.prefetchCalls[0];
      expect(call?.tiles).toEqual([
        { z: 12, x: 2541, y: 1514 },
        { z: 12, x: 2542, y: 1514 },
      ]);
      expect(call?.instantsMs).toEqual(playbackFrames);
      call?.onProgress({ completed: 1, total: 3, readyFrames: 0 });
      expect(mapLayerStore.getState().sunShadow.playback).toEqual({
        status: 'loading',
        progress: 1 / 3,
      });

      call?.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(mapLayerStore.getState().sunShadow).toMatchObject({
        instantMs: playbackFrames[0],
        playback: { status: 'playing' },
      });
      await vi.advanceTimersByTimeAsync(150);
      expect(mapLayerStore.getState().sunShadow.instantMs).toBe(playbackFrames[1]);
      controller.dispose();
    });

    it('starts before the precomputation ends once the rest is estimated to be ready in time', async () => {
      const { controller, shadows, playbackFrames, litFrames } = startPlayback();
      const call = shadows.prefetchCalls[0];
      const total = playbackFrames.length;
      const progress = (readyFrames: number) => {
        call?.onProgress({ completed: readyFrames, total, readyFrames });
      };
      const litBetween = (from: number, to: number) =>
        litFrames.slice(from, to).filter(Boolean).length;

      // The first block also waited for DEM downloads, so it only starts the measurement.
      progress(6);
      expect(mapLayerStore.getState().sunShadow.playback.status).toBe('loading');

      // One second per lit frame is far slower than the 150 ms animation.
      vi.advanceTimersByTime(1000 * litBetween(6, 12));
      progress(12);
      expect(mapLayerStore.getState().sunShadow.playback.status).toBe('loading');

      // At that rate only the last block remains, and the animation needs longer to get there.
      vi.advanceTimersByTime(1000 * litBetween(12, total - 6));
      progress(total - 6);
      expect(mapLayerStore.getState().sunShadow).toMatchObject({
        instantMs: playbackFrames[0],
        playback: { status: 'playing' },
      });

      // The finished prefetch neither restarts nor rewinds the animation.
      await vi.advanceTimersByTimeAsync(150);
      call?.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(mapLayerStore.getState().sunShadow).toMatchObject({
        instantMs: playbackFrames[1],
        playback: { status: 'playing' },
      });
      controller.dispose();
    });

    it('waits for the shown frame to load and wraps from sunset to sunrise', async () => {
      const { controller, shadows, map, frames } = startPlayback();
      shadows.prefetchCalls[0]?.resolve();
      await vi.advanceTimersByTimeAsync(0);

      map.sourceLoaded = false;
      const shown = mapLayerStore.getState().sunShadow.instantMs;
      await vi.advanceTimersByTimeAsync(450);
      expect(mapLayerStore.getState().sunShadow.instantMs).toBe(shown);

      map.sourceLoaded = true;
      const remaining = frames.length - 1 - frames.indexOf(shown);
      await vi.advanceTimersByTimeAsync(150 * remaining);
      expect(mapLayerStore.getState().sunShadow.instantMs).toBe(frames.at(-1));
      await vi.advanceTimersByTimeAsync(150);
      expect(mapLayerStore.getState().sunShadow.instantMs).toBe(frames[0]);
      controller.dispose();
    });

    it('stops on a camera move and cancels the precomputation', () => {
      const { controller, shadows, map } = startPlayback();

      map.fire('movestart', {});

      expect(mapLayerStore.getState().sunShadow.playback).toEqual({ status: 'idle' });
      expect(shadows.prefetchCalls[0]?.signal.aborted).toBe(true);
      controller.dispose();
    });

    it('stops when the user changes the instant', async () => {
      const { controller, shadows } = startPlayback();
      shadows.prefetchCalls[0]?.resolve();
      await vi.advanceTimersByTimeAsync(0);

      controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
      const shown = mapLayerStore.getState().sunShadow.instantMs;
      await vi.advanceTimersByTimeAsync(600);

      expect(mapLayerStore.getState().sunShadow).toMatchObject({
        instantMs: shown,
        playback: { status: 'idle' },
      });
      controller.dispose();
    });

    it('refuses views too large for even a sparse day until the camera moves', () => {
      // 100 tiles leave room for 21 lit frames, below the 24 an animation needs.
      const { controller, shadows, map } = startPlayback(
        Array.from({ length: 100 }, (_, x) => ({ z: 12, x, y: 1514 })),
      );

      expect(mapLayerStore.getState().sunShadow.playback).toEqual({
        status: 'too-many-tiles',
      });
      expect(shadows.prefetchCalls).toHaveLength(0);

      // The note describes the refused view, so a new view clears it.
      map.fire('movestart', {});
      expect(mapLayerStore.getState().sunShadow.playback).toEqual({ status: 'idle' });
      controller.dispose();
    });

    it('budgets only frames near daylight, since darker twilight tiles cost no memory', () => {
      const window = daylightWindow(shadowInstantMs, center, 'Asia/Tbilisi');
      if (window === null) throw new Error('The Caucasus has a sunrise and sunset.');
      const frames = daylightFrameInstants(window, 10);
      const litFrames = frames.filter(
        (frame) =>
          frame >= window.sunriseMs - 45 * 60_000 &&
          frame <= window.sunsetMs + 45 * 60_000,
      ).length;
      const tileCount = Math.floor(terrainShadowPlaybackTileLimit / litFrames);
      expect(tileCount * frames.length).toBeGreaterThan(terrainShadowPlaybackTileLimit);

      const { controller, shadows, playbackFrames } = startPlayback(
        Array.from({ length: tileCount }, (_, x) => ({ z: 12, x, y: 1514 })),
      );

      expect(shadows.prefetchCalls[0]?.instantsMs).toEqual(playbackFrames);
      expect(mapLayerStore.getState().sunShadow.playback.status).toBe('loading');
      controller.dispose();
    });

    it('spaces frames further apart for views whose tiles do not fit the full day', () => {
      const tileCount = 40;
      const { controller, shadows, frames, litFrames } = startPlayback(
        Array.from({ length: tileCount }, (_, x) => ({ z: 12, x, y: 1514 })),
      );
      const window = daylightWindow(shadowInstantMs, center, 'Asia/Tbilisi');
      if (window === null) throw new Error('The Caucasus has a sunrise and sunset.');
      const instants = shadows.prefetchCalls[0]?.instantsMs ?? [];
      const lit = instants.filter(
        (frame) =>
          frame >= window.sunriseMs - 45 * 60_000 &&
          frame <= window.sunsetMs + 45 * 60_000,
      ).length;

      expect(litFrames.filter(Boolean).length * tileCount).toBeGreaterThan(
        terrainShadowPlaybackTileLimit,
      );
      expect(lit * tileCount).toBeLessThanOrEqual(terrainShadowPlaybackTileLimit);
      expect(lit).toBeGreaterThanOrEqual(24);
      expect(instants.length).toBeLessThan(frames.length);
      // Still minute frames right at sunrise, where the light changes fastest.
      const sunriseMinute = Math.round(window.sunriseMs / 60_000) * 60_000;
      expect(instants.some((frame) => Math.abs(frame - sunriseMinute) <= 60_000)).toBe(
        true,
      );
      expect(mapLayerStore.getState().sunShadow.playback.status).toBe('loading');
      controller.dispose();
    });

    it('does not start while the camera is already moving', () => {
      vi.useFakeTimers();
      const { controller, shadows } = createSunShadowController();
      const map = new FakeLayerMap();
      controller.attach(map as unknown as MapLibreMap);
      controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
      map.moving = true;

      controller.playSunShadowDay();

      expect(shadows.prefetchCalls).toHaveLength(0);
      expect(mapLayerStore.getState().sunShadow.playback).toEqual({ status: 'idle' });
      controller.dispose();
    });

    it('stops with a failure when shadows become unavailable while playing', async () => {
      const { controller, shadows } = startPlayback();
      shadows.prefetchCalls[0]?.resolve();
      await vi.advanceTimersByTimeAsync(0);

      shadows.setAvailability('unavailable');
      const shown = mapLayerStore.getState().sunShadow.instantMs;
      await vi.advanceTimersByTimeAsync(600);

      expect(mapLayerStore.getState().sunShadow).toMatchObject({
        instantMs: shown,
        playback: { status: 'failed' },
      });
      controller.dispose();
    });

    it('stops playing when relief shading is hidden', async () => {
      const { controller, shadows, services } = startPlayback();
      const prefetch = shadows.prefetchCalls[0];
      // fake-indexeddb cannot finish a write under fake timers.
      vi.spyOn(services.database, 'saveMapLayerPreferences').mockResolvedValue(
        undefined,
      );

      controller.setLayerVisibility('terrain-relief', false);
      await vi.advanceTimersByTimeAsync(0);

      expect(prefetch?.signal.aborted).toBe(true);
      expect(mapLayerStore.getState().sunShadow.playback).toEqual({ status: 'idle' });
      controller.dispose();
    });

    it('keeps playing through palette edits and stops when shade lighting changes', async () => {
      const { controller, shadows } = startPlayback();
      const prefetch = shadows.prefetchCalls[0];

      setTerrainLightingValue('sunHighlightOpacity', 0.3);
      await vi.advanceTimersByTimeAsync(200);
      expect(prefetch?.signal.aborted).toBe(false);
      expect(mapLayerStore.getState().sunShadow.playback.status).toBe('loading');

      setTerrainLightingValue('skyOcclusionStrength', 2.5);
      expect(prefetch?.signal.aborted).toBe(true);
      expect(mapLayerStore.getState().sunShadow.playback).toEqual({ status: 'idle' });
      controller.dispose();
    });

    describe('video recording', () => {
      function startRecording() {
        videoCapture.capturedInstants.length = 0;
        videoCapture.canceledRecordings = 0;
        videoCapture.duringFinish = null;
        const { controller } = createSunShadowController();
        const map = new FakeLayerMap();
        controller.attach(map as unknown as MapLibreMap);
        controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
        const window = daylightWindow(shadowInstantMs, center, 'Asia/Tbilisi');
        if (window === null) throw new Error('The Caucasus has a sunrise and sunset.');
        const progress: number[] = [];
        const recording = controller.recordSunShadowDay(
          new AbortController().signal,
          (fraction) => {
            progress.push(fraction);
          },
        );
        return { controller, map, recording, progress, window };
      }

      it('captures every day frame from the first, then returns to the shown minute', async () => {
        const { controller, recording, progress, window } = startRecording();

        await expect(recording).resolves.toEqual(Uint8Array.of(0x6d, 0x70, 0x34));
        const frames = daylightFrameInstants(window, 10);
        expect(videoCapture.capturedInstants).toEqual(frames);
        expect(videoCapture.canceledRecordings).toBe(0);
        expect(progress.at(-1)).toBe(1);
        expect(mapLayerStore.getState().sunShadow.instantMs).toBe(
          Math.floor(shadowInstantMs / 60_000) * 60_000,
        );
        controller.dispose();
      });

      it('stops on a camera move or a chosen time and keeps the newer state', async () => {
        const first = startRecording();
        first.map.fire('movestart', {});
        await expect(first.recording).rejects.toMatchObject({ name: 'AbortError' });
        expect(videoCapture.capturedInstants.length).toBeLessThanOrEqual(1);
        expect(videoCapture.canceledRecordings).toBe(1);
        first.controller.dispose();

        const second = startRecording();
        const chosenMs = shadowInstantMs + 60 * 60_000;
        second.controller.setSunShadow({ enabled: true, instantMs: chosenMs });
        await expect(second.recording).rejects.toMatchObject({ name: 'AbortError' });
        expect(mapLayerStore.getState().sunShadow.instantMs).toBe(
          Math.floor(chosenMs / 60_000) * 60_000,
        );
        second.controller.dispose();
      });

      it('discards the video when a time is chosen while the file finalizes', async () => {
        const chosenMs = shadowInstantMs + 60 * 60_000;
        const { controller, recording } = startRecording();
        videoCapture.duringFinish = () => {
          controller.setSunShadow({ enabled: true, instantMs: chosenMs });
        };

        await expect(recording).rejects.toMatchObject({ name: 'AbortError' });
        expect(mapLayerStore.getState().sunShadow.instantMs).toBe(
          Math.floor(chosenMs / 60_000) * 60_000,
        );
        controller.dispose();
      });

      it('returns to the shown minute when its caller cancels', async () => {
        videoCapture.duringFinish = null;
        const { controller } = createSunShadowController();
        const map = new FakeLayerMap();
        controller.attach(map as unknown as MapLibreMap);
        controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
        const cancel = new AbortController();
        const recording = controller.recordSunShadowDay(cancel.signal, () => {
          cancel.abort();
        });

        await expect(recording).rejects.toMatchObject({ name: 'AbortError' });
        expect(mapLayerStore.getState().sunShadow.instantMs).toBe(
          Math.floor(shadowInstantMs / 60_000) * 60_000,
        );
        controller.dispose();
      });

      it('rejects an already aborted signal without recording', async () => {
        videoCapture.capturedInstants.length = 0;
        const { controller } = createSunShadowController();
        const map = new FakeLayerMap();
        controller.attach(map as unknown as MapLibreMap);
        controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
        const aborted = new AbortController();
        aborted.abort();

        await expect(
          controller.recordSunShadowDay(aborted.signal, () => undefined),
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(videoCapture.capturedInstants).toEqual([]);
        controller.dispose();
      });
    });

    describe('track video recording', () => {
      const minute = 60_000;
      const plan = {
        zoom: 14,
        frames: (
          [
            { position: [43.1, 42.7], sunMinute: 0 },
            { position: [43.12, 42.71], sunMinute: 5 },
            { position: [43.14, 42.72], sunMinute: 10 },
          ] as const
        ).map(({ position, sunMinute }) => ({
          position: [position[0], position[1]] as [number, number],
          // The smoothed camera center trails the hiker slightly.
          center: [position[0] - 0.001, position[1]] as [number, number],
          bearing: 30,
          pitch: 50,
          sunInstantMs: Date.UTC(2026, 6, 1, 6, 0) + sunMinute * minute,
          flashlight: null,
          overlay: { time: 'clock', distance: '1 km', ascent: null, profile: null },
          durationMs: 1_000,
        })),
      };

      function sunShadowTileUrl(map: FakeLayerMap): string {
        const source = map.sources.get(mapSourceIds.terrainSunShadow) as {
          readonly tiles: readonly string[];
        };
        return source.tiles[0] ?? '';
      }

      function startTrackRecording(
        onProgress: (
          controller: MapLibreLayerController,
          map: FakeLayerMap,
        ) => void = () => undefined,
      ) {
        videoCapture.capturedInstants.length = 0;
        videoCapture.capturedCenters.length = 0;
        videoCapture.capturedTracePoints.length = 0;
        videoCapture.canceledRecordings = 0;
        videoCapture.duringFinish = null;
        const { controller, shadows } = createSunShadowController();
        const map = new FakeLayerMap();
        controller.attach(map as unknown as MapLibreMap);
        map.fire('styledata', {});
        controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
        const recording = controller.recordTrackVideo(
          plan,
          new AbortController().signal,
          () => {
            onProgress(controller, map);
          },
          0,
        );
        return { controller, map, recording, shadows };
      }

      it('moves the camera, hiker, and sun through every frame despite its own jumps', async () => {
        const { controller, map, recording } = startTrackRecording();

        await expect(recording).resolves.toEqual(Uint8Array.of(0x6d, 0x70, 0x34));
        expect(videoCapture.capturedInstants).toEqual(
          plan.frames.map((frame) => frame.sunInstantMs),
        );
        expect(videoCapture.capturedCenters).toEqual(
          plan.frames.map(({ center }) => ({ lng: center[0], lat: center[1] })),
        );
        expect(videoCapture.capturedTracePoints).toHaveLength(plan.frames.length);
        for (const [index, source] of videoCapture.capturedTracePoints.entries()) {
          expect(source).toHaveProperty(
            'data.features.0.geometry.coordinates',
            plan.frames[index]?.position,
          );
        }
        // The hiker leaves with the recording, and the shown minute returns.
        expect(map.sources.get(mapSourceIds.importedTrackTrace)).toHaveProperty(
          'data.features',
          [],
        );
        expect(mapLayerStore.getState().sunShadow.instantMs).toBe(
          Math.floor(shadowInstantMs / minute) * minute,
        );
        controller.dispose();
      });

      it('stops when the user moves the map and removes the hiker', async () => {
        const { controller, map, recording } = startTrackRecording();
        map.fire('movestart', {});

        await expect(recording).rejects.toMatchObject({ name: 'AbortError' });
        expect(videoCapture.canceledRecordings).toBe(1);
        expect(map.sources.get(mapSourceIds.importedTrackTrace)).toHaveProperty(
          'data.features',
          [],
        );
        controller.dispose();
      });

      it('keeps the hiker shown when imported tracks are hidden mid-recording', async () => {
        let hidden = false;
        const { controller, map, recording } = startTrackRecording((started) => {
          if (hidden) return;
          hidden = true;
          started.setLayerVisibility('imported-tracks', false);
        });
        const traceVisibility: (string | undefined)[] = [];
        videoCapture.duringFinish = () => {
          traceVisibility.push(map.visibility.get(importedTrackLayerIds.trace));
        };

        await expect(recording).resolves.toBeInstanceOf(Uint8Array);
        expect(traceVisibility).toEqual(['visible']);
        expect(map.visibility.get(importedTrackLayerIds.trace)).toBe('none');
        controller.dispose();
      });

      it('records uncached minutes and computes the next two ahead as transient masks', async () => {
        const recordingUrls: string[] = [];
        const { controller, map, recording, shadows } = startTrackRecording(
          (_controller, recordingMap) => {
            recordingUrls.push(sunShadowTileUrl(recordingMap));
          },
        );

        await expect(recording).resolves.toBeInstanceOf(Uint8Array);
        expect(recordingUrls).toHaveLength(plan.frames.length);
        for (const url of recordingUrls) expect(url).toContain('quality=recording');
        expect(shadows.prefetchCalls).toHaveLength(1);
        expect(shadows.prefetchCalls[0]?.instantsMs).toEqual(
          plan.frames.slice(1).map((frame) => frame.sunInstantMs),
        );
        expect(shadows.prefetchCalls[0]?.maskCache).toBe('transient');
        expect(shadows.prefetchCalls[0]?.signal.aborted).toBe(true);
        // The shown minute returns on ordinary, cached tiles.
        expect(sunShadowTileUrl(map)).not.toContain('quality=');
        controller.dispose();
      });

      it('leaves recording tiles when a chosen time stops the recording', async () => {
        const chosenMs = shadowInstantMs + 30 * minute;
        let stopped = false;
        const { controller, map, recording } = startTrackRecording((started) => {
          if (stopped) return;
          stopped = true;
          started.setSunShadow({ enabled: true, instantMs: chosenMs });
        });

        await expect(recording).rejects.toMatchObject({ name: 'AbortError' });
        expect(sunShadowTileUrl(map)).toBe(
          `terrain-shadow://${String(Math.floor(chosenMs / minute))}/{z}/{x}/{y}`,
        );
        controller.dispose();
      });
    });
  });

  it('clamps the instant again for the center a camera move settles on', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    // 21:30 in Tbilisi: within two hours after sunset there, after it farther east.
    const eveningMs = Date.UTC(2026, 6, 1, 17, 30);
    controller.setSunShadow({ enabled: true, instantMs: eveningMs });
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(eveningMs);

    map.center = { lng: 70, lat: 42.71 };
    controller.setTerrainInteractionActive(true);
    controller.setTerrainInteractionActive(false);

    const eastWindow = daylightWindow(
      eveningMs,
      { latitude: 42.71, longitude: 70 },
      lookupTimeZone(42.71, 70),
    );
    expect(eastWindow?.lastMinuteMs).toBeLessThan(eveningMs);
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(eastWindow?.lastMinuteMs);
  });

  it('steps the instant on with shadows off and never past the shown local day', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    // Svalbard in July: the Sun never sets, so the whole local day is offered.
    map.center = { lng: 15.6, lat: 78.2 };
    controller.attach(map as unknown as MapLibreMap);
    const timeZone = lookupTimeZone(78.2, 15.6);
    expect(
      daylightWindow(
        Date.UTC(2026, 6, 1, 12),
        { latitude: 78.2, longitude: 15.6 },
        timeZone,
      ),
    ).toBeNull();
    const lateMs = Date.UTC(2026, 6, 1, 21, 55); // 23:55 CEST
    controller.setSunShadow({ enabled: false, instantMs: lateMs });

    controller.stepSunShadow(1, { drawEveryStep: false });
    expect(mapLayerStore.getState().sunShadow).toMatchObject({
      enabled: true,
      instantMs: lateMs + 60_000,
    });

    controller.stepSunShadow(10, { drawEveryStep: false });
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe(lateMs + 4 * 60_000);
  });

  it('draws only the latest minute once the previous one has loaded, unless every step is asked for', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    const minute = Math.floor(shadowInstantMs / 60_000);
    const tileUrl = (epochMinute: number) =>
      `terrain-shadow://${String(epochMinute)}/{z}/{x}/{y}`;
    const source = map.sources.get(mapSourceIds.terrainSunShadow) as {
      readonly setTiles: (tiles: string[]) => void;
    };
    const setTiles = vi.spyOn(source, 'setTiles');

    // The first minute is still loading: held keys only move the shown time.
    map.sourceLoaded = false;
    controller.stepSunShadow(1, { drawEveryStep: false });
    controller.stepSunShadow(1, { drawEveryStep: false });
    controller.stepSunShadow(1, { drawEveryStep: false });
    expect(setTiles).not.toHaveBeenCalled();
    expect(mapLayerStore.getState().sunShadow.instantMs).toBe((minute + 3) * 60_000);

    map.sourceLoaded = true;
    map.fire('sourcedata', { sourceId: mapSourceIds.terrainSunShadow });
    expect(setTiles).toHaveBeenCalledExactlyOnceWith([tileUrl(minute + 3)]);

    // Alt keeps the earlier behavior: every minute replaces the tiles at once.
    map.sourceLoaded = false;
    controller.stepSunShadow(1, { drawEveryStep: true });
    controller.stepSunShadow(1, { drawEveryStep: true });
    expect(setTiles.mock.calls.slice(1)).toEqual([
      [[tileUrl(minute + 4)]],
      [[tileUrl(minute + 5)]],
    ]);
  });

  it('keeps the fixed-light relief when the sun-shadow layer cannot be added', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    map.failingLayerAdds.add(terrainOverlayLayerIds.sunShadow);
    controller.attach(map as unknown as MapLibreMap);

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });

    expect(map.layers.has(terrainOverlayLayerIds.sunShadow)).toBe(false);
    expect(map.layers.get(terrainOverlayLayerIds.reliefShade)?.minzoom).not.toBe(24);
  });

  it('re-adds sun shadows after a style reload at the current instant', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs + 3_600_000 });

    for (const layerId of Object.values(terrainOverlayLayerIds))
      map.layers.delete(layerId);
    for (const sourceId of [
      mapSourceIds.terrainDem,
      mapSourceIds.terrainContours,
      mapSourceIds.terrainSunShadow,
    ]) {
      map.sources.delete(sourceId);
    }
    map.fire('styledata', {});

    const minute = Math.floor(shadowInstantMs / 60_000) + 60;
    expect(map.sources.get(mapSourceIds.terrainSunShadow)).toMatchObject({
      tiles: [`terrain-shadow://${String(minute)}/{z}/{x}/{y}`],
    });
    expectReliefShadowContourStack(map);
  });

  it('keeps sun shadows above satellite imagery without moving layers on every styledata', () => {
    const { controller } = createSunShadowController();
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    expect(controller.setLayerVisibility('google-satellite', true).status).toBe(
      'success',
    );
    map.fire('sourcedata', {
      sourceId: mapSourceIds.satelliteBasemap,
      sourceDataType: 'content',
    });

    const belowOrder = [...map.layers.keys()];
    const imageryIndex = belowOrder.indexOf(satelliteBasemapLayerIds.imagery);
    expect(belowOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeLessThan(
      imageryIndex,
    );
    expect(belowOrder.indexOf(terrainOverlayLayerIds.sunShadow)).toBeGreaterThan(
      imageryIndex,
    );
    expect(belowOrder[belowOrder.indexOf(terrainOverlayLayerIds.sunShadow) - 1]).toBe(
      mapLayerIds.buildings,
    );
    let movesBefore = map.moves.length;
    for (let index = 0; index < 3; index += 1) map.fire('styledata', {});
    expect(map.moves).toHaveLength(movesBefore);

    expect(
      controller.setTerrainOverlayPreferences({
        contourIntervalMeters: 50,
        shadeAboveSatellite: true,
        demTileSize: 512,
      }),
    ).toEqual({ status: 'success' });
    const aboveOrder = [...map.layers.keys()];
    expect(aboveOrder.indexOf(terrainOverlayLayerIds.reliefShade)).toBeGreaterThan(
      aboveOrder.indexOf(satelliteBasemapLayerIds.imagery),
    );
    expectReliefShadowContourStack(map);
    movesBefore = map.moves.length;
    for (let index = 0; index < 3; index += 1) map.fire('styledata', {});
    expect(map.moves).toHaveLength(movesBefore);
  });

  it('draws no shadows while the browser cannot render them and forwards interaction', () => {
    const { controller, shadows } = createSunShadowController('unavailable');
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    controller.setSunShadow({ enabled: true, instantMs: shadowInstantMs });
    expect(map.layers.has(terrainOverlayLayerIds.sunShadow)).toBe(false);
    expect(mapLayerStore.getState().sunShadow).toMatchObject({
      enabled: true,
      availability: 'unavailable',
    });

    shadows.setAvailability('available');
    expect(mapLayerStore.getState().sunShadow.availability).toBe('available');
    expectReliefShadowContourStack(map);

    controller.setTerrainInteractionActive(true);
    expect(shadows.interactionActive).toBe(true);
    controller.dispose();
    expect(shadows.interactionActive).toBe(false);
    expect(shadows.disposed).toBe(true);
  });

  it('renders bounded minor, index, and labeled contours and updates their interval atomically', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    const contourSource = map.sources.get('terrain-contours') as {
      readonly tiles: readonly string[];
      readonly minzoom: number;
      readonly maxzoom: number;
    };
    expect(contourSource).toMatchObject({ minzoom: 11, maxzoom: 12 });
    expect(contourSource.tiles[0]).toContain('minor=50&major=200');
    expect(map.layers.get('terrain-contour-minor')).toMatchObject({
      minzoom: 11,
      filter: ['==', ['get', 'level'], 0],
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.42, 15, 0.72],
      },
    });
    expect(map.layers.get('terrain-contour-index')).toMatchObject({
      filter: ['>', ['get', 'level'], 0],
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.72, 15, 1.15],
      },
    });
    expect(map.layers.get('terrain-contour-labels')).toMatchObject({
      filter: ['>', ['get', 'level'], 0],
    });
    const layerOrder = [...map.layers.keys()];
    expect(layerOrder.indexOf(terrainOverlayLayerIds.contourMinor)).toBeGreaterThan(
      layerOrder.indexOf(mapLayerIds.waterways),
    );
    expect(layerOrder.indexOf(terrainOverlayLayerIds.contourIndex)).toBeLessThan(
      layerOrder.indexOf(mapLayerIds.water),
    );
    // Labels sit with the other labels so contour lines stay in the 3D-draped line stack.
    expect(layerOrder.indexOf(terrainOverlayLayerIds.contourLabels)).toBeGreaterThan(
      layerOrder.indexOf(mapLayerIds.fords),
    );
    expect(layerOrder.indexOf(terrainOverlayLayerIds.contourLabels)).toBeLessThan(
      layerOrder.indexOf(mapLayerIds.hikingPoiLabels),
    );

    expect(
      controller.setTerrainOverlayPreferences({
        contourIntervalMeters: 25,
        shadeAboveSatellite: false,
        demTileSize: 512,
      }),
    ).toEqual({ status: 'success' });
    const updatedSource = map.sources.get('terrain-contours') as {
      readonly tiles: readonly string[];
    };
    expect(updatedSource.tiles[0]).toContain('minor=25&major=200');
    expect(map.layers.has('terrain-contour-minor')).toBe(true);
  });

  it('labels every contour only while no index contour is on screen', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const indexFilter = ['>', ['get', 'level'], 0];
    const labelFilter = () =>
      map.layers.get(terrainOverlayLayerIds.contourLabels)?.filter;
    expect(labelFilter()).toEqual(indexFilter);

    map.fire('moveend', {});
    expect(labelFilter()).toBeUndefined();

    // Contour tiles arriving for the settled view recheck without another move.
    map.renderedLayerIds.add(terrainOverlayLayerIds.contourIndex);
    map.fire('sourcedata', { sourceId: 'terrain-contours' });
    expect(labelFilter()).toEqual(indexFilter);

    // Loading contours or a zoom below them say nothing about the view.
    map.renderedLayerIds.clear();
    map.sourceLoaded = false;
    map.fire('moveend', {});
    expect(labelFilter()).toEqual(indexFilter);
    map.sourceLoaded = true;
    map.zoom = 10;
    map.fire('moveend', {});
    expect(labelFilter()).toEqual(indexFilter);

    controller.detach(map as unknown as MapLibreMap);
    map.zoom = 12;
    map.fire('moveend', {});
    expect(labelFilter()).toEqual(indexFilter);
  });

  it('loads relief and 3D terrain directly from the provider DEM URL', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    expect(map.sources.get('terrain-dem')).toMatchObject({
      type: 'raster-dem',
      tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
      tileSize: 512,
      maxzoom: 12,
      encoding: 'terrarium',
    });
  });

  it('rebuilds the DEM source at the chosen tile size and keeps 3D terrain on it', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const terrain = { source: 'terrain-dem', exaggeration: 1.15 };
    map.terrain = terrain;

    expect(
      controller.setTerrainOverlayPreferences({
        ...controller.getTerrainOverlayPreferences(),
        demTileSize: 256,
      }),
    ).toEqual({ status: 'success' });

    expect(map.sources.get('terrain-dem')).toMatchObject({ tileSize: 256 });
    expect(map.layers.has(terrainOverlayLayerIds.reliefShade)).toBe(true);
    // Terrain is detached around the rebuild and restored with the same options.
    expect(map.terrainCalls).toEqual([null, terrain]);
    expect(map.terrain).toBe(terrain);
    await waitFor(async () => {
      expect(
        (await services.database.loadMapLayerPreferences()).terrainOverlays.demTileSize,
      ).toBe(256);
    });

    // An unchanged size leaves the source and terrain alone.
    controller.setTerrainOverlayPreferences(controller.getTerrainOverlayPreferences());
    expect(map.terrainCalls).toHaveLength(2);
  });

  it('reads the current track and terrain overlays for comparison panes', () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    controller.setImportedTrackGeometry([
      [
        [
          [44, 42],
          [44.1, 42.1],
        ],
      ],
    ]);
    controller.setImportedTrackOpacity(0.4);
    expect(
      controller.setTerrainOverlayPreferences({
        contourIntervalMeters: 25,
        shadeAboveSatellite: false,
        demTileSize: 256,
      }),
    ).toEqual({ status: 'success' });
    controller.setLayerVisibility('elevation-isolines', false);

    const overlays = controller.createComparisonOverlays();

    expect(overlays.importedTrack).toMatchObject({
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [44, 42],
            [44.1, 42.1],
          ],
        ],
      },
      opacity: 0.4,
      visible: true,
    });
    expect(map.sources.get(mapSourceIds.importedTrackEndpoints)).toHaveProperty(
      'data',
      overlays.importedTrack.endpoints,
    );
    expect(overlays.terrain).toEqual({
      demSource: expect.objectContaining({
        type: 'raster-dem',
        tileSize: 256,
      }) as unknown,
      contourSource: expect.objectContaining({
        tiles: [expect.stringContaining('minor=25&major=200')],
        minzoom: 11,
        maxzoom: 12,
      }) as unknown,
      contourMinZoom: 11,
      reliefVisible: true,
      isolinesVisible: false,
    });
    expect(map.sources.get(mapSourceIds.terrainDem)).toMatchObject(
      overlays.terrain.demSource,
    );

    controller.setLayerVisibility('imported-tracks', false);
    expect(controller.createComparisonOverlays().importedTrack.visible).toBe(false);
  });

  it('publishes terrain loading only after sustained DEM loading while relief is in use', () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const demEvent = { sourceId: 'terrain-dem' };

    map.sourceLoaded = false;
    map.fire('sourcedataloading', demEvent);
    vi.advanceTimersByTime(299);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(false);
    map.sourceLoaded = true;
    map.fire('sourcedata', demEvent);
    vi.advanceTimersByTime(1_000);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(false);

    map.sourceLoaded = false;
    map.fire('sourcedataloading', demEvent);
    vi.advanceTimersByTime(300);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(true);
    map.sourceLoaded = true;
    map.fire('sourcedata', demEvent);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(false);

    map.sourceLoaded = false;
    map.fire('sourcedataloading', demEvent);
    vi.advanceTimersByTime(300);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(true);
    controller.detach(map as unknown as MapLibreMap);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(false);
  });

  it('ignores DEM loading while neither relief nor 3D terrain uses the source', () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.setLayerVisibility('terrain-relief', false);
    const demEvent = { sourceId: 'terrain-dem' };

    map.sourceLoaded = false;
    map.fire('sourcedataloading', demEvent);
    vi.advanceTimersByTime(1_000);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(false);

    map.terrain = { source: 'terrain-dem' };
    map.fire('terrain', {});
    vi.advanceTimersByTime(300);
    expect(mapLayerStore.getState().terrainDemLoading).toBe(true);
    map.terrain = null;
    map.fire('terrain', {});
    expect(mapLayerStore.getState().terrainDemLoading).toBe(false);
  });

  it('applies a georeferenced tile source, footprint, visibility, and fit command', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    expect(controller).not.toBeNull();
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    await expect(
      controller.applyScene(scene('scene-a'), new AbortController().signal),
    ).resolves.toEqual({ status: 'success' });

    const raster = map.sources.get('sentinel-raster-a') as {
      readonly tiles: readonly string[];
      readonly bounds: readonly number[];
    };
    expect(raster.tiles[0]).toContain('titiler.xyz/stac/tiles/WebMercatorQuad');
    expect(raster.tiles[0]).toContain(
      encodeURIComponent('https://earth-search.example.test/items/scene-a'),
    );
    const originCacheKey = `${window.location.protocol}-${window.location.host}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '');
    expect(raster.tiles[0]).toContain(`application_origin=${originCacheKey}`);
    expect(raster.bounds).toEqual([44, 42, 45, 43]);
    expect(map.layers.has(sentinelMapLayerIds.footprint)).toBe(true);
    // The footprint line stays in the 3D-draped line stack below the first basemap icons.
    const layerOrder = [...map.layers.keys()];
    expect(layerOrder.indexOf(sentinelMapLayerIds.footprint)).toBe(
      layerOrder.indexOf(mapLayerIds.fords) - 1,
    );
    expect(mapLayerStore.getState().appliedImagery).toMatchObject({
      status: 'ready',
      sceneId: 'scene-a',
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    expect(
      map.paintProperties.get(
        `${terrainOverlayLayerIds.contourIndex}.line-layer-opacity`,
      ),
    ).toBe(
      mapVisualModePaint.satellite[terrainOverlayLayerIds.contourIndex][
        'line-layer-opacity'
      ],
    );
    const paintUpdates = map.paintUpdateCount;
    map.fire('styledata', {});
    expect(map.paintUpdateCount).toBe(paintUpdates);

    expect(controller.setLayerVisibility('satellite-imagery', false)).toEqual({
      status: 'success',
    });
    expect(map.visibility.get(sentinelMapLayerIds.rasterA)).toBe('none');
    expect(mapLayerStore.getState().appliedImagery.status).toBe('hidden');
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.vector[mapLayerIds.landcover]['fill-opacity'],
    );

    await expect(
      controller.applyScene(scene('scene-b'), new AbortController().signal),
    ).resolves.toEqual({ status: 'success' });
    expect(map.layers.has(sentinelMapLayerIds.rasterA)).toBe(true);
    expect(map.layers.has(sentinelMapLayerIds.rasterB)).toBe(false);
    expect(mapLayerStore.getState()).toMatchObject({
      appliedImagery: { status: 'ready', sceneId: 'scene-b' },
      visibility: { 'satellite-imagery': true },
    });

    expect(controller.fitFootprint()).toEqual({ status: 'success' });
    expect(map.fitOptions).toMatchObject({ bearing: 17, pitch: 34, padding: 56 });
  });

  it('adds the application-origin cache partition only when the renderer opts in', async () => {
    const services = createTestServices();
    const configuration = services.mapProviderConfiguration;
    if (configuration.status !== 'valid') return;
    const map = new FakeLayerMap();
    const controller = new MapLibreLayerController(
      {
        ...configuration.value.satellite.renderer,
        cachePartition: 'none',
      },
      configuration.value.terrain,
      {
        createTileUrl: () => 'test-contour://tiles/{z}/{x}/{y}',
        setInteractionActive: () => undefined,
        getStatus: () => 'worker',
        getQueueState: () => ({
          executionMode: 'worker',
          activeCount: 0,
          queuedContourCount: 0,
          queueCapacity: 32,
        }),
        subscribeStatus: () => () => undefined,
        subscribeQueueState: () => () => undefined,
        subscribeMetrics: () => () => undefined,
        dispose: () => undefined,
      },
      new FakeTerrainShadowTileProvider(),
      {
        registerScene: () => undefined,
        createTileUrl: (sceneKey) =>
          `test-satellite-cog://tiles/${encodeURIComponent(sceneKey)}/{z}/{x}/{y}.webp`,
        dispose: () => undefined,
      },
      services.logger,
      services.idGenerator,
      services.sentinelQueryDiagnostics,
      services.database,
    );
    controller.attach(map as unknown as MapLibreMap);

    await controller.applyScene(
      scene('scene-without-partition'),
      new AbortController().signal,
    );

    const raster = map.sources.get('sentinel-raster-a') as {
      readonly tiles: readonly string[];
    };
    expect(raster.tiles[0]).not.toContain('application_origin=');
  });

  it('removes the prior scene immediately when a replacement source fails', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('scene-a'), new AbortController().signal);
    map.sourceLoaded = false;

    const replacement = controller.applyScene(
      scene('scene-b'),
      new AbortController().signal,
    );
    map.fire('error', {
      sourceId: 'sentinel-raster-a',
      error: { message: 'private provider detail' },
    });

    await expect(replacement).resolves.toEqual({
      status: 'failed',
      problem: { code: 'tile-failed', reason: 'unknown', httpStatus: null },
    });
    expect(map.layers.has(sentinelMapLayerIds.rasterA)).toBe(false);
    expect(map.layers.has(sentinelMapLayerIds.rasterB)).toBe(false);
    expect(mapLayerStore.getState().appliedImagery).toMatchObject({
      status: 'failed',
      previousSceneKey: null,
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.vector[mapLayerIds.landcover]['fill-opacity'],
    );
    expect(JSON.stringify(services.logger.getEvents())).not.toContain(
      'private provider detail',
    );
  });

  it('does not let an aborted request remove the replacement that superseded it', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('scene-a'), new AbortController().signal);
    map.sourceLoaded = false;

    const staleController = new AbortController();
    const staleRequest = controller.applyScene(
      scene('scene-b'),
      staleController.signal,
    );
    staleController.abort();
    const currentRequest = controller.applyScene(
      scene('scene-c'),
      new AbortController().signal,
    );

    await expect(staleRequest).resolves.toEqual({ status: 'cancelled' });
    expect(map.layers.has(sentinelMapLayerIds.rasterA)).toBe(true);
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    map.sourceLoaded = true;
    map.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
      sourceDataType: 'content',
    });

    await expect(currentRequest).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedImagery).toMatchObject({
      status: 'ready',
      sceneId: 'scene-c',
    });
  });

  it('de-applies the current scene without writing scene data to preferences', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('scene-to-clear'), new AbortController().signal);

    expect(controller.clearScene()).toEqual({ status: 'success' });

    expect(controller.getAppliedScene()).toBeNull();
    expect(map.layers.has(sentinelMapLayerIds.rasterA)).toBe(false);
    expect(map.sources.has('sentinel-raster-a')).toBe(false);
    expect(map.layers.has(sentinelMapLayerIds.footprint)).toBe(false);
    expect(mapLayerStore.getState().appliedImagery).toEqual({ status: 'empty' });
    expect(mapLayerStore.getState().automaticAlternativeProviderState).toBe('inactive');
    await waitFor(async () => {
      await expect(services.database.settings.get('map.layers')).resolves.toBeDefined();
    });
    await expect(
      services.database.settings.get('map.layers'),
    ).resolves.not.toHaveProperty('value.appliedScene');
  });

  it('publishes the selected scene before its replacement raster finishes', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);
    const selectedScene = scene('selected-while-rendering');

    const application = controller.applyScene(
      selectedScene,
      new AbortController().signal,
    );

    expect(controller.getSelectedScene()).toEqual(selectedScene);
    expect(mapLayerStore.getState().selectedScene).toEqual(selectedScene);
    expect(mapLayerStore.getState().appliedImagery).toMatchObject({
      status: 'loading',
      sceneKey: 'sentinel-2-l2a:selected-while-rendering',
    });
    map.sourceLoaded = true;
    map.fire('sourcedata', { sourceId: 'sentinel-raster-a', isSourceLoaded: true });
    await expect(application).resolves.toEqual({ status: 'success' });
  });

  it('reports a safe actionable reason when the renderer rejects a tile request', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('scene-a'), new AbortController().signal);
    map.sourceLoaded = false;

    const replacement = controller.applyScene(
      scene('scene-b'),
      new AbortController().signal,
    );
    map.fire('error', {
      sourceId: 'sentinel-raster-a',
      error: {
        message:
          'AJAXError: 400 Bad Request: https://renderer.example/private-item-and-token',
      },
    });

    await expect(replacement).resolves.toEqual({
      status: 'failed',
      problem: { code: 'tile-failed', reason: 'http-client', httpStatus: 400 },
    });
    const diagnosticText = JSON.stringify(services.logger.getEvents());
    expect(diagnosticText).toContain('rejected these stretch values');
    expect(diagnosticText).not.toContain('private-item-and-token');
  });

  it('uses only the direct visual COG when direct rendering is selected', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    await expect(
      controller.setRenderingMode('direct', new AbortController().signal),
    ).resolves.toEqual({ status: 'success' });
    await expect(
      controller.applyScene(scene('direct-only'), new AbortController().signal),
    ).resolves.toEqual({ status: 'success' });

    const raster = map.sources.get('sentinel-raster-a') as {
      readonly tiles: readonly string[];
    };
    expect(raster.tiles).toEqual([
      expect.stringContaining('test-satellite-cog://tiles/'),
    ]);
    expect(raster.tiles[0]).not.toContain('titiler');
    expect(mapLayerStore.getState().automaticAlternativeProviderState).toBe('inactive');
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        satelliteRenderingMode: 'direct',
      });
    });
  });

  it('keeps direct rendering pending without imposing a render timeout', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.setRenderingMode('direct', new AbortController().signal);
    map.sourceLoaded = false;

    const request = controller.applyScene(
      scene('slow-direct-render'),
      new AbortController().signal,
    );
    expect(
      (
        map.layers.get(sentinelMapLayerIds.rasterA)?.paint as
          Record<string, unknown> | undefined
      )?.['raster-opacity'],
    ).toBe(1);
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(mapLayerStore.getState().appliedImagery.status).toBe('loading');
    controller.clearScene();
    await expect(request).resolves.toEqual({ status: 'cancelled' });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.vector[mapLayerIds.landcover]['fill-opacity'],
    );
  });

  it('draws a scene applied from Vector OSM above land cover while its tiles load', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('earlier-scene'), new AbortController().signal);
    expect(controller.setMapLayerPreset('vector-osm')).toEqual({ status: 'success' });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.vector[mapLayerIds.landcover]['fill-opacity'],
    );
    map.sourceLoaded = false;

    const request = controller.applyScene(
      scene('scene-from-vector'),
      new AbortController().signal,
    );
    expect(mapLayerStore.getState().visibility['satellite-imagery']).toBe(true);
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    controller.clearScene();
    await expect(request).resolves.toEqual({ status: 'cancelled' });
  });

  it('creates comparison tiles with the persisted rendering mode and imagery tuning', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    await controller.setRenderingTuning(
      { reflectanceMax: 6_250, gamma: 1.55, saturation: 1.25 },
      new AbortController().signal,
    );

    const autoTiles = controller.createSceneRasterTiles(scene('compare-a'));
    expect(autoTiles).toMatchObject({
      renderingMode: 'auto',
      directTileUrl: expect.stringContaining('test-satellite-cog://tiles/') as string,
    });
    expect(autoTiles?.tileUrl).toContain('rescale=0%2C6250');
    expect(autoTiles?.tileUrl).toContain('Gamma%20RGB%201.55');
    expect(autoTiles?.tileUrl).toContain('Saturation%201.25');

    await controller.setRenderingMode('direct', new AbortController().signal);
    const directTiles = controller.createSceneRasterTiles(scene('compare-a'));
    expect(directTiles?.renderingMode).toBe('direct');
    expect(directTiles?.tileUrl).toBe(directTiles?.directTileUrl);

    expect(
      controller.createSceneRasterTiles({
        ...scene('compare-without-cog'),
        visualAsset: { kind: 'unavailable' },
      }),
    ).toBeNull();
  });

  it('falls back to direct rendering only for throttled or unanswered Sentinel tiles', () => {
    const tileUrl = 'https://titiler.example.test/tiles/{z}/{x}/{y}.png?item=a';
    const failure = (error: Record<string, unknown>, sourceId?: string) =>
      ({
        type: 'error',
        error: { message: 'AJAXError', ...error },
        ...(sourceId === undefined ? {} : { sourceId }),
      }) as unknown as MapLibreErrorEvent;

    expect(
      isSentinelDirectFallbackError(
        failure({ status: 429 }, 'sentinel-raster-a'),
        'sentinel-raster-a',
        tileUrl,
      ),
    ).toBe(true);
    expect(
      isSentinelDirectFallbackError(
        failure({ status: 0 }),
        'sentinel-raster-a',
        tileUrl,
      ),
    ).toBe(true);
    expect(
      isSentinelDirectFallbackError(
        failure({
          status: 0,
          url: 'https://titiler.example.test/tiles/9/1/2.png?item=a',
        }),
        'sentinel-raster-a',
        tileUrl,
      ),
    ).toBe(true);
    expect(
      isSentinelDirectFallbackError(
        failure({ status: 429 }, 'basemap-vector'),
        'sentinel-raster-a',
        tileUrl,
      ),
    ).toBe(false);
    expect(
      isSentinelDirectFallbackError(
        failure({ status: 0, url: 'https://tiles.example.test/planet/9/1/2.pbf' }),
        'sentinel-raster-a',
        tileUrl,
      ),
    ).toBe(false);
    expect(
      isSentinelDirectFallbackError(
        failure({ status: 503 }, 'sentinel-raster-a'),
        'sentinel-raster-a',
        tileUrl,
      ),
    ).toBe(false);
  });

  it('keeps server mode on TiTiler without direct fallback', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.setRenderingMode('server', new AbortController().signal);
    await controller.applyScene(scene('scene-a'), new AbortController().signal);
    map.sourceLoaded = false;

    const replacement = controller.applyScene(
      scene('server-only'),
      new AbortController().signal,
    );
    expect(
      map.paintProperties.get(`${sentinelMapLayerIds.rasterA}.raster-opacity`),
    ).toBe(1);
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    map.fire('error', {
      sourceId: 'sentinel-raster-a',
      error: { message: 'AJAXError: Too Many Requests', status: 429 },
    });

    await expect(replacement).resolves.toEqual({
      status: 'failed',
      problem: { code: 'tile-failed', reason: 'rate-limit', httpStatus: 429 },
    });
    expect(map.directRasterSourceAdds).toBe(0);
    expect(map.refreshTilesCalls).toHaveLength(0);
  });

  it('cancels and restarts an in-flight scene when rendering mode changes', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const savePreferences = vi
      .spyOn(services.database, 'saveMapLayerPreferences')
      .mockResolvedValue(undefined);
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    map.sourceLoaded = false;

    const initial = controller.applyScene(
      scene('midflight-mode-change'),
      new AbortController().signal,
    );
    const switched = controller.setRenderingMode(
      'direct',
      new AbortController().signal,
    );

    await expect(initial).resolves.toEqual({ status: 'cancelled' });
    expect(savePreferences).toHaveBeenCalledWith(
      expect.objectContaining({ satelliteRenderingMode: 'direct' }),
    );
    const raster = map.sources.get('sentinel-raster-a') as {
      readonly tiles: readonly string[];
    };
    expect(raster.tiles).toEqual([
      expect.stringContaining('test-satellite-cog://tiles/'),
    ]);
    map.sourceLoaded = true;
    map.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
      sourceDataType: 'content',
    });
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(switched).resolves.toEqual({ status: 'success' });
    expect(controller.getRenderingMode()).toBe('direct');
    expect(controller.getAppliedScene()?.id).toBe('midflight-mode-change');
  });

  it('removes the active provider layer before rendering the same scene in another mode', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(
      scene('provider-mode-change'),
      new AbortController().signal,
    );
    map.sourceLoaded = false;

    const switched = controller.setRenderingMode(
      'direct',
      new AbortController().signal,
    );

    expect(map.layers.has(sentinelMapLayerIds.rasterA)).toBe(true);
    expect(map.layers.has(sentinelMapLayerIds.rasterB)).toBe(false);
    expect(map.sources.has('sentinel-raster-a')).toBe(true);
    expect(map.sources.has('sentinel-raster-b')).toBe(false);
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    map.sourceLoaded = true;
    map.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
      sourceDataType: 'content',
    });
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(switched).resolves.toEqual({ status: 'success' });
    expect(controller.getAppliedScene()?.id).toBe('provider-mode-change');
  });

  it('marks late unscoped direct-render errors as expected after switching to auto', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.setRenderingMode('direct', new AbortController().signal);
    await controller.applyScene(scene('direct-to-auto'), new AbortController().signal);

    await controller.setRenderingMode('auto', new AbortController().signal);
    const lateError = {
      error: { message: 'Failed to load canceled custom protocol tile.' },
    } as unknown as Parameters<typeof controller.isExpectedRasterCancellation>[0];
    expect(controller.isExpectedRasterCancellation(lateError)).toBe(true);
    await vi.advanceTimersByTimeAsync(5_001);
    expect(controller.isExpectedRasterCancellation(lateError)).toBe(false);
  });

  it('switches a CORS-opaque TiTiler failure to direct visual imagery', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('scene-a'), new AbortController().signal);
    map.sourceLoaded = false;

    const replacement = controller.applyScene(
      scene('scene-b'),
      new AbortController().signal,
    );
    map.fire('error', {
      sourceId: 'sentinel-raster-a',
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
      error: { message: 'AJAXError: Failed to fetch', status: 0 },
    });
    await Promise.resolve();

    expect(map.refreshTilesCalls).toHaveLength(0);
    expect(map.directRasterSourceAdds).toBe(1);
    expect(
      map.paintProperties.get(`${sentinelMapLayerIds.rasterA}.raster-opacity`),
    ).toBe(1);
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    expect(
      (map.sources.get('sentinel-raster-a') as { readonly tiles: readonly string[] })
        .tiles[0],
    ).toContain('test-satellite-cog://tiles/');

    map.sourceLoaded = true;
    map.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
      sourceDataType: 'content',
      // MapLibre can request a different tile set after switching templates.
      tile: { tileID: { canonical: { x: 61, y: 92, z: 11 } } },
    });
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(replacement).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedImagery).toMatchObject({
      status: 'ready',
      sceneId: 'scene-b',
    });
  });

  it('switches a source-less TiTiler 429 to direct visual imagery', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('scene-a'), new AbortController().signal);
    map.sourceLoaded = false;

    const replacement = controller.applyScene(
      scene('scene-b'),
      new AbortController().signal,
    );
    const rendererTemplate = (
      map.sources.get('sentinel-raster-a') as { readonly tiles: readonly string[] }
    ).tiles[0];
    if (rendererTemplate === undefined) {
      throw new Error('Expected the staging Sentinel raster template.');
    }
    const failureEvent = {
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
      error: { message: 'AJAXError: Too Many Requests', status: 429 },
    };
    map.fire('error', failureEvent);
    await Promise.resolve();

    expect(map.refreshTilesCalls).toHaveLength(0);
    expect(map.directRasterSourceAdds).toBe(1);
    expect(
      controller.handleRasterSourceFailure(
        failureEvent as unknown as MapLibreErrorEvent,
      ),
    ).toEqual({
      state: 'alternative-provider',
      retryAttempt: 0,
      retryDelayMs: 0,
    });
    expect(map.directRasterSourceAdds).toBe(1);
    expect(
      controller.handleRasterSourceFailure({
        error: {
          message: 'AJAXError: Too Many Requests',
          status: 429,
          url: rendererTemplate
            .replace('{z}', '12')
            .replace('{x}', '123')
            .replace('{y}', '456'),
        },
      } as unknown as MapLibreErrorEvent),
    ).toEqual({
      state: 'alternative-provider',
      retryAttempt: 0,
      retryDelayMs: 0,
    });
    expect(map.directRasterSourceAdds).toBe(1);
    map.sourceLoaded = true;
    map.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
      sourceDataType: 'content',
      // The replacement template is allowed to settle with a different tile set.
      tile: { tileID: { canonical: { x: 61, y: 92, z: 11 } } },
    });
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(replacement).resolves.toEqual({ status: 'success' });
    expect(controller.getAppliedScene()?.id).toBe('scene-b');
    expect(mapLayerStore.getState().automaticAlternativeProviderState).toBe('active');
  });

  it('switches to direct imagery after bounded TiTiler retries are exhausted', async () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('scene-a'), new AbortController().signal);
    map.sourceLoaded = false;

    const replacement = controller.applyScene(
      scene('scene-b'),
      new AbortController().signal,
    );
    const event = {
      sourceId: 'sentinel-raster-a',
      error: { message: 'AJAXError: Service Unavailable', status: 503 },
    };
    map.fire('error', event);
    await vi.advanceTimersByTimeAsync(1_000);
    map.fire('error', event);
    await vi.advanceTimersByTimeAsync(2_000);
    map.fire('error', event);
    await vi.advanceTimersByTimeAsync(4_000);
    map.fire('error', event);
    expect(map.directRasterSourceAdds).toBe(1);
    map.sourceLoaded = true;
    map.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
      sourceDataType: 'content',
    });
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(replacement).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedImagery).toMatchObject({
      status: 'ready',
      sceneId: 'scene-b',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(map.refreshTilesCalls).toHaveLength(3);
    expect(mapLayerStore.getState().automaticAlternativeProviderState).toBe('active');
  });

  it('restores presentation preferences without restoring satellite imagery', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    await services.database.saveMapLayerPreferences({
      visibility: {
        'google-satellite': false,
        'bing-satellite': false,
        'esri-satellite': false,
        'napr-orthophoto': false,
        'soviet-topographic': false,
        'satellite-imagery': false,
        'scene-footprint': true,
        'terrain-relief': false,
        'elevation-isolines': false,
        'natural-features': true,
        'natural-feature-patterns': true,
        'restricted-areas': false,
        'protected-areas': false,
        'detail-context': true,
        'hiking-paths': true,
        roads: false,
        'places-and-pois': true,
        'imported-tracks': false,
        'track-elevation-gradient': false,
        'ski-runs': false,
      },
      naturalFeaturePatternsIn3d: false,
      trackTimeMarkers: false,
      borderZones: false,
      alwaysShowBorderZones: true,
      openStreetMapOpacity: 0.55,
      importedTrackOpacity: 0.6,
      weatherMapOpacity: 0.7,
      satelliteRenderingMode: 'auto',
      renderingTuning: { reflectanceMax: 6_500, gamma: 1.6, saturation: 1.2 },
      terrainOverlays: {
        contourIntervalMeters: 25,
        shadeAboveSatellite: true,
        demTileSize: 256,
      },
      reliefShadingStyle: 'sun-shadows',
      sunShadowNoticePending: true,
      sunShadowStartTime: { anchor: 'sunset', offsetMinutes: -60 },
    });
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    await controller.restorePersistedState();

    expect(map.sources.has('sentinel-raster-a')).toBe(false);
    expect(map.visibility.get(mapLayerIds.roads)).toBe('none');
    expect(map.visibility.get(mapLayerIds.restrictedAreas)).toBe('none');
    expect(map.visibility.get(mapLayerIds.protectedAreaOutlines)).toBe('none');
    expect(map.visibility.get(terrainOverlayLayerIds.reliefShade)).toBe('none');
    // Sun shadows are a relief shading style, so hidden relief draws neither.
    expect(map.layers.has(terrainOverlayLayerIds.sunShadow)).toBe(false);
    expect(mapLayerStore.getState().sunShadow).toMatchObject({
      enabled: true,
      noticePending: true,
      startTime: { anchor: 'sunset', offsetMinutes: -60 },
    });
    expect(map.visibility.get(terrainOverlayLayerIds.contourMinor)).toBe('none');
    expect(mapLayerStore.getState()).toMatchObject({
      visibility: {
        'satellite-imagery': false,
        roads: false,
        'imported-tracks': false,
        'track-elevation-gradient': false,
      },
      importedTrackOpacity: 0.6,
      trackTimeMarkers: false,
      borderZones: false,
      alwaysShowBorderZones: true,
      weatherMap: { opacity: 0.7 },
      appliedImagery: { status: 'empty' },
    });
    expect(controller.getRenderingTuning()).toEqual({
      reflectanceMax: 6_500,
      gamma: 1.6,
      saturation: 1.2,
    });
    expect(controller.getTerrainOverlayPreferences()).toEqual({
      contourIntervalMeters: 25,
      shadeAboveSatellite: true,
      demTileSize: 256,
    });
  });

  it('normalizes persisted Google and Sentinel visibility to Google-only', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    await services.database.saveMapLayerPreferences({
      visibility: {
        ...mapLayerStore.getState().visibility,
        'google-satellite': true,
        'satellite-imagery': true,
        'napr-orthophoto': true,
      },
      naturalFeaturePatternsIn3d: false,
      trackTimeMarkers: true,
      borderZones: true,
      alwaysShowBorderZones: false,
      openStreetMapOpacity: mapLayerStore.getState().openStreetMapOpacity,
      importedTrackOpacity: mapLayerStore.getState().importedTrackOpacity,
      weatherMapOpacity: mapLayerStore.getState().weatherMap.opacity,
      satelliteRenderingMode: controller.getRenderingMode(),
      renderingTuning: controller.getRenderingTuning(),
      terrainOverlays: controller.getTerrainOverlayPreferences(),
      reliefShadingStyle: 'hillshade',
      sunShadowNoticePending: false,
      sunShadowStartTime: defaultSunShadowStartTime,
    });
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    const savePreferences = vi.spyOn(services.database, 'saveMapLayerPreferences');
    await controller.restorePersistedState();

    expect(map.visibility.get(satelliteBasemapLayerIds.imagery)).toBe('visible');
    expect(mapLayerStore.getState().visibility).toMatchObject({
      'google-satellite': true,
      'napr-orthophoto': false,
      'satellite-imagery': false,
    });
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        visibility: { 'google-satellite': true, 'satellite-imagery': false },
      });
    });
    expect(savePreferences).toHaveBeenCalledTimes(1);
  });

  it('restores stored layers once so a later layer choice survives another restore call', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    await services.database.saveMapLayerPreferences({
      visibility: { ...mapLayerStore.getState().visibility, 'google-satellite': true },
      naturalFeaturePatternsIn3d: false,
      trackTimeMarkers: true,
      borderZones: true,
      alwaysShowBorderZones: false,
      openStreetMapOpacity: mapLayerStore.getState().openStreetMapOpacity,
      importedTrackOpacity: mapLayerStore.getState().importedTrackOpacity,
      weatherMapOpacity: mapLayerStore.getState().weatherMap.opacity,
      satelliteRenderingMode: controller.getRenderingMode(),
      renderingTuning: controller.getRenderingTuning(),
      terrainOverlays: controller.getTerrainOverlayPreferences(),
      reliefShadingStyle: 'hillshade',
      sunShadowNoticePending: false,
      sunShadowStartTime: defaultSunShadowStartTime,
    });
    // Keep the stored Google choice so a repeated load would visibly revert Esri.
    vi.spyOn(services.database, 'saveMapLayerPreferences').mockResolvedValue(undefined);
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    await controller.restorePersistedState();
    expect(controller.setMapLayerPreset('esri-satellite').status).toBe('success');
    await controller.restorePersistedState();

    expect(mapLayerStore.getState().visibility).toMatchObject({
      'google-satellite': false,
      'esri-satellite': true,
    });
  });

  it('does not restore legacy persisted imagery after the map style becomes ready', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    await services.database.saveMapLayerPreferences({
      visibility: mapLayerStore.getState().visibility,
      naturalFeaturePatternsIn3d: false,
      trackTimeMarkers: true,
      borderZones: true,
      alwaysShowBorderZones: false,
      openStreetMapOpacity: mapLayerStore.getState().openStreetMapOpacity,
      importedTrackOpacity: mapLayerStore.getState().importedTrackOpacity,
      weatherMapOpacity: mapLayerStore.getState().weatherMap.opacity,
      satelliteRenderingMode: 'auto',
      renderingTuning: controller.getRenderingTuning(),
      terrainOverlays: controller.getTerrainOverlayPreferences(),
      reliefShadingStyle: 'hillshade',
      sunShadowNoticePending: false,
      sunShadowStartTime: defaultSunShadowStartTime,
    });
    const map = new FakeLayerMap();
    map.styleLoaded = false;
    controller.attach(map as unknown as MapLibreMap);

    await controller.restorePersistedState();

    expect(map.sources.has('sentinel-raster-a')).toBe(false);
    expect(
      services.logger
        .getEvents()
        .filter((event) => event.name === 'satellite.imagery.apply-failed'),
    ).toHaveLength(0);

    map.styleLoaded = true;
    controller.attach(map as unknown as MapLibreMap);
    expect(mapLayerStore.getState().appliedImagery).toEqual({ status: 'empty' });
  });

  it('atomically reapplies and persists user imagery stretch values', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    await controller.applyScene(scene('tuned-scene'), new AbortController().signal);

    await expect(
      controller.setRenderingTuning(
        { reflectanceMax: 6_250, gamma: 1.55, saturation: 1.25 },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ status: 'success' });

    const raster = map.sources.get('sentinel-raster-b') as {
      readonly tiles: readonly string[];
    };
    expect(raster.tiles[0]).toContain('rescale=0%2C6250');
    expect(raster.tiles[0]).toContain('Gamma%20RGB%201.55');
    expect(raster.tiles[0]).toContain('Saturation%201.25');
    await waitFor(async () => {
      await expect(services.database.loadMapLayerPreferences()).resolves.toMatchObject({
        renderingTuning: { reflectanceMax: 6_250, gamma: 1.55, saturation: 1.25 },
      });
    });
  });

  it('renders global and active-track markers through one data-driven symbol layer', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const createIcon = vi
      .spyOn(markerCatalog, 'createMarkerIconImage')
      .mockResolvedValue({} as HTMLImageElement);
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const markers: readonly SavedMarker[] = [
      {
        schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
        id: 'bravo',
        name: 'Bravo',
        normalizedName: 'bravo',
        coordinate: [44.9, 41.8],
        elevationMeters: null,
        iconKey: 'hiking',
        colorKey: 'red',
        createdAt: '2026-07-20T00:00:00.000Z',
        updatedAt: '2026-07-20T00:00:00.000Z',
      },
      {
        schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
        id: 'alpha',
        name: 'Alpha',
        normalizedName: 'alpha',
        coordinate: [44.8, 41.7],
        elevationMeters: null,
        iconKey: 'place',
        colorKey: 'blue',
        createdAt: '2026-07-19T00:00:00.000Z',
        updatedAt: '2026-07-19T00:00:00.000Z',
      },
      {
        schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
        id: 'charlie',
        name: 'Charlie',
        normalizedName: 'charlie',
        coordinate: [44.7, 41.6],
        elevationMeters: null,
        iconKey: 'hiking',
        colorKey: 'red',
        createdAt: '2026-07-18T00:00:00.000Z',
        updatedAt: '2026-07-18T00:00:00.000Z',
      },
    ];
    const trackMarkers: readonly TrackMarker[] = [
      {
        id: 'alpha',
        name: 'Track summit',
        coordinate: [44.6, 41.5],
      },
    ];

    map.setDataSourceIds.splice(0);
    controller.setSavedMarkers(markers);
    await waitFor(() => {
      expect(createIcon).toHaveBeenCalledTimes(2);
      expect(
        [...map.images.keys()].filter((id) => id.startsWith('saved-marker-')).sort(),
      ).toEqual(['saved-marker-hiking-red', 'saved-marker-place-blue']);
    });
    // One push for the marker change and one for the whole icon batch, not one per icon.
    expect(map.setDataSourceIds).toEqual([
      mapSourceIds.savedMarkers,
      mapSourceIds.savedMarkers,
    ]);
    map.fire('styledata', {});
    expect(map.setDataSourceIds).toHaveLength(2);
    controller.setTrackMarkers(trackMarkers);
    await waitFor(() => {
      expect(createIcon).toHaveBeenCalledTimes(2);
      expect(
        [...map.images.keys()].filter((id) => id.startsWith('saved-marker-')).sort(),
      ).toEqual(['saved-marker-hiking-red', 'saved-marker-place-blue']);
    });
    const source = map.sources.get(mapSourceIds.savedMarkers) as {
      readonly data: { readonly features: readonly { readonly properties: unknown }[] };
    };
    expect(source.data.features.map((feature) => feature.properties)).toEqual([
      {
        id: 'alpha',
        name: 'Alpha',
        iconKey: 'place',
        colorKey: 'blue',
        kind: 'saved',
      },
      {
        id: 'bravo',
        name: 'Bravo',
        iconKey: 'hiking',
        colorKey: 'red',
        kind: 'saved',
      },
      {
        id: 'charlie',
        name: 'Charlie',
        iconKey: 'hiking',
        colorKey: 'red',
        kind: 'saved',
      },
      {
        id: 'alpha',
        name: 'Track summit',
        iconKey: 'place',
        colorKey: 'blue',
        kind: 'track',
      },
    ]);
    expect(map.layers.get(savedMarkerLayerIds.symbols)).toMatchObject({
      layout: {
        'icon-image': [
          'concat',
          'saved-marker-',
          ['get', 'iconKey'],
          '-',
          ['get', 'colorKey'],
        ],
        'icon-size': ['case', ['==', ['get', 'kind'], 'track'], 0.56, 0.7],
        'icon-anchor': 'bottom',
        'icon-allow-overlap': true,
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['case', ['==', ['get', 'kind'], 'track'], 11, 12],
        'text-anchor': 'top',
        'text-offset': [
          'case',
          ['==', ['get', 'kind'], 'track'],
          ['literal', [0, 0.12]],
          ['literal', [0, 0.2]],
        ],
        'text-allow-overlap': true,
      },
      paint: {
        'text-halo-color': '#FFFFFF',
        'text-halo-width': 2,
        'text-halo-blur': 0.5,
      },
    });
    expect(map.getLayersOrder().at(-1)).toBe(savedMarkerLayerIds.symbols);

    controller.setTrackMarkers(
      trackMarkers.map((marker) => ({ ...marker, passageTime: '11:30' })),
    );
    expect(map.sources.get(mapSourceIds.savedMarkers)).toHaveProperty(
      'data.features.3',
      {
        type: 'Feature',
        id: 'track:alpha',
        properties: {
          id: 'alpha',
          name: 'Track summit · 11:30',
          iconKey: 'place',
          colorKey: 'blue',
          kind: 'track',
        },
        geometry: { type: 'Point', coordinates: [44.6, 41.5] },
      },
    );
    controller.setTrackMarkers(
      trackMarkers.map((marker) => ({ ...marker, passageTime: '27:45' })),
    );
    expect(map.sources.get(mapSourceIds.savedMarkers)).toHaveProperty(
      'data.features.3.properties.name',
      'Track summit · 27:45',
    );
    controller.setTrackMarkers(trackMarkers);
    expect(map.sources.get(mapSourceIds.savedMarkers)).toHaveProperty(
      'data.features.3.properties.name',
      'Track summit',
    );
    expect(trackMarkers[0]).toEqual({
      id: 'alpha',
      name: 'Track summit',
      coordinate: [44.6, 41.5],
    });

    controller.setSavedMarkers([]);
    const trackOnlySource = map.sources.get(mapSourceIds.savedMarkers) as {
      readonly data: { readonly features: readonly { readonly properties: unknown }[] };
    };
    expect(trackOnlySource.data.features.map((feature) => feature.properties)).toEqual([
      {
        id: 'alpha',
        name: 'Track summit',
        iconKey: 'place',
        colorKey: 'blue',
        kind: 'track',
      },
    ]);

    controller.setTrackMarkers([]);
    const emptySource = map.sources.get(mapSourceIds.savedMarkers) as {
      readonly data: { readonly features: readonly unknown[] };
    };
    expect(emptySource.data.features).toEqual([]);
  });
  it('applies unique mosaic sources with oldest imagery below newer imagery', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const newest = scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z');
    const older = scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z');

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const result = await controller.applyMosaic(
      [newest, older],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );

    expect(result).toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'ready',
      selectedDate: '2026-07-20',
      sceneKeys: ['sentinel-2-l2a:newest', 'sentinel-2-l2a:older'],
      coveragePercent: 100,
    });
    expect(
      [...map.layers.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.layer),
      ),
    ).toEqual([
      `${sentinelMosaicIdPrefixes.layer}2`,
      `${sentinelMosaicIdPrefixes.layer}1`,
    ]);

    map.fire('styledata', {});
    map.moves.splice(0);
    map.fire('styledata', {});
    map.fire('styledata', {});
    expect(map.moves).toEqual([]);

    map.removeLayer(`${sentinelMosaicIdPrefixes.layer}2`);
    map.fire('styledata', {});
    expect(
      map
        .getLayersOrder()
        .filter((id) => id.startsWith(sentinelMosaicIdPrefixes.layer)),
    ).toEqual([
      `${sentinelMosaicIdPrefixes.layer}2`,
      `${sentinelMosaicIdPrefixes.layer}1`,
    ]);
  });

  it('starts every Mosaic source before waiting for tile readiness', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);
    const source1 = `${sentinelMosaicIdPrefixes.source}1`;
    const source2 = `${sentinelMosaicIdPrefixes.source}2`;

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const application = controller.applyMosaic(
      [
        scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z'),
        scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z'),
      ],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );

    expect(map.sources.has(source1)).toBe(true);
    expect(map.sources.has(source2)).toBe(true);
    for (const layerId of [
      `${sentinelMosaicIdPrefixes.layer}1`,
      `${sentinelMosaicIdPrefixes.layer}2`,
    ]) {
      expect(
        (map.layers.get(layerId)?.paint as Record<string, unknown> | undefined)?.[
          'raster-opacity'
        ],
      ).toBe(1);
    }
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.satellite[mapLayerIds.landcover]['fill-opacity'],
    );
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'loading',
      renderProgress: { renderedSceneCount: 0, totalSceneCount: 2 },
    });

    map.fire('sourcedata', {
      sourceId: source1,
      sourceDataType: 'content',
      isSourceLoaded: false,
    });
    expect(map.sources.has(source2)).toBe(true);
    map.fire('sourcedata', {
      sourceId: source2,
      sourceDataType: 'content',
      isSourceLoaded: true,
    });
    await vi.waitFor(() => {
      expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
        status: 'loading',
        renderProgress: { renderedSceneCount: 1, totalSceneCount: 2 },
      });
    });

    map.fire('sourcedata', {
      sourceId: source1,
      sourceDataType: 'content',
      isSourceLoaded: true,
    });
    await expect(application).resolves.toEqual({ status: 'success' });
  });

  it('waits for retained Mosaic sources to render the moved viewport', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const source1 = `${sentinelMosaicIdPrefixes.source}1`;
    const source2 = `${sentinelMosaicIdPrefixes.source}2`;
    const scenes = [
      scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z'),
      scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z'),
    ];

    controller.beginMosaic('2026-07-20', mosaicViewport);
    await expect(
      controller.applyMosaic(
        scenes,
        mosaicViewport,
        '2026-07-20',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ status: 'success' });

    map.sourceLoaded = false;
    controller.beginMosaic('2026-07-20', mosaicViewport);
    const refresh = controller.applyMosaic(
      scenes,
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );

    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'loading',
      renderProgress: { renderedSceneCount: 0, totalSceneCount: 2 },
    });

    map.fire('sourcedata', {
      sourceId: source1,
      isSourceLoaded: true,
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
    });
    await vi.waitFor(() => {
      expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
        status: 'loading',
        renderProgress: { renderedSceneCount: 1, totalSceneCount: 2 },
      });
    });

    map.fire('sourcedata', {
      sourceId: source2,
      isSourceLoaded: true,
      tile: { tileID: { canonical: { x: 124, y: 456, z: 12 } } },
    });
    await expect(refresh).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedMosaic.status).toBe('ready');
  });

  it('observes Mosaic readiness reached while source listeners attach', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);
    map.loadSourceOnNextSourceDataSubscription = true;

    controller.beginMosaic('2026-07-20', mosaicViewport);

    await expect(
      controller.applyMosaic(
        [scene('race', [44, 42, 45, 43])],
        mosaicViewport,
        '2026-07-20',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedMosaic.status).toBe('ready');
  });

  it('does not restore render progress after a pending Mosaic is cleared', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const application = controller.applyMosaic(
      [scene('pending-a', [44, 42, 45, 43]), scene('pending-b', [45, 42, 46, 43])],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'loading',
      renderProgress: { renderedSceneCount: 0, totalSceneCount: 2 },
    });

    controller.clearMosaic();

    await expect(application).resolves.toEqual({ status: 'cancelled' });
    expect(mapLayerStore.getState().appliedMosaic).toEqual({ status: 'empty' });
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toHaveLength(0);
  });

  it('attributes a late source-less Mosaic error to its rendered item URL', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);
    const source1 = `${sentinelMosaicIdPrefixes.source}1`;
    const source2 = `${sentinelMosaicIdPrefixes.source}2`;

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const application = controller.applyMosaic(
      [
        scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z'),
        scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z'),
      ],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    const source1Value = map.sources.get(source1);
    if (
      typeof source1Value !== 'object' ||
      source1Value === null ||
      !('tiles' in source1Value) ||
      !Array.isArray(source1Value.tiles) ||
      typeof source1Value.tiles[0] !== 'string'
    ) {
      throw new Error('Expected the first Mosaic raster source template.');
    }
    const source1Template = source1Value.tiles[0];

    map.fire('sourcedata', {
      sourceId: source1,
      sourceDataType: 'content',
      isSourceLoaded: true,
    });

    expect(
      controller.getRasterSourceId({
        error: {
          message: 'AJAXError: Too Many Requests',
          status: 429,
          url: source1Template
            .replace('{z}', '10')
            .replace('{x}', '632')
            .replace('{y}', '383'),
        },
      } as unknown as MapLibreErrorEvent),
    ).toBe(source1);

    map.fire('sourcedata', {
      sourceId: source2,
      sourceDataType: 'content',
      isSourceLoaded: true,
    });
    await expect(application).resolves.toEqual({ status: 'success' });
  });

  it('rejects an over-budget mosaic before allocating native raster sources', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const candidates = Array.from(
      { length: maximumSatelliteMosaicSceneCount + 1 },
      (_, index) =>
        scene(`candidate-${String(index)}`, [
          44 + index / 100,
          42,
          44.5 + index / 100,
          42.5,
        ]),
    );

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const result = await controller.applyMosaic(
      candidates,
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );

    expect(result).toEqual({
      status: 'failed',
      problem: { code: 'too-many-scenes' },
    });
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toHaveLength(0);
    expect(
      [...map.layers.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.layer),
      ),
    ).toHaveLength(0);
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'failed',
      sceneKeys: [],
      coveragePercent: 0,
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.vector[mapLayerIds.landcover]['fill-opacity'],
    );
  });

  it('restores vector paints when an initial Mosaic cannot add a raster source', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    map.failNextRasterSourceAdd = true;

    controller.beginMosaic('2026-07-20', mosaicViewport);
    await expect(
      controller.applyMosaic(
        [scene('unavailable')],
        mosaicViewport,
        '2026-07-20',
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ status: 'failed' });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.vector[mapLayerIds.landcover]['fill-opacity'],
    );
  });

  it('restores vector paints when an initial Mosaic has no scenes', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);

    controller.beginMosaic('2026-07-20', mosaicViewport);
    await expect(
      controller.applyMosaic(
        [],
        mosaicViewport,
        '2026-07-20',
        new AbortController().signal,
      ),
    ).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'ready',
      sceneKeys: [],
    });
    expect(map.paintProperties.get(`${mapLayerIds.landcover}.fill-opacity`)).toBe(
      mapVisualModePaint.vector[mapLayerIds.landcover]['fill-opacity'],
    );
  });

  it('retains ready imagery and actual coverage when a mosaic replacement fails', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const original = scene('original', [44, 42, 45, 43]);
    const replacement = scene('replacement', [44, 42, 45, 43]);

    controller.beginMosaic('2026-07-20', mosaicViewport);
    await controller.applyMosaic(
      [original],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    map.failNextRasterSourceAdd = true;
    controller.beginMosaic('2026-07-21', mosaicViewport);
    const result = await controller.applyMosaic(
      [replacement],
      mosaicViewport,
      '2026-07-21',
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'failed' });
    const appliedMosaic = mapLayerStore.getState().appliedMosaic;
    expect(appliedMosaic).toMatchObject({
      status: 'failed',
      selectedDate: '2026-07-21',
      sceneKeys: ['sentinel-2-l2a:original'],
    });
    expect(
      appliedMosaic.status === 'empty' ? 0 : appliedMosaic.coveragePercent,
    ).toBeCloseTo(50, 5);
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toEqual([`${sentinelMosaicIdPrefixes.source}1`]);
  });

  it('prunes nonintersecting mosaic entries and clears every source on mode switches', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const left = scene('left', [44, 42, 45, 43]);
    const right = scene('right', [45, 42, 46, 43]);

    controller.beginMosaic('2026-07-20', mosaicViewport);
    await controller.applyMosaic(
      [left, right],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    const leftViewport = {
      bounds: { west: 44, south: 42, east: 45, north: 43 },
      center: { longitude: 44.5, latitude: 42.5 },
    } as const;
    controller.pruneMosaic(leftViewport);

    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'ready',
      sceneKeys: ['sentinel-2-l2a:left'],
      coveragePercent: 100,
    });
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toHaveLength(1);

    await controller.applyScene(scene('single'), new AbortController().signal);
    expect(mapLayerStore.getState().appliedMosaic).toEqual({ status: 'empty' });
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toHaveLength(0);

    controller.beginMosaic('2026-07-20', mosaicViewport);
    expect(mapLayerStore.getState().selectedScene).toBeNull();
    expect(mapLayerStore.getState().appliedImagery).toEqual({ status: 'empty' });
  });

  it('reconciles every mosaic entry when the shared rendering mode changes', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    controller.beginMosaic('2026-07-20', mosaicViewport);
    await controller.applyMosaic(
      [scene('left', [44, 42, 45, 43]), scene('right', [45, 42, 46, 43])],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );

    const result = await controller.setRenderingMode(
      'direct',
      new AbortController().signal,
    );

    expect(result).toEqual({ status: 'success' });
    expect(map.directRasterSourceAdds).toBe(2);
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'ready',
      sceneKeys: ['sentinel-2-l2a:left', 'sentinel-2-l2a:right'],
    });
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toHaveLength(2);
  });

  it('attributes a terminal source-less error to one pending Mosaic source', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);
    const sourceId = `${sentinelMosaicIdPrefixes.source}1`;

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const application = controller.applyMosaic(
      [scene('only', [44, 42, 45, 43])],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    map.fire('error', {
      error: { message: 'AJAXError: Too Many Requests', status: 429 },
    });
    await Promise.resolve();

    expect(map.directRasterSourceAdds).toBe(1);
    map.sourceLoaded = true;
    map.fire('sourcedata', {
      sourceId,
      sourceDataType: 'content',
      isSourceLoaded: true,
    });
    await expect(application).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().automaticAlternativeProviderState).toBe('active');
  });

  it('fails every pending Mosaic source on an ambiguous terminal error', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const application = controller.applyMosaic(
      [
        scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z'),
        scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z'),
      ],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toHaveLength(2);

    map.fire('error', {
      error: { message: 'AJAXError: Too Many Requests', status: 429 },
    });

    await expect(application).resolves.toEqual({
      status: 'failed',
      problem: { code: 'tile-failed', reason: 'rate-limit', httpStatus: 429 },
    });
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toHaveLength(0);
  });

  it('fails mixed retained and staged Mosaic waits on an ambiguous terminal error', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    controller.attach(map as unknown as MapLibreMap);
    const retained = scene('retained', [44, 42, 45, 43]);

    controller.beginMosaic('2026-07-20', mosaicViewport);
    await controller.applyMosaic(
      [retained],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    map.sourceLoaded = false;
    controller.beginMosaic('2026-07-20', mosaicViewport);
    const refresh = controller.applyMosaic(
      [retained, scene('staged', [45, 42, 46, 43])],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );

    map.fire('error', {
      error: { message: 'AJAXError: Too Many Requests', status: 429 },
    });

    await expect(refresh).resolves.toMatchObject({ status: 'failed' });
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'failed',
      sceneKeys: ['sentinel-2-l2a:retained'],
    });
    expect(
      [...map.sources.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.source),
      ),
    ).toEqual([`${sentinelMosaicIdPrefixes.source}1`]);
  });

  it('keeps older staging imagery below newer imagery after direct fallback', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);
    controller.beginMosaic('2026-07-20', mosaicViewport);
    const application = controller.applyMosaic(
      [
        scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z'),
        scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z'),
      ],
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    const source1 = `${sentinelMosaicIdPrefixes.source}1`;
    const source2 = `${sentinelMosaicIdPrefixes.source}2`;

    expect(
      controller.handleRasterSourceFailure({
        sourceId: source2,
        error: { message: 'AJAXError: Too Many Requests', status: 429 },
      } as unknown as MapLibreErrorEvent),
    ).toEqual({
      state: 'alternative-provider',
      retryAttempt: 0,
      retryDelayMs: 0,
    });
    expect(
      [...map.layers.keys()].filter((id) =>
        id.startsWith(sentinelMosaicIdPrefixes.layer),
      ),
    ).toEqual([
      `${sentinelMosaicIdPrefixes.layer}2`,
      `${sentinelMosaicIdPrefixes.layer}1`,
    ]);

    map.sourceLoaded = true;
    for (const sourceId of [source1, source2]) {
      map.fire('sourcedata', {
        sourceId,
        sourceDataType: 'content',
        isSourceLoaded: true,
      });
    }
    await expect(application).resolves.toEqual({ status: 'success' });
  });

  it('restarts every pending Mosaic source when rendering mode changes', async () => {
    const services = createTestServices();
    const controller = services.mapLayers;
    if (controller === null) return;
    const map = new FakeLayerMap();
    map.sourceLoaded = false;
    controller.attach(map as unknown as MapLibreMap);
    const scenes = [
      scene('newest', [44, 42, 45, 43], '2026-07-20T10:00:00.000Z'),
      scene('older', [45, 42, 46, 43], '2026-07-19T10:00:00.000Z'),
    ];

    controller.beginMosaic('2026-07-20', mosaicViewport);
    const initialApplication = controller.applyMosaic(
      scenes,
      mosaicViewport,
      '2026-07-20',
      new AbortController().signal,
    );
    const modeChange = controller.setRenderingMode(
      'direct',
      new AbortController().signal,
    );

    await expect(initialApplication).resolves.toEqual({ status: 'cancelled' });
    const pendingSourceIds = [...map.sources.keys()].filter((id) =>
      id.startsWith(sentinelMosaicIdPrefixes.source),
    );
    expect(pendingSourceIds).toEqual([
      `${sentinelMosaicIdPrefixes.source}3`,
      `${sentinelMosaicIdPrefixes.source}4`,
    ]);
    expect(map.directRasterSourceAdds).toBe(2);

    map.sourceLoaded = true;
    for (const sourceId of pendingSourceIds) {
      map.fire('sourcedata', {
        sourceId,
        sourceDataType: 'content',
        isSourceLoaded: true,
      });
    }
    await expect(modeChange).resolves.toEqual({ status: 'success' });
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
      status: 'ready',
      sceneKeys: ['sentinel-2-l2a:newest', 'sentinel-2-l2a:older'],
    });
  });
});
