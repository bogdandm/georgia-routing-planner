import type { GeoJSONFeature, Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ElevationProvider,
  LoadedTerrainSampler,
  TerrainSamplerSource,
} from '@/application/ports/ElevationProvider';
import { defaultSunShadowStartTime } from '@/application/ports/MapLayerPreferencesRepository';
import { activateAppLocale } from '@/presentation/localization/appI18n';
import { MapLibreFacade } from '@/presentation/map/MapLibreFacade';
import type { MapLibreLayerController } from '@/presentation/map/MapLibreLayerController';
import type {
  MapViewportMovement,
  MapInteractionMode,
  TrackPointDragHandlers,
  TrackPointClick,
} from '@/presentation/map/MapFacade';
import {
  naprOrthophotoSourceIds,
  borderZoneLayerIds,
  routePlanLayerIds,
  sovietTopographicSourceIds,
  sentinelMosaicIdPrefixes,
  trackPointSelectionLayerIds,
} from '@/presentation/map/mapIds';
import { mapLayerStore, resetMapLayerStore } from '@/presentation/map/mapLayerStore';
import { runRenderBenchmark } from '@/presentation/map/renderBenchmark';
import type { TerrainShadowMetricsSnapshot } from '@/presentation/map/TerrainShadowTileProvider';
import {
  trackVideoCameraJump,
  type TrackVideoRoute,
} from '@/presentation/map/trackVideo';
import { createTestServices } from '@test/helpers/createTestServices';
import {
  applyTrackPathDrag,
  nearestTrackPathDragTarget,
  previewTrackPathDrag,
  setTrackPathLegMode,
  startTrackPathEdit,
  trackPathBendHandle,
  trackPathFromSegments,
  trackPathMapSections,
  trackPathSaveContent,
  undoTrackPathEdit,
  type TrackPath,
  type TrackPathDragTarget,
} from '@/presentation/tracks/trackPathEditor';

type TestListener = (event?: unknown) => void;

// Benchmark runs need real WebGL; facade tests drive only the facade around them.
vi.mock(import('@/presentation/map/renderBenchmark'), async (importOriginal) => ({
  ...(await importOriginal()),
  runRenderBenchmark: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  resetMapLayerStore();
});

class FakeNativeMap {
  readonly #listeners = new Map<string, Set<TestListener>>();
  readonly #canvas = document.createElement('canvas');
  public showTileBoundaries = false;
  public showCollisionBoxes = false;
  public sourceLoaded = true;
  public styleReady = false;
  public addSourceCalls = 0;
  public readonly terrainTileUpdates: string[][] = [];
  public readonly terrainValues: unknown[] = [];
  public readonly easeCalls: Record<string, unknown>[] = [];
  public readonly fitBoundsCalls: Record<string, unknown>[] = [];
  public readonly flyCalls: Record<string, unknown>[] = [];
  public readonly jumpCalls: Record<string, unknown>[] = [];
  public readonly queriedSourceLayers: string[] = [];
  public readonly sourceFeatures = new Map<string, readonly GeoJSONFeature[]>();
  public repaintCalls = 0;
  public terrainElevation: number | null = null;
  public initialTerrain: unknown = null;
  public moving = false;
  public renderWorldCopies = true;
  public projectedPoint = { x: 0, y: 0 };
  public renderedLayers: string[] = [
    routePlanLayerIds.direct,
    routePlanLayerIds.waypoints,
  ];
  public renderedFeatures: {
    layer: { id: string };
    properties: { kind: string };
  }[] = [
    { layer: { id: routePlanLayerIds.waypoints }, properties: { kind: 'anchor' } },
  ];
  public readonly queryRenderedFeatures = vi.fn(
    (_box: unknown, options: { readonly layers: readonly string[] }) =>
      this.renderedFeatures.filter((feature) =>
        options.layers.includes(feature.layer.id),
      ),
  );
  public padding = { top: 0, right: 0, bottom: 0, left: 0 };
  public cameraForBoundsPadding: FakeNativeMap['padding'] | null = null;
  public touchZoomRotate = { _touchRotate: { _isBelowThreshold: () => true } };
  readonly #sources = new Map<string, unknown>();
  #longitude = 44.8;
  #latitude = 41.7;
  #zoom = 8;
  #bearing = 12;
  #pitch = 35;
  #easeEventData: object = {};

  public on(type: string, listener: TestListener): this {
    const listeners = this.#listeners.get(type) ?? new Set<TestListener>();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
    return this;
  }

  public off(type: string, listener: TestListener): this {
    this.#listeners.get(type)?.delete(listener);
    return this;
  }

  public getCanvas(): HTMLCanvasElement {
    return this.#canvas;
  }

  public getCanvasContainer(): HTMLElement {
    return this.#canvas;
  }

  public getVerticalFieldOfView(): number {
    return 36.87;
  }

  public loaded(): boolean {
    return false;
  }

  public isMoving(): boolean {
    return this.moving;
  }

  public getStyle() {
    return {
      version: 8 as const,
      name: 'fixture-style',
      sources: Object.fromEntries(this.#sources),
      layers: [{ id: 'background', type: 'background' as const }],
    };
  }

  public getCenter() {
    return { lng: this.#longitude, lat: this.#latitude };
  }

  public getBounds() {
    return {
      getWest: () => 44.2,
      getSouth: () => 41.4,
      getEast: () => 45.4,
      getNorth: () => 42.2,
      contains: () => true,
    };
  }

  public getZoom(): number {
    return this.#zoom;
  }

  public getBearing(): number {
    return this.#bearing;
  }

  public getPitch(): number {
    return this.#pitch;
  }

  public unproject(
    _point: { readonly x: number; readonly y: number } | readonly [number, number],
  ) {
    return { lng: 44.65, lat: 42.67 };
  }

  public project(_lngLat: readonly [number, number]) {
    return this.projectedPoint;
  }

  public getPadding() {
    return this.padding;
  }

  public cameraForBounds(
    _bounds: unknown,
    options: { readonly padding: FakeNativeMap['padding'] },
  ) {
    this.cameraForBoundsPadding = options.padding;
    return { center: { lng: 0, lat: 0 }, zoom: 11.5, bearing: 0 };
  }

  public getSource(id: string): unknown {
    return this.#sources.get(id);
  }

  public getLayer(id: string): unknown {
    if (this.renderedLayers.includes(id)) return { id };
    return this.styleReady && id === 'basemap-background'
      ? { id, type: 'background' }
      : undefined;
  }

  public addSource(id: string, source: unknown): void {
    this.addSourceCalls += 1;
    this.#sources.set(
      id,
      id === 'terrain-dem'
        ? {
            ...(source as Record<string, unknown>),
            setTiles: (tiles: string[]) => {
              this.terrainTileUpdates.push(tiles);
            },
          }
        : source,
    );
  }

  public removeSource(id: string): void {
    this.#sources.delete(id);
  }

  public isSourceLoaded(): boolean {
    return this.sourceLoaded;
  }

  public setTerrain(value: unknown): void {
    this.terrainValues.push(value);
    this.fire('terrain');
  }

  public getRenderWorldCopies(): boolean {
    return this.renderWorldCopies;
  }

  public setRenderWorldCopies(value: boolean): void {
    this.renderWorldCopies = value;
  }

  public getTerrain(): unknown {
    return this.terrainValues.length === 0
      ? this.initialTerrain
      : this.terrainValues.at(-1);
  }

  public easeTo(options: Record<string, unknown>, eventData: object = {}): void {
    this.easeCalls.push(options);
    this.#easeEventData = eventData;
    const center = options.center;
    if (Array.isArray(center)) {
      this.#longitude = Number(center[0]);
      this.#latitude = Number(center[1]);
    }
    if (typeof options.zoom === 'number') this.#zoom = options.zoom;
    if (typeof options.bearing === 'number') this.#bearing = options.bearing;
    if (typeof options.pitch === 'number') this.#pitch = options.pitch;
    if (typeof options.padding === 'object') {
      this.padding = options.padding as FakeNativeMap['padding'];
    }
  }

  public fitBounds(_bounds: unknown, options: Record<string, unknown>): void {
    this.fitBoundsCalls.push(options);
  }

  public flyTo(options: Record<string, unknown>): void {
    this.flyCalls.push(options);
  }

  public jumpTo(options: Record<string, unknown>, eventData: object = {}): void {
    this.jumpCalls.push(options);
    this.easeTo(options, eventData);
    this.fire('movestart', eventData);
    this.fire('moveend', eventData);
  }

  public triggerRepaint(): void {
    this.repaintCalls += 1;
  }

  public queryTerrainElevation(): number | null {
    return this.terrainElevation;
  }

  public querySourceFeatures(
    _sourceId: string,
    options?: { readonly sourceLayer?: string },
  ): GeoJSONFeature[] {
    const sourceLayer = options?.sourceLayer;
    if (sourceLayer === undefined) return [];
    this.queriedSourceLayers.push(sourceLayer);
    return [...(this.sourceFeatures.get(sourceLayer) ?? [])];
  }

  public fire(type: string, event?: unknown): void {
    if (type === 'style.load') this.styleReady = true;
    if (type === 'moveend') {
      this.moving = false;
      event ??= this.#easeEventData;
      this.#easeEventData = {};
    }
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event);
    }
  }

  public listenerCount(): number {
    return [...this.#listeners.values()].reduce(
      (count, listeners) => count + listeners.size,
      0,
    );
  }
}

describe('MapLibreFacade', () => {
  beforeEach(() => {
    activateAppLocale('en');
  });

  it('reads the live camera during movement without publishing a settled snapshot', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const onCameraSettled = vi.fn();
    const facade = new MapLibreFacade(services.logger, onCameraSettled);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('moveend');
    const settled = facade.getDiagnosticsSnapshot().camera;
    onCameraSettled.mockClear();

    nativeMap.moving = true;
    nativeMap.fire('movestart');
    nativeMap.easeTo({
      center: [-76.5, -12.25],
      zoom: 11.4,
      bearing: 28,
      pitch: 45,
    });

    expect(facade.getCamera()).toEqual({
      longitude: -76.5,
      latitude: -12.25,
      zoom: 11.4,
      bearing: 28,
      pitch: 45,
    });
    expect(facade.getDiagnosticsSnapshot().camera).toEqual(settled);
    expect(onCameraSettled).not.toHaveBeenCalled();
    facade.destroy();
  });

  it('owns lifecycle listeners, updates snapshots, and cleans up deterministically', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const onCameraSettled = vi.fn();
    const viewportMovement = vi.fn<(event: MapViewportMovement) => void>();
    const setTerrainInteractionActive = vi.fn();
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      handleRasterSourceData: vi.fn(() => false),
      handleRasterSourceFailure: vi.fn(),
      handleRasterSourceRecovered: vi.fn(),
      isRasterSourceRecoveryComplete: vi.fn(() => false),
      setTerrainInteractionActive,
      setPlannedLinePreview: vi.fn(),
      clearPlannedLinePreview: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      onCameraSettled,
      undefined,
      undefined,
      layerController,
    );
    facade.subscribeViewportMovement(viewportMovement);

    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.attach(nativeMap as unknown as MapLibreMap);
    expect(nativeMap.listenerCount()).toBe(12);

    nativeMap.fire('style.load');
    expect(facade.getDiagnosticsSnapshot().lifecycle).toBe('ready');
    nativeMap.fire('load');
    nativeMap.addSource('late-style-source', { type: 'geojson' });
    nativeMap.fire('styledata');
    await Promise.resolve();
    nativeMap.fire('idle');
    nativeMap.fire('movestart');
    nativeMap.fire('moveend');

    expect(setTerrainInteractionActive).toHaveBeenNthCalledWith(1, true);
    expect(setTerrainInteractionActive).toHaveBeenNthCalledWith(2, false);
    expect(viewportMovement.mock.calls.map(([event]) => event)).toEqual([
      {
        phase: 'settled',
        viewport: {
          bounds: { west: 44.2, south: 41.4, east: 45.4, north: 42.2 },
          center: { longitude: 44.8, latitude: 41.7 },
          zoom: 8,
        },
      },
      { phase: 'moving' },
      {
        phase: 'settled',
        viewport: {
          bounds: { west: 44.2, south: 41.4, east: 45.4, north: 42.2 },
          center: { longitude: 44.8, latitude: 41.7 },
          zoom: 8,
        },
      },
    ]);

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      styleId: 'fixture-style',
      sourceIds: ['late-style-source'],
      layerIds: ['background'],
      webGlContext: 'available',
      camera: {
        longitude: 44.8,
        latitude: 41.7,
        zoom: 8,
        bearing: 12,
        pitch: 35,
      },
    });

    facade.setDebugOptions({
      showCollisionBoxes: true,
      showTileBoundaries: true,
      showRouteSearch: false,
    });
    expect(nativeMap.showCollisionBoxes).toBe(true);
    expect(nativeMap.showTileBoundaries).toBe(true);
    expect(onCameraSettled).toHaveBeenCalledOnce();
    expect(onCameraSettled).toHaveBeenCalledWith({
      camera: {
        longitude: 44.8,
        latitude: 41.7,
        zoom: 8,
        bearing: 12,
        pitch: 35,
      },
      terrainMode: 'flat',
    });
    expect(facade.getViewportSnapshot()).toEqual({
      bounds: { west: 44.2, south: 41.4, east: 45.4, north: 42.2 },
      center: { longitude: 44.8, latitude: 41.7 },
      zoom: 8,
    });

    facade.destroy();
    expect(facade.getViewportSnapshot()).toBeNull();
    expect(nativeMap.listenerCount()).toBe(0);
    expect(
      services.logger
        .getEvents()
        .filter((event) => event.name === 'map.lifecycle.mounted'),
    ).toHaveLength(1);
  });

  it('resets transform padding before offsetting point navigation into the visible map area', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.fitBounds({ west: 43.1, south: 41.6, east: 44.2, north: 42.4 }, 15, {
      top: 56,
      right: 56,
      bottom: 56,
      left: 536,
    });

    facade.navigateTo(
      { longitude: 44.8, latitude: 41.7, zoom: 13 },
      { top: 56, right: 56, bottom: 56, left: 536 },
    );

    expect(nativeMap.easeCalls.at(-1)).toMatchObject({
      center: [44.8, 41.7],
      zoom: 13,
      duration: 650,
      essential: true,
      offset: [240, 0],
    });
    expect(nativeMap.easeCalls.at(-1)).toHaveProperty('padding', {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
  });

  it('uses zoom 15 for point navigation while terrain is active', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    nativeMap.initialTerrain = { source: 'terrain-dem' };
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('style.load');

    facade.navigateTo({ longitude: 44.8, latitude: 41.7, zoom: 13 });

    expect(nativeMap.easeCalls.at(-1)).toMatchObject({
      center: [44.8, 41.7],
      zoom: 15,
    });
  });

  it('keeps an exact navigation zoom while terrain is active', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    nativeMap.initialTerrain = { source: 'terrain-dem' };
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('style.load');

    facade.navigateTo({ longitude: 44.8, latitude: 41.7, zoom: 11.5, exactZoom: true });

    expect(nativeMap.easeCalls.at(-1)).toMatchObject({
      center: [44.8, 41.7],
      zoom: 11.5,
    });
  });

  it('faces a 3D track fit from start to finish at 45 degrees', () => {
    const services = createTestServices();
    const bounds = { west: 44, south: 42, east: 44.1, north: 42.001 };
    const westward = {
      from: { longitude: 44.1, latitude: 42 },
      to: { longitude: 44, latitude: 42 },
      points: [
        { longitude: 44.1, latitude: 42, elevationMeters: 2_000 },
        { longitude: 44, latitude: 42.001, elevationMeters: 2_300 },
      ],
    };
    const flatMap = new FakeNativeMap();
    const flatFacade = new MapLibreFacade(services.logger);
    flatFacade.attach(flatMap as unknown as MapLibreMap);
    flatFacade.fitBounds(bounds, 16, undefined, westward);
    expect(flatMap.flyCalls).toEqual([]);
    expect(flatMap.fitBoundsCalls.at(-1)).toMatchObject({
      maxZoom: 16,
      padding: 56,
      bearing: flatMap.getBearing(),
      pitch: flatMap.getPitch(),
    });

    const terrainMap = new FakeNativeMap();
    terrainMap.initialTerrain = { source: 'terrain-dem' };
    Object.defineProperty(terrainMap.getCanvas(), 'clientWidth', { value: 1600 });
    Object.defineProperty(terrainMap.getCanvas(), 'clientHeight', { value: 1000 });
    const terrainFacade = new MapLibreFacade(services.logger);
    terrainFacade.attach(terrainMap as unknown as MapLibreMap);
    terrainMap.fire('style.load');
    terrainFacade.fitBounds(bounds, 16, undefined, westward);
    expect(terrainMap.fitBoundsCalls).toEqual([]);
    expect(terrainMap.flyCalls.at(-1)).toMatchObject({
      bearing: -90,
      pitch: 45,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
    });
    expect(terrainMap.flyCalls.at(-1)?.zoom).toBeLessThanOrEqual(16);
  });

  it('preserves subscribers while the native ref detaches and reattaches', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    const subscriber = vi.fn();
    const unsubscribe = facade.subscribe(subscriber);

    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    const notificationsBeforeDetach = subscriber.mock.calls.length;

    facade.detachMap();
    expect(nativeMap.listenerCount()).toBe(0);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    expect(subscriber.mock.calls.length).toBeGreaterThan(notificationsBeforeDetach);
    expect(facade.getDiagnosticsSnapshot().lifecycle).toBe('ready');
    unsubscribe();
    facade.destroy();
  });

  it('records idle time for diagnostics without notifying React subscribers', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      services.mapDiagnostics,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    const facadeSubscriber = vi.fn();
    const storeSubscriber = vi.fn();
    facade.subscribe(facadeSubscriber);
    services.mapDiagnostics.subscribe(storeSubscriber);

    nativeMap.fire('idle');

    expect(facadeSubscriber).not.toHaveBeenCalled();
    expect(storeSubscriber).not.toHaveBeenCalled();
    const lastIdleAt = services.mapDiagnostics.getSnapshot()?.lastIdleAt;
    expect(lastIdleAt).toEqual(expect.any(String));
    expect(facade.getDiagnosticsSnapshot().lastIdleAt).toBe(lastIdleAt);
    expect(services.diagnostics.createBundle().map?.lastIdleAt).toBe(lastIdleAt);
    facade.destroy();
  });

  it('notifies styledata only when style source or layer ids change', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    const subscriber = vi.fn();
    facade.subscribe(subscriber);

    nativeMap.fire('styledata');
    await Promise.resolve();
    expect(subscriber).not.toHaveBeenCalled();

    nativeMap.addSource('late-style-source', { type: 'geojson' });
    nativeMap.fire('styledata');
    await Promise.resolve();
    expect(subscriber).toHaveBeenCalledOnce();
    expect(facade.getDiagnosticsSnapshot().sourceIds).toEqual(['late-style-source']);
    facade.destroy();
  });

  it('publishes one settled viewport after a terrain transition', async () => {
    const services = createTestServices();
    const provider = services.mapProviderConfiguration;
    expect(provider.status).toBe('valid');
    if (provider.status !== 'valid') return;
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger, undefined, {
      terrain: provider.value.terrain,
      requestTimeoutMs: 100,
      equivalentErrorWindowMs: 1_000,
    });
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    const viewportMovement = vi.fn<(event: MapViewportMovement) => void>();
    facade.subscribeViewportMovement(viewportMovement);
    viewportMovement.mockClear();

    await facade.setTerrainMode('terrain');

    expect(viewportMovement.mock.calls.at(-1)?.[0]).toMatchObject({ phase: 'settled' });
    expect(
      viewportMovement.mock.calls.filter(([event]) => event.phase === 'settled'),
    ).toHaveLength(1);
    facade.destroy();
  });

  it('replays the settled viewport to a subscriber that arrives after load', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    const lateSubscriber = vi.fn<(event: MapViewportMovement) => void>();

    facade.subscribeViewportMovement(lateSubscriber);

    expect(lateSubscriber.mock.calls.map(([event]) => event.phase)).toEqual([
      'settled',
    ]);
    facade.destroy();
  });

  it('settles the initial viewport when the style is ready, before tiles finish loading', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    const viewportMovement = vi.fn<(event: MapViewportMovement) => void>();
    facade.subscribeViewportMovement(viewportMovement);
    facade.attach(nativeMap as unknown as MapLibreMap);

    nativeMap.fire('style.load');
    expect(viewportMovement.mock.calls.map(([event]) => event.phase)).toEqual([
      'settled',
    ]);

    nativeMap.fire('load');
    expect(viewportMovement).toHaveBeenCalledTimes(1);
    facade.destroy();
  });

  it('publishes ready when the map ref arrives after style load but before full load', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    nativeMap.styleReady = true;
    const facade = new MapLibreFacade(services.logger);

    facade.attach(nativeMap as unknown as MapLibreMap);

    expect(facade.getDiagnosticsSnapshot().lifecycle).toBe('ready');
    expect(
      services.logger.getEvents().filter((event) => event.name === 'map.style.ready'),
    ).toHaveLength(1);
    expect(
      services.logger
        .getEvents()
        .filter((event) => event.name === 'map.lifecycle.loaded'),
    ).toHaveLength(0);
    facade.destroy();
  });

  it('toggles terrain on one map while preserving camera intent and deduplicating the source', async () => {
    const services = createTestServices();
    const provider = services.mapProviderConfiguration;
    expect(provider.status).toBe('valid');
    if (provider.status !== 'valid') return;
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger, undefined, {
      terrain: provider.value.terrain,
      requestTimeoutMs: 100,
      equivalentErrorWindowMs: 10_000,
    });
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    const firstEnable = facade.setTerrainMode('terrain');
    const repeatedEnable = facade.setTerrainMode('terrain');
    expect(repeatedEnable).toBe(firstEnable);
    await expect(firstEnable).resolves.toEqual({
      status: 'success',
      mode: 'terrain',
    });
    expect(nativeMap.addSourceCalls).toBe(1);
    expect(nativeMap.terrainValues.at(-1)).toMatchObject({
      source: 'terrain-dem',
      exaggeration: 1.15,
    });
    expect(nativeMap.jumpCalls.slice(0, 2)).toEqual([
      {
        center: [44.8, 41.7],
        zoom: 8,
        bearing: 12,
        pitch: 0,
      },
      {
        center: [44.8, 41.7],
        zoom: 8,
        bearing: 12,
        pitch: 35,
      },
    ]);

    await expect(facade.setTerrainMode('flat')).resolves.toEqual({
      status: 'success',
      mode: 'flat',
    });
    expect(nativeMap.terrainValues.at(-1)).toBeNull();
    expect(nativeMap.jumpCalls.at(-1)).toMatchObject({
      center: [44.8, 41.7],
      zoom: 8,
      bearing: 0,
      pitch: 0,
    });

    await facade.setTerrainMode('terrain');
    expect(nativeMap.addSourceCalls).toBe(1);
    facade.destroy();
  });

  it('recognizes terrain configured in an explicit shared 3D map style', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    nativeMap.initialTerrain = { source: 'terrain-dem', exaggeration: 1.15 };
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);

    nativeMap.fire('load');

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      terrainMode: 'terrain',
      camera: { bearing: 12, pitch: 35 },
    });
    await expect(facade.setTerrainMode('terrain')).resolves.toEqual({
      status: 'success',
      mode: 'terrain',
    });
    expect(nativeMap.jumpCalls).toHaveLength(0);
  });

  it('can disable initial shared terrain before the map load event updates its snapshot', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    nativeMap.initialTerrain = { source: 'terrain-dem', exaggeration: 1.15 };
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'loading',
      terrainMode: 'flat',
    });
    await expect(facade.setTerrainMode('flat')).resolves.toEqual({
      status: 'success',
      mode: 'flat',
    });
    expect(nativeMap.terrainValues.at(-1)).toBeNull();

    nativeMap.fire('load');
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      terrainMode: 'flat',
      camera: { bearing: 0, pitch: 0 },
    });
  });

  it('levels and persists a restored pitched flat map when 2D is chosen before terrain', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const onViewSettled = vi.fn();
    const facade = new MapLibreFacade(services.logger, onViewSettled);
    facade.attach(nativeMap as unknown as MapLibreMap);

    await expect(facade.setTerrainMode('flat')).resolves.toEqual({
      status: 'success',
      mode: 'flat',
    });

    const flatView = {
      camera: { longitude: 44.8, latitude: 41.7, zoom: 8, bearing: 0, pitch: 0 },
      terrainMode: 'flat',
    };
    expect(nativeMap.terrainValues).toEqual([]);
    expect(nativeMap.jumpCalls).toHaveLength(1);
    expect(onViewSettled).toHaveBeenLastCalledWith(flatView);

    // A redundant 2D request on a level map must not interrupt navigation.
    onViewSettled.mockClear();
    await facade.setTerrainMode('flat');
    expect(nativeMap.jumpCalls).toHaveLength(1);
    expect(onViewSettled).toHaveBeenCalledExactlyOnceWith(flatView);
    facade.destroy();
  });

  it('does not persist the temporary level camera used to enter 3D safely', async () => {
    const services = createTestServices();
    const provider = services.mapProviderConfiguration;
    expect(provider.status).toBe('valid');
    if (provider.status !== 'valid') return;
    const nativeMap = new FakeNativeMap();
    const onViewSettled = vi.fn();
    const facade = new MapLibreFacade(services.logger, onViewSettled, {
      terrain: provider.value.terrain,
      requestTimeoutMs: 100,
      equivalentErrorWindowMs: 10_000,
    });
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    await facade.setTerrainMode('terrain');

    expect(onViewSettled).toHaveBeenCalledOnce();
    expect(onViewSettled).toHaveBeenCalledWith({
      camera: {
        longitude: 44.8,
        latitude: 41.7,
        zoom: 8,
        bearing: 12,
        pitch: 35,
      },
      terrainMode: 'terrain',
    });
    facade.destroy();
  });

  it('falls back to flat mode after a DEM source error and cleans pending listeners on teardown', async () => {
    const services = createTestServices();
    const provider = services.mapProviderConfiguration;
    expect(provider.status).toBe('valid');
    if (provider.status !== 'valid') return;
    const nativeMap = new FakeNativeMap();
    nativeMap.sourceLoaded = false;
    const facade = new MapLibreFacade(services.logger, undefined, {
      terrain: provider.value.terrain,
      requestTimeoutMs: 1_000,
      equivalentErrorWindowMs: 10_000,
    });
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    const transition = facade.setTerrainMode('terrain');
    expect(nativeMap.listenerCount()).toBe(14);
    nativeMap.fire('error', {
      error: { message: 'fixture DEM unavailable' },
      sourceId: 'terrain-dem',
    });
    await expect(transition).resolves.toMatchObject({ status: 'failed' });
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'degraded',
      terrainMode: 'flat',
    });

    const retry = facade.setTerrainMode('terrain');
    expect(nativeMap.listenerCount()).toBe(14);
    expect(nativeMap.terrainTileUpdates).toEqual([
      ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp?terrainEnableRetry=1'],
    ]);
    facade.destroy();
    await expect(retry).resolves.toMatchObject({ status: 'failed' });
    expect(nativeMap.listenerCount()).toBe(0);
  });

  it('draws world copies only without 3D terrain, which would drape them all at once', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    nativeMap.initialTerrain = { source: 'terrain-dem', exaggeration: 1 };
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    expect(nativeMap.renderWorldCopies).toBe(false);

    nativeMap.setTerrain(null);
    expect(nativeMap.renderWorldCopies).toBe(true);
    // A 2D pan across the antimeridian leaves the center in a world copy.
    nativeMap.jumpTo({ center: [200, 42] });
    nativeMap.setTerrain({ source: 'terrain-dem', exaggeration: 1 });
    expect(nativeMap.renderWorldCopies).toBe(false);
    expect(nativeMap.getCenter()).toEqual({ lng: -160, lat: 42 });
    facade.destroy();
  });

  it('keeps 3D terrain drapes when a tile reloads only in a source drawn above them', () => {
    const released: string[] = [];
    const layers: Readonly<Record<string, { source: string; type: string }>> = {
      'hover-point': { source: 'hover', type: 'circle' },
      'route-line': { source: 'route', type: 'line' },
      'route-labels': { source: 'route', type: 'symbol' },
    };
    class DrapingNativeMap extends FakeNativeMap {
      public getLayersOrder(): string[] {
        return Object.keys(layers);
      }

      public override getLayer(id: string): unknown {
        return layers[id] ?? super.getLayer(id);
      }

      public _handleTerrainDataEvent(
        event: {
          readonly dataType: string;
          readonly sourceId?: string;
          readonly tile?: object;
        },
        _terrainSourceId: string,
      ): void {
        released.push(event.sourceId ?? event.dataType);
      }
    }
    const services = createTestServices();
    const nativeMap = new DrapingNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    const tile = {};

    for (const sourceId of ['hover', 'route', 'terrain-dem']) {
      nativeMap._handleTerrainDataEvent(
        { dataType: 'source', sourceId, tile },
        'terrain-dem',
      );
    }
    nativeMap._handleTerrainDataEvent({ dataType: 'style' }, 'terrain-dem');

    expect(released).toEqual(['route', 'terrain-dem', 'style']);
    facade.destroy();
  });

  it('categorizes and aggregates recoverable source failures without retaining raw errors', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_721_260_800_000);
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    for (let occurrence = 0; occurrence < 3; occurrence += 1) {
      nativeMap.fire('error', {
        error: {
          message: 'Tile failed https://provider.invalid/5/18/11.pbf?token=private',
        },
        sourceId: 'basemap-vector',
      });
    }

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'degraded',
      recoverableFailures: [
        {
          category: 'base-vector',
          sourceId: 'basemap-vector',
          reason: 'unknown',
          httpStatus: null,
          count: 3,
          recoveryState: 'not-applicable',
          retryAttempt: 0,
        },
      ],
    });
    expect(
      services.logger.getEvents().filter((event) => event.name === 'map.source.failed'),
    ).toHaveLength(1);
    expect(JSON.stringify(services.logger.getEvents())).not.toContain('private');
  });

  it('classifies the Shortbread detail vector source as recoverable basemap data', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    nativeMap.fire('error', {
      error: { message: 'Detail tile unavailable' },
      sourceId: 'basemap-detail-vector',
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'degraded',
      recoverableFailures: [
        {
          category: 'base-vector',
          sourceId: 'basemap-detail-vector',
          recoveryState: 'not-applicable',
        },
      ],
    });
  });

  it('keeps the map usable when the ski-run archive is unavailable', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    nativeMap.fire('error', {
      error: { message: 'Request failed with status code 404' },
      sourceId: 'ski-runs',
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'degraded',
      recoverableFailures: [
        {
          category: 'base-vector',
          sourceId: 'ski-runs',
          recoveryState: 'not-applicable',
          retryAttempt: 0,
        },
      ],
    });
  });

  it('shows a safe exact satellite HTTP failure and records source recovery', () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    let failedTileRecovered = false;
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      handleRasterSourceFailure: vi.fn(() => ({
        state: 'scheduled' as const,
        retryAttempt: 1,
        retryDelayMs: 1_000,
      })),
      handleRasterSourceData: vi.fn((event: unknown) => {
        const tile = (
          event as {
            readonly tile?: {
              readonly tileID?: { readonly canonical?: unknown };
            };
          }
        ).tile?.tileID?.canonical;
        if (tile !== undefined) failedTileRecovered = true;
        return failedTileRecovered;
      }),
      isRasterSourceRecoveryComplete: vi.fn(() => failedTileRecovered),
      handleRasterSourceRecovered: vi.fn(),
    } as unknown as MapLibreLayerController;
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      layerController,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    nativeMap.addSource('sentinel-raster-a', { type: 'raster' });

    nativeMap.fire('error', {
      error: {
        message: 'AJAXError: Service Unavailable (503): https://private.example/tile',
        status: 503,
      },
      sourceId: 'sentinel-raster-a',
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'degraded',
      message:
        'The satellite imagery renderer returned a server error (HTTP 503). Retrying automatically.',
      recoverableFailures: [
        {
          category: 'satellite-raster',
          sourceId: 'sentinel-raster-a',
          reason: 'http-server',
          httpStatus: 503,
          recoveryState: 'scheduled',
          retryAttempt: 1,
        },
      ],
    });
    expect(JSON.stringify(services.logger.getEvents())).not.toContain(
      'private.example',
    );

    nativeMap.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
    });
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'degraded',
      recoverableFailures: [{ recoveryState: 'scheduled' }],
    });
    vi.advanceTimersByTime(1_999);
    nativeMap.fire('error', {
      error: { message: 'AJAXError: Service Unavailable', status: 503 },
      sourceId: 'sentinel-raster-a',
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
    });
    vi.advanceTimersByTime(1);
    expect(facade.getDiagnosticsSnapshot().lifecycle).toBe('degraded');

    nativeMap.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: true,
      sourceDataType: 'content',
      tile: { tileID: { canonical: { x: 123, y: 456, z: 12 } } },
    });
    vi.advanceTimersByTime(2_000);
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      message: null,
      recoverableFailures: [{ recoveryState: 'recovered' }],
    });
    expect(services.logger.getEvents().at(-1)?.name).toBe('map.source.recovered');
  });

  it.each([
    { name: 'Google', sourceId: 'satellite-basemap' },
    ...Object.values(naprOrthophotoSourceIds).map((sourceId) => ({
      name: `NAPR ${sourceId}`,
      sourceId,
    })),
    ...Object.values(sovietTopographicSourceIds).map((sourceId) => ({
      name: `Soviet topographic ${sourceId}`,
      sourceId,
    })),
  ])(
    'classifies $name static basemap tiles as satellite raster failures',
    ({ sourceId }) => {
      const services = createTestServices();
      const nativeMap = new FakeNativeMap();
      const handleRasterSourceFailure = vi.fn();
      const layerController = {
        attach: vi.fn(),
        detach: vi.fn(),
        handleRasterSourceFailure,
        handleRasterSourceData: vi.fn(() => false),
        isRasterSourceRecoveryComplete: vi.fn(() => false),
        handleRasterSourceRecovered: vi.fn(),
      } as unknown as MapLibreLayerController;
      const facade = new MapLibreFacade(
        services.logger,
        undefined,
        undefined,
        undefined,
        layerController,
      );
      facade.attach(nativeMap as unknown as MapLibreMap);
      nativeMap.fire('load');
      nativeMap.addSource(sourceId, { type: 'raster' });

      nativeMap.fire('error', {
        error: { message: 'AJAXError: Service Unavailable', status: 503 },
        sourceId,
      });

      expect(facade.getDiagnosticsSnapshot()).toMatchObject({
        recoverableFailures: [
          {
            category: 'satellite-raster',
            sourceId,
            recoveryState: 'not-applicable',
          },
        ],
      });
      expect(handleRasterSourceFailure).not.toHaveBeenCalled();
    },
  );

  it('ignores late failures from removed Mosaic raster sources', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const handleRasterSourceFailure = vi.fn();
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      handleRasterSourceFailure,
      handleRasterSourceData: vi.fn(() => false),
      isRasterSourceRecoveryComplete: vi.fn(() => false),
      handleRasterSourceRecovered: vi.fn(),
    } as unknown as MapLibreLayerController;
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      layerController,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    nativeMap.fire('error', {
      error: { message: 'A removed Mosaic tile failed late.' },
      sourceId: `${sentinelMosaicIdPrefixes.source}removed`,
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      recoverableFailures: [],
    });
    expect(handleRasterSourceFailure).not.toHaveBeenCalled();
  });

  it('clears a cancelled source failure instead of leaving the map degraded', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const handleRasterSourceData = vi.fn(() => false);
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      handleRasterSourceFailure: vi.fn(() => ({
        state: 'not-retryable' as const,
        retryAttempt: 0,
        retryDelayMs: 0,
      })),
      handleRasterSourceData,
      isRasterSourceRecoveryComplete: vi.fn(() => false),
      handleRasterSourceRecovered: vi.fn(),
    } as unknown as MapLibreLayerController;
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      layerController,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    nativeMap.addSource('sentinel-raster-a', { type: 'raster' });
    nativeMap.fire('error', {
      error: { message: 'Fixture satellite tile failed to load.' },
      sourceId: 'sentinel-raster-a',
    });
    expect(facade.getDiagnosticsSnapshot().lifecycle).toBe('degraded');

    nativeMap.removeSource('sentinel-raster-a');
    nativeMap.fire('sourcedata', {
      sourceId: 'sentinel-raster-a',
      isSourceLoaded: false,
    });

    expect(handleRasterSourceData).not.toHaveBeenCalled();
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      message: null,
      recoverableFailures: [],
    });
    expect(services.logger.getEvents().at(-1)?.name).toBe(
      'map.source.cancellation-cleared',
    );
  });

  it('shows status zero as terminal no-response evidence without claiming HTTP 0', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    nativeMap.addSource('sentinel-raster-a', { type: 'raster' });

    nativeMap.fire('error', {
      error: { message: 'AJAXError: Failed to fetch', status: 0 },
      sourceId: 'sentinel-raster-a',
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'degraded',
      message:
        'The satellite imagery tile received no HTTP response (network, CORS, or provider connection failure).',
      recoverableFailures: [
        {
          reason: 'no-response',
          httpStatus: null,
        },
      ],
    });
    expect(facade.getDiagnosticsSnapshot().message).not.toContain('HTTP 0');
  });

  it('ignores a late satellite error after its staging source was removed', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    nativeMap.fire('error', {
      error: { message: 'AJAXError: Failed to fetch', status: 0 },
      sourceId: 'sentinel-raster-b',
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      message: null,
      recoverableFailures: [],
    });
    expect(
      services.logger.getEvents().filter((event) => event.name === 'map.source.failed'),
    ).toHaveLength(0);
  });

  it('ignores canceled source requests during tile-template replacement', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    nativeMap.fire('error', {
      error: new DOMException('The operation was aborted.', 'AbortError'),
      sourceId: 'terrain-dem',
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      recoverableFailures: [],
    });
  });

  it('ignores an unscoped late browser-raster error during a mode restart', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      isExpectedRasterCancellation: vi.fn(() => true),
    } as unknown as MapLibreLayerController;
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      layerController,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');

    nativeMap.fire('error', {
      error: { message: 'Failed to load canceled custom protocol tile.' },
    });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      message: null,
      recoverableFailures: [],
    });
    expect(
      services.logger.getEvents().filter((event) => event.name === 'map.source.failed'),
    ).toHaveLength(0);
  });

  it('ignores routine cancelled tile requests without notifying subscribers', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    const subscriber = vi.fn();
    facade.subscribe(subscriber);

    nativeMap.fire('error', {
      error: { name: 'AbortError', message: 'The tile request was aborted.' },
      sourceId: 'basemap-vector',
    });

    expect(subscriber).not.toHaveBeenCalled();
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      recoverableFailures: [],
    });
    expect(
      services.logger.getEvents().filter((event) => event.name === 'map.source.failed'),
    ).toHaveLength(0);
  });

  it('opens a public coordinate inspection through the native loading lifecycle', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const samples: ((value: { status: 'available'; meters: number }) => void)[] = [];
    const elevationProvider = {
      sample: () =>
        new Promise<{ status: 'available'; meters: number }>((resolve) => {
          samples.push(resolve);
        }),
      sampleMany: () => Promise.resolve([]),
    };
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn(),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      undefined,
      elevationProvider,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);

    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });

    expect(popup.show).toHaveBeenNthCalledWith(1, {
      status: 'open',
      coordinate: { longitude: 44.8, latitude: 41.7 },
      elevation: { status: 'loading' },
      nearbyPoi: { status: 'loading' },
    });
    expect(popup.show).toHaveBeenNthCalledWith(2, {
      status: 'open',
      coordinate: { longitude: 44.8, latitude: 41.7 },
      elevation: { status: 'loading' },
      nearbyPoi: { status: 'none' },
    });

    samples[0]?.({ status: 'available', meters: 640 });
    await Promise.resolve();

    expect(popup.show).toHaveBeenNthCalledWith(3, {
      status: 'open',
      coordinate: { longitude: 44.8, latitude: 41.7 },
      elevation: { status: 'available', meters: 640 },
      nearbyPoi: { status: 'none' },
    });
  });

  it('rejects public coordinate inspections outside the default valid map state', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn(),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      popup,
    );

    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.openPointInspection({ longitude: Number.NaN, latitude: 41.7 });
    facade.openPointInspection({ longitude: 181, latitude: 41.7 });
    facade.openPointInspection({ longitude: 44.8, latitude: -91 });
    facade.setInteractionMode('marker-placement');
    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });
    facade.setInteractionMode('route-planning');
    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });

    expect(popup.show).not.toHaveBeenCalled();
    expect(facade.getPointInspection()).toEqual({ status: 'closed' });
  });

  it('refreshes nearby features after the search camera command settles on a loaded basemap, without waiting for idle', () => {
    const services = createTestServices();
    const provider = services.mapProviderConfiguration;
    expect(provider.status).toBe('valid');
    if (provider.status !== 'valid') return;
    const nativeMap = new FakeNativeMap();
    nativeMap.terrainElevation = 421;
    nativeMap.addSource('basemap-vector', { type: 'vector' });
    nativeMap.sourceFeatures.set('poi', [
      {
        type: 'Feature',
        id: 'stale-feature',
        geometry: { type: 'Point', coordinates: [41.65, 41.64] },
        properties: { name: 'Stale Batumi feature', class: 'town' },
        source: 'basemap-vector',
        sourceLayer: 'poi',
        state: {},
        layer: { id: 'basemap-poi', type: 'symbol' },
      } as unknown as GeoJSONFeature,
    ]);
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn(),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      {
        terrain: provider.value.terrain,
        sourceLayers: {
          pois: 'poi',
          peaks: 'mountain_peak',
          places: 'place',
          waterNames: 'water_name',
        },
        requestTimeoutMs: 100,
        equivalentErrorWindowMs: 10_000,
      },
      undefined,
      undefined,
      undefined,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);

    facade.openPointInspection(
      { longitude: 44.80145, latitude: 41.69346 },
      { refreshNearbyPoiWhenSettled: true },
    );

    expect(popup.show).toHaveBeenCalled();
    expect(facade.getPointInspection()).toMatchObject({
      status: 'open',
      coordinate: { longitude: 44.80145, latitude: 41.69346 },
      elevation: {
        status: 'available',
        meters: 421 / provider.value.terrain.exaggeration,
      },
      nearbyPoi: { status: 'loading' },
    });

    // The search's camera command can be held (touch sheet, terrain transition) while
    // the still map keeps rendering the previous view.
    nativeMap.fire('render');
    expect(facade.getPointInspection()).toMatchObject({
      nearbyPoi: { status: 'loading' },
    });

    facade.navigateTo({ longitude: 44.80145, latitude: 41.69346, zoom: 13 });
    nativeMap.moving = true;
    nativeMap.sourceFeatures.set('poi', [
      {
        type: 'Feature',
        id: 'destination-feature',
        geometry: { type: 'Point', coordinates: [44.8015, 41.6935] },
        properties: { name: 'Destination Tbilisi feature', class: 'town' },
        source: 'basemap-vector',
        sourceLayer: 'poi',
        state: {},
        layer: { id: 'basemap-poi', type: 'symbol' },
      } as unknown as GeoJSONFeature,
    ]);
    nativeMap.fire('render');
    expect(facade.getPointInspection()).toMatchObject({
      nearbyPoi: { status: 'loading' },
    });

    // The camera has arrived, but the destination basemap tiles are still loading.
    nativeMap.moving = false;
    nativeMap.sourceLoaded = false;
    nativeMap.fire('render');
    expect(facade.getPointInspection()).toMatchObject({
      nearbyPoi: { status: 'loading' },
    });

    // Other sources may keep MapLibre from ever reaching idle (the fake never loads).
    nativeMap.sourceLoaded = true;
    nativeMap.fire('render');

    expect(facade.getPointInspection()).toMatchObject({
      elevation: {
        status: 'available',
        meters: 421 / provider.value.terrain.exaggeration,
      },
      nearbyPoi: {
        status: 'found',
        poi: { name: 'Destination Tbilisi feature' },
      },
    });
  });

  it('closes an open inspection on the next map click and opens another on the following click', async () => {
    const services = createTestServices();
    const provider = services.mapProviderConfiguration;
    expect(provider.status).toBe('valid');
    if (provider.status !== 'valid') return;
    const nativeMap = new FakeNativeMap();
    nativeMap.addSource('basemap-vector', { type: 'vector' });
    const samples: ((value: { status: 'available'; meters: number }) => void)[] = [];
    const elevationProvider = {
      sample: () =>
        new Promise<{ status: 'available'; meters: number }>((resolve) => {
          samples.push(resolve);
        }),
      sampleMany: () => Promise.resolve([]),
    };
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn().mockReturnValue(true),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      {
        terrain: provider.value.terrain,
        sourceLayers: {
          pois: 'poi',
          peaks: 'mountain_peak',
          places: 'place',
          waterNames: 'water_name',
        },
        requestTimeoutMs: 100,
        equivalentErrorWindowMs: 10_000,
      },
      undefined,
      undefined,
      elevationProvider,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('click', { lngLat: { lng: 44.801234, lat: 41.712345 } });
    nativeMap.fire('click', { lngLat: { lng: 45.123456, lat: 42.234567 } });
    expect(facade.getPointInspection()).toEqual({ status: 'closed' });
    expect(popup.close).toHaveBeenCalledOnce();

    nativeMap.fire('click', { lngLat: { lng: 45.123456, lat: 42.234567 } });
    samples[1]?.({ status: 'available', meters: 900 });
    await Promise.resolve();
    samples[0]?.({ status: 'available', meters: 100 });
    await Promise.resolve();

    expect(facade.getPointInspection()).toMatchObject({
      coordinate: { longitude: 45.123456, latitude: 42.234567 },
      elevation: { status: 'available', meters: 900 },
      nearbyPoi: { status: 'none' },
    });
    expect(JSON.stringify(services.logger.getEvents())).not.toContain('45.123456');
    facade.closePointInspection();
    expect(facade.getPointInspection()).toEqual({ status: 'closed' });
  });

  it('keeps the touch sheet out of the camera through padding until the inspection closes', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    Object.defineProperty(nativeMap.getCanvas(), 'clientHeight', { value: 800 });
    Object.defineProperty(nativeMap.getCanvas(), 'clientWidth', { value: 800 });
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn().mockReturnValue(true),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });
    const sheetPadding = { top: 0, right: 0, bottom: 400, left: 0 };

    // A visible point above or beside the centered sheet and an off-screen
    // search target stay put.
    for (const point of [
      { x: 400, y: 150 },
      { x: 80, y: 600 },
      { x: 720, y: 600 },
      { x: 400, y: 2_000 },
    ]) {
      nativeMap.projectedPoint = point;
      facade.revealPointInspection(400, 576);
    }
    expect(nativeMap.easeCalls).toEqual([]);

    // The search move that follows lands inside the padded area.
    facade.navigateTo({ longitude: 43.4, latitude: 42.6, zoom: 13 });
    expect(nativeMap.easeCalls.at(-1)).toMatchObject({
      center: [43.4, 42.6],
      padding: sheetPadding,
    });
    // The map already carries the sheet padding, so only the fit padding is added.
    facade.fitBounds({ west: 42, south: 41, east: 43, north: 42 }, 13);
    expect(nativeMap.fitBoundsCalls).toEqual([]);
    expect(nativeMap.cameraForBoundsPadding).toEqual({
      top: 56,
      right: 56,
      bottom: 56,
      left: 56,
    });
    expect(nativeMap.easeCalls.at(-1)).toMatchObject({
      // Web Mercator midpoint of 41°N and 42°N, north of their arithmetic mean.
      center: [42.5, expect.closeTo(41.50193, 4)],
      zoom: 11.5,
      padding: sheetPadding,
    });

    const cameraBeforeReveal = facade.getCamera();
    // Revealing an obscured point waits for the current camera move to settle.
    nativeMap.projectedPoint = { x: 200, y: 600 };
    nativeMap.moving = true;
    facade.revealPointInspection(400, 576);
    expect(nativeMap.easeCalls).toHaveLength(2);
    nativeMap.moving = false;
    nativeMap.fire('moveend');
    expect(nativeMap.easeCalls.at(-1)).toEqual({
      center: [44.8, 41.7],
      padding: sheetPadding,
      duration: 300,
    });

    // Closing mid-move lets the move finish before the padding returns to zero.
    nativeMap.moving = true;
    facade.closePointInspection();
    expect(nativeMap.easeCalls).toHaveLength(3);
    nativeMap.fire('moveend');
    const unpadded = { top: 0, right: 0, bottom: 0, left: 0 };
    expect(nativeMap.getPadding()).toEqual(unpadded);
    expect(facade.getCamera()).toEqual(cameraBeforeReveal);
    nativeMap.fire('moveend');
    expect(nativeMap.easeCalls).toHaveLength(4);
    facade.navigateTo({ longitude: 43.4, latitude: 42.6, zoom: 13 });
    expect(nativeMap.easeCalls.at(-1)).toMatchObject({ padding: unpadded });

    // A resize reports movement events without moving the view.
    const cameraBeforeResizeReveal = facade.getCamera();
    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });
    facade.revealPointInspection(400, 576);
    nativeMap.fire('moveend');
    nativeMap.fire('movestart', {});
    nativeMap.fire('resize', {});
    nativeMap.fire('moveend', {});
    facade.closePointInspection();
    expect(facade.getCamera()).toEqual(cameraBeforeResizeReveal);

    // A custom gesture can interrupt the reveal before it settles.
    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });
    nativeMap.projectedPoint = { x: 200, y: 600 };
    facade.revealPointInspection(400, 576);
    Object.assign(nativeMap, {
      panBy: () => {
        nativeMap.fire('moveend');
        nativeMap.jumpTo({ center: [43.9, 42.2], zoom: 14, bearing: 28, pitch: 20 });
      },
    });
    nativeMap.getCanvas().dispatchEvent(new MouseEvent('mousedown', { button: 1 }));
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 4, clientX: 30 }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 1, clientX: 30 }));
    expect(facade.getCamera()).toMatchObject({ longitude: 43.9, latitude: 42.2 });
    const cameraAfterManualMove = facade.getCamera();
    facade.closePointInspection();
    expect(nativeMap.getPadding()).toEqual(unpadded);
    expect(facade.getCamera()).toEqual(cameraAfterManualMove);

    // Reopening for a search must keep the new destination when the sheet closes.
    facade.openPointInspection({ longitude: 44.8, latitude: 41.7 });
    facade.revealPointInspection(400, 576);
    facade.navigateTo({ longitude: 44.8, latitude: 41.7, zoom: 13 });
    facade.closePointInspection();
    expect(nativeMap.getPadding()).toEqual(unpadded);
    expect(facade.getCamera()).toMatchObject({
      longitude: 44.8,
      latitude: 41.7,
      zoom: 13,
    });
  });

  it('includes named lakes when inspecting nearby map features', () => {
    const services = createTestServices();
    const provider = services.mapProviderConfiguration;
    expect(provider.status).toBe('valid');
    if (provider.status !== 'valid') return;
    const nativeMap = new FakeNativeMap();
    nativeMap.addSource('basemap-vector', { type: 'vector' });
    nativeMap.sourceFeatures.set('water_name', [
      {
        type: 'Feature',
        id: 'lake-shovi',
        geometry: {
          type: 'LineString',
          coordinates: [
            [43.6758, 42.7023],
            [43.676, 42.7023],
          ],
        },
        properties: {
          'name:en': 'Lake Shovi',
          name: 'შოვის ტბა',
          class: 'lake',
        },
        source: 'basemap-vector',
        sourceLayer: 'water_name',
        state: {},
        layer: { id: 'basemap-water-labels', type: 'symbol' },
      } as unknown as GeoJSONFeature,
    ]);
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn().mockReturnValue(true),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      {
        terrain: provider.value.terrain,
        sourceLayers: {
          pois: provider.value.vector.sourceLayers.pois,
          peaks: provider.value.vector.sourceLayers.peaks,
          places: provider.value.vector.sourceLayers.places,
          waterNames: provider.value.vector.sourceLayers.waterNames,
        },
        requestTimeoutMs: 100,
        equivalentErrorWindowMs: 10_000,
      },
      undefined,
      undefined,
      undefined,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);

    expect(
      facade.getNearestPoi({ longitude: 43.67592, latitude: 42.70227 }),
    ).toMatchObject({ name: 'Lake Shovi', category: 'lake' });
    nativeMap.queriedSourceLayers.length = 0;

    nativeMap.fire('click', { lngLat: { lng: 43.67592, lat: 42.70227 } });

    expect(nativeMap.queriedSourceLayers).toEqual([
      'poi',
      'mountain_peak',
      'place',
      'water_name',
    ]);
    expect(facade.getPointInspection()).toMatchObject({
      nearbyPoi: {
        status: 'found',
        poi: { name: 'Lake Shovi', category: 'lake' },
      },
    });
  });

  it('replaces an inspection immediately when its popup is outside the map viewport', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn().mockReturnValue(false),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('click', { lngLat: { lng: 44.8, lat: 41.7 } });

    nativeMap.fire('click', { lngLat: { lng: 45.1, lat: 42.2 } });

    expect(popup.close).toHaveBeenCalledOnce();
    expect(facade.getPointInspection()).toMatchObject({
      status: 'open',
      coordinate: { longitude: 45.1, latitude: 42.2 },
    });
  });

  it('tells subscribers that detaching the map closed its inspection', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn().mockReturnValue(true),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('click', { lngLat: { lng: 44.8, lat: 41.7 } });
    const observedStatuses: string[] = [];
    facade.subscribe(() => {
      observedStatuses.push(facade.getPointInspection().status);
    });

    facade.detachMap();

    expect(popup.close).toHaveBeenCalledOnce();
    expect(observedStatuses).toEqual(['closed']);
  });

  it('treats an unrecoverable pre-load style error as fatal', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);

    nativeMap.fire('error', { error: { message: 'Style document is invalid' } });

    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'fatal',
      recoverableFailures: [],
    });
    expect(services.logger.getEvents().at(-1)?.name).toBe('map.style.failed');
  });

  it('records WebGL context loss, permits restoration, and removes canvas listeners', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    nativeMap.fire('load');
    const contextLost = new Event('webglcontextlost', { cancelable: true });

    nativeMap.getCanvas().dispatchEvent(contextLost);
    expect(contextLost.defaultPrevented).toBe(true);
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'fatal',
      webGlContext: 'lost',
    });

    nativeMap.getCanvas().dispatchEvent(new Event('webglcontextrestored'));
    expect(facade.getDiagnosticsSnapshot()).toMatchObject({
      lifecycle: 'ready',
      webGlContext: 'restored',
    });
    const snapshotBeforeDestroy = facade.getDiagnosticsSnapshot();
    facade.destroy();
    nativeMap.getCanvas().dispatchEvent(new Event('webglcontextlost'));
    expect(facade.getDiagnosticsSnapshot()).toEqual(snapshotBeforeDestroy);
  });

  it('suppresses generic point inspection while marker placement is active', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn().mockReturnValue(true),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);

    facade.setInteractionMode('marker-placement');
    expect(nativeMap.getCanvas().style.cursor).toBe('crosshair');
    nativeMap.fire('click', { lngLat: { lng: 44.8, lat: 41.7 } });
    expect(facade.getPointInspection()).toEqual({ status: 'closed' });

    facade.setInteractionMode('default');
    expect(nativeMap.getCanvas().style.cursor).toBe('');
    nativeMap.fire('click', { lngLat: { lng: 44.8, lat: 41.7 } });
    expect(facade.getPointInspection()).toMatchObject({
      status: 'open',
      coordinate: { longitude: 44.8, latitude: 41.7 },
    });

    facade.detachMap();
    expect(nativeMap.getCanvas().style.cursor).toBe('');
  });

  it('publishes primary track-point clicks with a hit tolerance while editing a track', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const popup = {
      content: document.createElement('div'),
      attach: vi.fn(),
      show: vi.fn(),
      setPopupEnabled: vi.fn(),
      isVisible: vi.fn().mockReturnValue(true),
      close: vi.fn(),
      destroy: vi.fn(),
    };
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      popup,
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    const trackPointListener = vi.fn<(click: TrackPointClick) => void>();
    const planningListener = vi.fn();
    facade.subscribeTrackPointClicks(trackPointListener);
    facade.subscribePlanningClicks(planningListener);
    nativeMap.fire('click', { lngLat: { lng: 44.8, lat: 41.7 } });
    expect(facade.getPointInspection()).toMatchObject({ status: 'open' });

    facade.setInteractionMode('track-editing');
    expect(facade.getPointInspection()).toEqual({ status: 'closed' });
    expect(nativeMap.getCanvas().style.cursor).toBe('');
    nativeMap.fire('click', {
      lngLat: { lng: 44.64, lat: 42.66 },
      point: { x: 100, y: 100 },
      originalEvent: { button: 1, shiftKey: false },
    });
    expect(trackPointListener).not.toHaveBeenCalled();
    nativeMap.fire('click', {
      lngLat: { lng: 44.64, lat: 42.66 },
      point: { x: 100, y: 100 },
      originalEvent: { button: 0, shiftKey: true },
    });
    expect(trackPointListener).toHaveBeenCalledOnce();
    const click = trackPointListener.mock.lastCall?.[0];
    expect(click).toMatchObject({
      coordinate: { longitude: 44.64, latitude: 42.66 },
      shiftKey: true,
    });
    expect(click?.toleranceMeters).toBeGreaterThan(0);
    expect(planningListener).not.toHaveBeenCalled();
    expect(facade.getPointInspection()).toEqual({ status: 'closed' });

    facade.setInteractionMode('route-planning');
    nativeMap.fire('click', {
      lngLat: { lng: 44.64, lat: 42.66 },
      point: { x: 100, y: 100 },
      originalEvent: { button: 0, shiftKey: false },
    });
    expect(planningListener).toHaveBeenCalledOnce();
    expect(trackPointListener).toHaveBeenCalledOnce();
    facade.destroy();
  });

  it('publishes only primary clicks in Street View mode and never opens point inspection', () => {
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(createTestServices().logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    const streetViewListener = vi.fn();
    const planningListener = vi.fn();
    facade.subscribeStreetViewClicks(streetViewListener);
    facade.subscribePlanningClicks(planningListener);
    facade.setInteractionMode('street-view');
    expect(nativeMap.getCanvas().style.cursor).toBe('crosshair');

    nativeMap.fire('click', {
      lngLat: { lng: 44.64, lat: 42.66 },
      point: { x: 100, y: 100 },
      originalEvent: { button: 1, shiftKey: false },
    });
    expect(streetViewListener).not.toHaveBeenCalled();
    nativeMap.fire('click', {
      lngLat: { lng: 44.64, lat: 42.66 },
      point: { x: 100, y: 100 },
      originalEvent: { button: 0, shiftKey: false },
    });
    expect(streetViewListener).toHaveBeenCalledExactlyOnceWith({
      longitude: 44.64,
      latitude: 42.66,
    });
    expect(planningListener).not.toHaveBeenCalled();
    expect(facade.getPointInspection().status).toBe('closed');
    facade.destroy();
  });

  it.each(['track-editing', 'route-planning'] as const)(
    'lets a press on a border-zone entry triangle reveal the alert while %s',
    (mode) => {
      const nativeMap = new FakeNativeMap();
      nativeMap.renderedFeatures = [
        { layer: { id: borderZoneLayerIds.entries }, properties: { kind: 'entry' } },
        { layer: { id: routePlanLayerIds.waypoints }, properties: { kind: 'anchor' } },
      ];
      nativeMap.renderedLayers = [
        borderZoneLayerIds.entries,
        routePlanLayerIds.waypoints,
        routePlanLayerIds.direct,
      ];
      const facade = new MapLibreFacade(createTestServices().logger);
      facade.attach(nativeMap as unknown as MapLibreMap);
      facade.setInteractionMode(mode);
      const start = vi.fn(() => true);
      facade.setTrackPointDragHandlers({ start, move: vi.fn(), end: vi.fn() });
      const entryListener = vi.fn();
      const trackPointListener = vi.fn();
      const planningListener = vi.fn();
      facade.subscribeBorderZoneEntryClicks(entryListener);
      facade.subscribeTrackPointClicks(trackPointListener);
      facade.subscribePlanningClicks(planningListener);

      nativeMap.getCanvas().dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          buttons: 1,
          clientX: 100,
          clientY: 100,
          bubbles: true,
        }),
      );
      nativeMap.fire('click', {
        lngLat: { lng: 44.64, lat: 42.66 },
        point: { x: 100, y: 100 },
        originalEvent: { button: 0, shiftKey: false },
      });

      expect(start).not.toHaveBeenCalled();
      expect(entryListener).toHaveBeenCalledOnce();
      expect(trackPointListener).not.toHaveBeenCalled();
      expect(planningListener).not.toHaveBeenCalled();
      facade.destroy();
    },
  );

  it.each([
    { terrain: false, hitLayer: null },
    { terrain: true, hitLayer: null },
    { terrain: true, hitLayer: routePlanLayerIds.preview },
    { terrain: true, hitLayer: trackPointSelectionLayerIds.line },
  ])(
    'pans past a 100000-point path without projection: terrain=$terrain, layer=$hitLayer',
    ({ terrain, hitLayer }) => {
      const path = trackPathFromSegments(
        [
          Array.from({ length: 100_000 }, (_, index) => ({
            coordinate: [44 + index / 1_000_000, 42] as const,
          })),
        ],
        { stripElevation: false },
      );
      const nativeMap = new FakeNativeMap();
      nativeMap.initialTerrain = terrain ? { source: 'terrain-dem' } : null;
      nativeMap.renderedFeatures =
        hitLayer === null
          ? []
          : [{ layer: { id: hitLayer }, properties: { kind: 'direct' } }];
      const facade = new MapLibreFacade(createTestServices().logger);
      facade.attach(nativeMap as unknown as MapLibreMap);
      facade.setInteractionMode('track-editing');
      facade.setTrackPointDragHandlers({
        start: (projection) => nearestTrackPathDragTarget(path, projection) !== null,
        move: vi.fn(),
        end: vi.fn(),
      });
      const project = vi.spyOn(nativeMap, 'project');
      const pan = vi.fn();
      nativeMap.getCanvas().addEventListener('mousedown', pan);
      nativeMap.getCanvas().dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          buttons: 1,
          clientX: 100,
          clientY: 100,
          bubbles: true,
        }),
      );
      expect(pan).toHaveBeenCalledOnce();
      expect(project).not.toHaveBeenCalled();
      facade.destroy();
    },
  );

  it('bends an original solid recorded edge through native dragging with map-only preview and one Undo', () => {
    vi.useFakeTimers();
    const path = trackPathFromSegments(
      [[{ coordinate: [1, 1] }, { coordinate: [3, 1] }]],
      { stripElevation: false },
    );
    let draft = startTrackPathEdit(path, null);
    const base = draft;
    const nativeMap = new FakeNativeMap();
    // Recorded Line legs are solid: their actual map section chooses the routed layer.
    nativeMap.renderedFeatures = trackPathMapSections(path).map((section) => ({
      layer: { id: routePlanLayerIds[section.kind] },
      properties: { kind: section.kind },
    }));
    nativeMap.renderedLayers = nativeMap.renderedFeatures.map(({ layer }) => layer.id);
    vi.spyOn(nativeMap, 'project').mockImplementation(([lng, lat]) => ({
      x: lng * 100,
      y: lat * 100,
    }));
    vi.spyOn(nativeMap, 'unproject').mockImplementation((point) => ({
      lng: ('x' in point ? point.x : point[0]) / 100,
      lat: ('y' in point ? point.y : point[1]) / 100,
    }));
    const facade = new MapLibreFacade(createTestServices().logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    let target: TrackPathDragTarget | null = null;
    const previews: TrackPath[] = [];
    facade.setTrackPointDragHandlers({
      start: (projection) => {
        target = nearestTrackPathDragTarget(draft.path, projection);
        return target !== null;
      },
      move: (coordinate) => {
        if (target !== null) {
          previews.push(
            previewTrackPathDrag(draft.path, target, [
              coordinate.longitude,
              coordinate.latitude,
            ]),
          );
        }
      },
      end: (coordinate) => {
        if (target !== null && coordinate !== null) {
          draft = applyTrackPathDrag(draft, target, [
            coordinate.longitude,
            coordinate.latitude,
          ]);
        }
      },
    });
    const pan = vi.fn();
    nativeMap.getCanvas().addEventListener('mousedown', pan);
    nativeMap.getCanvas().dispatchEvent(
      new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        clientX: 200,
        clientY: 100,
        bubbles: true,
      }),
    );
    expect(target).toEqual({ kind: 'leg', afterAnchorId: 0 });
    expect(pan).not.toHaveBeenCalled();
    window.dispatchEvent(
      new MouseEvent('mousemove', { buttons: 1, clientX: 210, clientY: 140 }),
    );
    vi.advanceTimersToNextFrame();
    expect(previews.at(-1)?.anchors.map(({ point }) => point.coordinate)).toEqual([
      [1, 1],
      [2.1, 1.4],
      [3, 1],
    ]);
    expect(draft).toBe(base);
    expect(draft.path).toBe(path);
    expect(draft.history).toEqual([]);
    expect(path.anchors).toHaveLength(2);
    window.dispatchEvent(
      new MouseEvent('mouseup', { button: 0, clientX: 220, clientY: 150 }),
    );
    expect(draft.history).toHaveLength(1);
    expect(
      trackPathSaveContent(draft)?.trackPoints[0]?.map(({ coordinate }) => coordinate),
    ).toEqual([
      [1, 1],
      [2.2, 1.5],
      [3, 1],
    ]);
    draft = undoTrackPathEdit(draft);
    expect(draft.path).toBe(path);
    expect(draft.history).toEqual([]);
    facade.destroy();
  });

  it('leaves an actual Routes-mode edge to native panning after rendered-feature preflight', () => {
    const recorded = trackPathFromSegments(
      [[{ coordinate: [1, 1] }, { coordinate: [3, 1] }]],
      { stripElevation: false },
    );
    const draft = setTrackPathLegMode(startTrackPathEdit(recorded, null), 0, 'routes');
    const nativeMap = new FakeNativeMap();
    nativeMap.renderedFeatures = trackPathMapSections(draft.path).map((section) => ({
      layer: { id: routePlanLayerIds[section.kind] },
      properties: { kind: section.kind },
    }));
    nativeMap.renderedLayers = nativeMap.renderedFeatures.map(({ layer }) => layer.id);
    vi.spyOn(nativeMap, 'project').mockImplementation(([lng, lat]) => ({
      x: lng * 100,
      y: lat * 100,
    }));
    const facade = new MapLibreFacade(createTestServices().logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    const start = vi.fn(
      (projection: Parameters<TrackPointDragHandlers['start']>[0]) =>
        nearestTrackPathDragTarget(draft.path, projection) !== null,
    );
    const end = vi.fn();
    facade.setTrackPointDragHandlers({ start, move: vi.fn(), end });
    const pan = vi.fn();
    nativeMap.getCanvas().addEventListener('mousedown', pan);
    nativeMap.getCanvas().dispatchEvent(
      new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        clientX: 200,
        clientY: 100,
        bubbles: true,
      }),
    );
    expect(start).toHaveReturnedWith(false);
    expect(pan).toHaveBeenCalledOnce();
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    expect(end).not.toHaveBeenCalled();
    facade.destroy();
  });

  it('shows one snapped bend handle and clears it on miss, leave, press and camera movement', () => {
    vi.useFakeTimers();
    const path = trackPathFromSegments(
      [[{ coordinate: [1, 1] }, { coordinate: [3, 1] }]],
      { stripElevation: false },
    );
    const nativeMap = new FakeNativeMap();
    nativeMap.renderedLayers = [routePlanLayerIds.routed];
    nativeMap.renderedFeatures = [
      { layer: { id: routePlanLayerIds.routed }, properties: { kind: 'routed' } },
    ];
    vi.spyOn(nativeMap, 'project').mockImplementation(([lng, lat]) => ({
      x: lng * 100,
      y: lat * 100,
    }));
    const facade = new MapLibreFacade(createTestServices().logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    const hover = vi.fn((projection: Parameters<TrackPointDragHandlers['start']>[0]) =>
      trackPathBendHandle(path, projection),
    );
    facade.setTrackPointDragHandlers({
      hover,
      start: (projection) => nearestTrackPathDragTarget(path, projection) !== null,
      move: vi.fn(),
      end: vi.fn(),
    });
    const canvas = nativeMap.getCanvas();
    const handles = () =>
      nativeMap
        .getCanvasContainer()
        .querySelectorAll<HTMLElement>('.map-track-bend-handle');
    const move = (x = 200, y = 107) => {
      nativeMap.fire('mousemove', {
        point: { x, y },
        lngLat: { lng: x / 100, lat: y / 100 },
        originalEvent: new MouseEvent('mousemove', { clientX: x, clientY: y }),
      });
      vi.advanceTimersToNextFrame();
    };
    nativeMap.fire('mousemove', {
      point: { x: 190, y: 105 },
      lngLat: { lng: 1.9, lat: 1.05 },
      originalEvent: new MouseEvent('mousemove'),
    });
    nativeMap.fire('mousemove', {
      point: { x: 200, y: 107 },
      lngLat: { lng: 2, lat: 1.07 },
      originalEvent: new MouseEvent('mousemove'),
    });
    expect(hover).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(hover).toHaveBeenCalledOnce();
    expect(handles()).toHaveLength(1);
    const handle = handles()[0];
    expect(handle?.getAttribute('aria-hidden')).toBe('true');
    expect(handle?.style.left).toBe('200px');
    expect(handle?.style.top).toBe('100px');
    move(220, 105);
    expect(handles()).toHaveLength(1);
    expect(handles()[0]).toBe(handle);
    move(200, 140);
    expect(handles()).toHaveLength(0);
    move();
    canvas.dispatchEvent(new MouseEvent('mouseleave'));
    expect(handles()).toHaveLength(0);
    move();
    nativeMap.fire('movestart');
    expect(handles()).toHaveLength(0);
    nativeMap.fire('moveend');
    move();
    canvas.dispatchEvent(
      new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        clientX: 200,
        clientY: 100,
      }),
    );
    expect(handles()).toHaveLength(0);
    window.dispatchEvent(
      new MouseEvent('mousemove', { buttons: 1, clientX: 220, clientY: 130 }),
    );
    vi.advanceTimersToNextFrame();
    expect(handles()).toHaveLength(0);
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    facade.destroy();
    expect(handles()).toHaveLength(0);
  });

  it('gates bend hover before matching and cancels pending hints on mode, handlers and detach', () => {
    vi.useFakeTimers();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(createTestServices().logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    const hover = vi.fn(() => ({ x: 200, y: 100 }));
    const handlers = { hover, start: () => false, move: vi.fn(), end: vi.fn() };
    facade.setTrackPointDragHandlers(handlers);
    const handles = () =>
      nativeMap.getCanvasContainer().querySelectorAll('.map-track-bend-handle');
    const move = (options: MouseEventInit = {}) => {
      nativeMap.fire('mousemove', {
        point: { x: 200, y: 107 },
        lngLat: { lng: 2, lat: 1.07 },
        originalEvent: new MouseEvent('mousemove', {
          clientX: 200,
          clientY: 107,
          ...options,
        }),
      });
    };
    nativeMap.renderedFeatures = [];
    move();
    vi.advanceTimersToNextFrame();
    expect(hover).not.toHaveBeenCalled();
    expect(handles()).toHaveLength(0);
    nativeMap.renderedFeatures = [
      { layer: { id: routePlanLayerIds.direct }, properties: { kind: 'direct' } },
    ];
    for (const options of [
      { shiftKey: true },
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { buttons: 1 },
      { buttons: 2 },
      { buttons: 4 },
    ]) {
      move(options);
      vi.advanceTimersToNextFrame();
    }
    expect(hover).not.toHaveBeenCalled();
    expect(handles()).toHaveLength(0);
    move();
    vi.advanceTimersToNextFrame();
    expect(handles()).toHaveLength(1);
    move({ shiftKey: true });
    expect(handles()).toHaveLength(0);
    move();
    vi.advanceTimersToNextFrame();
    expect(handles()).toHaveLength(1);
    move();
    facade.setInteractionMode('default');
    expect(handles()).toHaveLength(0);
    vi.advanceTimersToNextFrame();
    expect(handles()).toHaveLength(0);
    facade.setInteractionMode('track-editing');
    move();
    vi.advanceTimersToNextFrame();
    expect(handles()).toHaveLength(1);
    move();
    const replacement = vi.fn(() => ({ x: 180, y: 100 }));
    facade.setTrackPointDragHandlers({ ...handlers, hover: replacement });
    expect(handles()).toHaveLength(0);
    vi.advanceTimersToNextFrame();
    expect(replacement).not.toHaveBeenCalled();
    move();
    vi.advanceTimersToNextFrame();
    expect(handles()).toHaveLength(1);
    move();
    facade.detachMap();
    expect(handles()).toHaveLength(0);
    vi.advanceTimersToNextFrame();
    expect(handles()).toHaveLength(0);
    expect(replacement).toHaveBeenCalledOnce();
    facade.destroy();
  });

  it('captures terrain-projected anchors outside the geographic coordinates at the hit-box corners', () => {
    const path = trackPathFromSegments([[{ coordinate: [44, 42] }]], {
      stripElevation: false,
    });
    const nativeMap = new FakeNativeMap();
    nativeMap.initialTerrain = { source: 'terrain-dem' };
    nativeMap.projectedPoint = { x: 100, y: 100 };
    // unproject returns 44.65/42.67, but relief projects this anchor inside the hit box.
    const facade = new MapLibreFacade(createTestServices().logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    let target: TrackPathDragTarget | null = null;
    facade.setTrackPointDragHandlers({
      start: (projection) => {
        target = nearestTrackPathDragTarget(path, projection);
        return target !== null;
      },
      move: vi.fn(),
      end: vi.fn(),
    });
    const pan = vi.fn();
    nativeMap.getCanvas().addEventListener('mousedown', pan);
    nativeMap.getCanvas().dispatchEvent(
      new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        clientX: 100,
        clientY: 100,
        bubbles: true,
      }),
    );
    expect(target).toEqual({ kind: 'anchor', anchorId: 0 });
    expect(pan).not.toHaveBeenCalled();
    facade.destroy();
  });

  it('keeps camera panning when editable layers are absent', () => {
    const nativeMap = new FakeNativeMap();
    nativeMap.renderedLayers = [];
    const facade = new MapLibreFacade(createTestServices().logger);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    facade.setTrackPointDragHandlers({
      start: () => true,
      move: vi.fn(),
      end: vi.fn(),
    });
    const pan = vi.fn();
    nativeMap.getCanvas().addEventListener('mousedown', pan);
    nativeMap.getCanvas().dispatchEvent(
      new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        clientX: 100,
        clientY: 100,
        bubbles: true,
      }),
    );
    expect(pan).toHaveBeenCalledOnce();
    expect(nativeMap.queryRenderedFeatures).not.toHaveBeenCalled();
    facade.destroy();
  });

  it.each(['route-planning', 'track-editing'] as const)(
    'keeps a captured stationary press as exactly one %s click',
    (mode) => {
      const services = createTestServices();
      const nativeMap = new FakeNativeMap();
      const facade = new MapLibreFacade(services.logger);
      const handlers = {
        start: vi.fn<TrackPointDragHandlers['start']>(() => true),
        move: vi.fn(),
        end: vi.fn(),
      } satisfies TrackPointDragHandlers;
      const planning = vi.fn();
      const track = vi.fn();
      const nativePan = vi.fn();
      const canvas = nativeMap.getCanvas();
      // A native click is emitted only if the DOM event reaches MapLibre.
      canvas.addEventListener('click', (originalEvent) => {
        nativeMap.fire('click', {
          originalEvent,
          point: { x: 102, y: 101 },
          lngLat: { lng: 44.65, lat: 42.67 },
        });
      });
      canvas.addEventListener('mousedown', nativePan);
      facade.attach(nativeMap as unknown as MapLibreMap);
      facade.setInteractionMode(mode);
      facade.setTrackPointDragHandlers(handlers);
      facade.subscribePlanningClicks(planning);
      facade.subscribeTrackPointClicks(track);

      canvas.dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          buttons: 1,
          clientX: 100,
          clientY: 100,
          bubbles: true,
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 102, clientY: 101, buttons: 1 }),
      );
      window.dispatchEvent(
        new MouseEvent('mouseup', { button: 0, clientX: 102, clientY: 101 }),
      );
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));

      expect(handlers.start).toHaveBeenCalledOnce();
      expect(handlers.start.mock.lastCall?.[0]).toMatchObject({
        pointer: { x: 100, y: 100 },
      });
      expect(handlers.move).not.toHaveBeenCalled();
      expect(handlers.end).toHaveBeenCalledExactlyOnceWith(null);
      expect(nativePan).not.toHaveBeenCalled();
      expect(planning).toHaveBeenCalledTimes(mode === 'route-planning' ? 1 : 0);
      expect(track).toHaveBeenCalledTimes(mode === 'track-editing' ? 1 : 0);
      if (mode === 'track-editing') {
        expect(track).toHaveBeenCalledWith({
          coordinate: { longitude: 44.65, latitude: 42.67 },
          toleranceMeters: 0,
          shiftKey: false,
        });
      }
      expect(facade.getPointInspection()).toEqual({ status: 'closed' });
      facade.destroy();
    },
  );

  it('throttles track dragging after four CSS pixels and commits the exact outside release without a click', () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const unproject = vi.spyOn(nativeMap, 'unproject').mockImplementation((point) => {
      const x = 'x' in point ? point.x : point[0];
      const y = 'y' in point ? point.y : point[1];
      return { lng: x / 100, lat: y / 100 };
    });
    const facade = new MapLibreFacade(services.logger);
    const handlers = {
      start: vi.fn(() => true),
      move: vi.fn(),
      end: vi.fn(),
    } satisfies TrackPointDragHandlers;
    const clicked = vi.fn();
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('route-planning');
    facade.setTrackPointDragHandlers(handlers);
    facade.subscribePlanningClicks(clicked);
    const canvas = nativeMap.getCanvas();
    canvas.dispatchEvent(
      new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        clientX: 100,
        clientY: 100,
      }),
    );
    window.dispatchEvent(
      new MouseEvent('mousemove', { buttons: 1, clientX: 103, clientY: 100 }),
    );
    vi.advanceTimersToNextFrame();
    expect(handlers.move).not.toHaveBeenCalled();
    window.dispatchEvent(
      new MouseEvent('mousemove', { buttons: 1, clientX: 104, clientY: 100 }),
    );
    window.dispatchEvent(
      new MouseEvent('mousemove', { buttons: 1, clientX: 108, clientY: 102 }),
    );
    expect(handlers.move).not.toHaveBeenCalled();
    expect(canvas.style.cursor).toBe('grabbing');
    vi.advanceTimersToNextFrame();
    expect(handlers.move).toHaveBeenCalledExactlyOnceWith({
      longitude: 1.08,
      latitude: 1.02,
    });
    window.dispatchEvent(
      new MouseEvent('mousemove', { buttons: 1, clientX: 115, clientY: 110 }),
    );
    // Release is on the window, outside the canvas, and precedes the queued frame.
    window.dispatchEvent(
      new MouseEvent('mouseup', { button: 0, clientX: 900, clientY: 600 }),
    );
    expect(handlers.end).toHaveBeenCalledExactlyOnceWith({
      longitude: 9,
      latitude: 6,
    });
    expect(canvas.style.cursor).toBe('crosshair');
    vi.advanceTimersToNextFrame();
    expect(handlers.move).toHaveBeenCalledTimes(1);
    nativeMap.fire('click', {
      originalEvent: { button: 0 },
      lngLat: { lng: 9, lat: 6 },
    });
    expect(clicked).not.toHaveBeenCalled();
    // A fresh press is not suppressed by the preceding drag.
    handlers.start.mockReturnValue(false);
    canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1 }));
    nativeMap.fire('click', {
      originalEvent: { button: 0 },
      lngLat: { lng: 2, lat: 3 },
    });
    expect(clicked).toHaveBeenCalledExactlyOnceWith({ longitude: 2, latitude: 3 });
    facade.destroy();
    unproject.mockRestore();
  });

  it('leaves misses, modified presses, non-editing modes, controls and markers native', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const container = document.createElement('div');
    container.append(nativeMap.getCanvas());
    const getContainer = vi
      .spyOn(nativeMap, 'getCanvasContainer')
      .mockReturnValue(container);
    const facade = new MapLibreFacade(services.logger);
    const handlers = { start: vi.fn(() => false), move: vi.fn(), end: vi.fn() };
    const nativePan = vi.fn();
    container.addEventListener('mousedown', nativePan);
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    facade.setTrackPointDragHandlers(handlers);
    const press = (target: HTMLElement, options: MouseEventInit = {}) => {
      const event = new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        bubbles: true,
        cancelable: true,
        ...options,
      });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    };
    press(nativeMap.getCanvas());
    expect(handlers.start).toHaveBeenCalledOnce();
    handlers.start.mockReturnValue(true);
    press(nativeMap.getCanvas(), { shiftKey: true });
    press(nativeMap.getCanvas(), { ctrlKey: true });
    press(nativeMap.getCanvas(), { altKey: true });
    press(nativeMap.getCanvas(), { metaKey: true });
    press(nativeMap.getCanvas(), { button: 2, buttons: 2 });
    const control = document.createElement('button');
    const marker = document.createElement('div');
    container.append(control, marker);
    press(control);
    press(marker);
    for (const mode of [
      'default',
      'measurement',
      'marker-placement',
    ] satisfies MapInteractionMode[]) {
      facade.setInteractionMode(mode);
      press(nativeMap.getCanvas());
    }
    expect(handlers.start).toHaveBeenCalledOnce();
    expect(handlers.end).not.toHaveBeenCalled();
    expect(nativePan).toHaveBeenCalledTimes(11);
    facade.destroy();
    getContainer.mockRestore();
  });

  it('leaves Shift selection clicks untouched when drag handlers are installed', () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const facade = new MapLibreFacade(services.logger);
    const handlers = { start: vi.fn(() => true), move: vi.fn(), end: vi.fn() };
    const clicked = vi.fn();
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('track-editing');
    facade.setTrackPointDragHandlers(handlers);
    facade.subscribeTrackPointClicks(clicked);
    nativeMap
      .getCanvas()
      .dispatchEvent(
        new MouseEvent('mousedown', { button: 0, buttons: 1, shiftKey: true }),
      );
    nativeMap.fire('click', {
      originalEvent: { button: 0, shiftKey: true },
      point: { x: 100, y: 100 },
      lngLat: { lng: 44.65, lat: 42.67 },
    });
    expect(handlers.start).not.toHaveBeenCalled();
    expect(handlers.end).not.toHaveBeenCalled();
    expect(clicked).toHaveBeenCalledExactlyOnceWith({
      coordinate: { longitude: 44.65, latitude: 42.67 },
      toleranceMeters: 0,
      shiftKey: true,
    });
    facade.destroy();
  });

  it.each(['blur', 'Escape', 'mode', 'handlers', 'detach'] as const)(
    'cancels a captured drag on %s and removes pending work and global listeners',
    (reason) => {
      vi.useFakeTimers();
      const services = createTestServices();
      const nativeMap = new FakeNativeMap();
      const facade = new MapLibreFacade(services.logger);
      const handlers = { start: vi.fn(() => true), move: vi.fn(), end: vi.fn() };
      const clicked = vi.fn();
      facade.attach(nativeMap as unknown as MapLibreMap);
      facade.setInteractionMode('route-planning');
      facade.setTrackPointDragHandlers(handlers);
      facade.subscribePlanningClicks(clicked);
      const canvas = nativeMap.getCanvas();
      canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1 }));
      window.dispatchEvent(
        new MouseEvent('mousemove', { buttons: 1, clientX: 10, clientY: 10 }),
      );
      expect(canvas.style.cursor).toBe('grabbing');
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'Escape') {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      }
      if (reason === 'mode') facade.setInteractionMode('default');
      if (reason === 'handlers') facade.setTrackPointDragHandlers(null);
      if (reason === 'detach') facade.detachMap();
      expect(handlers.end).toHaveBeenCalledExactlyOnceWith(null);
      expect(canvas.style.cursor).toBe(
        reason === 'mode' || reason === 'detach' ? '' : 'crosshair',
      );
      const moved = new MouseEvent('mousemove', {
        buttons: 1,
        clientX: 20,
        clientY: 20,
        cancelable: true,
      });
      window.dispatchEvent(moved);
      window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersToNextFrame();
      expect(moved.defaultPrevented).toBe(false);
      expect(handlers.end).toHaveBeenCalledTimes(1);
      expect(handlers.move).not.toHaveBeenCalled();
      nativeMap.fire('click', {
        originalEvent: { button: 0 },
        lngLat: { lng: 44.65, lat: 42.67 },
      });
      expect(facade.getPointInspection()).toEqual({ status: 'closed' });
      expect(clicked).not.toHaveBeenCalled();
      facade.destroy();
      // Detach removes the permanent canvas capture listeners as well.
      const down = new MouseEvent('mousedown', {
        button: 0,
        buttons: 1,
        cancelable: true,
      });
      canvas.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(false);
      expect(handlers.start).toHaveBeenCalledTimes(1);
    },
  );

  it('clears stale planning previews and wraps drag coordinates and projected worlds', () => {
    vi.useFakeTimers();
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const setPlannedLinePreview = vi.fn();
    const clearPlannedLinePreview = vi.fn();
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      setPlannedLinePreview,
      clearPlannedLinePreview,
    } as unknown as MapLibreLayerController;
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      layerController,
    );
    const handlers = {
      start: vi.fn<TrackPointDragHandlers['start']>(() => true),
      move: vi.fn(),
      end: vi.fn(),
    };
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setInteractionMode('route-planning');
    facade.setPlanningPreview({ anchor: { longitude: 44, latitude: 42 } });
    nativeMap.fire('mousemove', { point: { x: 100, y: 100 } });
    expect(setPlannedLinePreview).toHaveBeenCalled();
    clearPlannedLinePreview.mockClear();
    const unproject = vi
      .spyOn(nativeMap, 'unproject')
      .mockReturnValue({ lng: 541, lat: 42 });
    const project = vi.spyOn(nativeMap, 'project');
    facade.setTrackPointDragHandlers(handlers);
    nativeMap
      .getCanvas()
      .dispatchEvent(new MouseEvent('mousedown', { button: 0, buttons: 1 }));
    expect(clearPlannedLinePreview).toHaveBeenCalledExactlyOnceWith('route-plan');
    const projection = handlers.start.mock.lastCall?.[0];
    if (projection === undefined) throw new Error('Expected screen projection.');
    projection.project([-179, 42]);
    expect(project).toHaveBeenLastCalledWith([541, 42]);
    window.dispatchEvent(
      new MouseEvent('mousemove', { buttons: 1, clientX: 10, clientY: 10 }),
    );
    vi.advanceTimersToNextFrame();
    expect(handlers.move).toHaveBeenCalledExactlyOnceWith({
      longitude: -179,
      latitude: 42,
    });
    unproject.mockReturnValue({ lng: -541, lat: 43 });
    window.dispatchEvent(
      new MouseEvent('mouseup', { button: 0, clientX: 20, clientY: 20 }),
    );
    expect(handlers.end).toHaveBeenCalledExactlyOnceWith({
      longitude: 179,
      latitude: 43,
    });
    facade.destroy();
  });

  it('publishes primary planning clicks and labels the cursor for the active mode', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const listener = vi.fn();
    const setPlannedLinePreview = vi.fn();
    const clearPlannedLinePreview = vi.fn();
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      setPlannedLinePreview,
      clearPlannedLinePreview,
    } as unknown as MapLibreLayerController;
    const sampleMany = vi.fn<ElevationProvider['sampleMany']>(() =>
      Promise.resolve([
        { status: 'available', meters: 1_000 },
        { status: 'available', meters: 1_985.4 },
      ]),
    );
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      layerController,
      { sample: vi.fn(), sampleMany },
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    const unsubscribe = facade.subscribePlanningClicks(listener);

    facade.setPlanningPreview({ anchor: { longitude: 44.64, latitude: 42.66 } });
    facade.setInteractionMode('route-planning');
    nativeMap.fire('mousemove', { point: { x: 100, y: 100 } });
    expect(setPlannedLinePreview).toHaveBeenLastCalledWith(
      'route-plan',
      [44.64, 42.66],
      [44.65, 42.67],
      '1.4\u00a0km',
    );
    expect(sampleMany).not.toHaveBeenCalled();
    facade.setPlanningPreview({ anchor: { longitude: 44.66, latitude: 42.68 } });
    expect(clearPlannedLinePreview).toHaveBeenLastCalledWith('route-plan');

    nativeMap.fire('click', {
      lngLat: { lng: 44.64, lat: 42.66 },
      originalEvent: { button: 1 },
    });
    expect(listener).not.toHaveBeenCalled();
    nativeMap.fire('click', {
      lngLat: { lng: 44.64, lat: 42.66 },
      originalEvent: { button: 0 },
    });
    expect(listener).toHaveBeenCalledWith({ longitude: 44.64, latitude: 42.66 });

    facade.setPlanningPreview({
      anchor: { longitude: 44.66, latitude: 42.68 },
      measurement: {
        origin: { longitude: 44.6, latitude: 42.6 },
        distanceMeters: 3_600,
      },
    });
    facade.setInteractionMode('measurement');
    expect(nativeMap.getCanvas().style.cursor).toBe('crosshair');
    nativeMap.fire('mousemove', { point: { x: 100, y: 100 } });
    // The ruler totals the measured distance plus the cursor segment, then adds the
    // terrain change from its first point once the cursor sample resolves.
    expect(setPlannedLinePreview).toHaveBeenLastCalledWith(
      'measurement',
      [44.66, 42.68],
      [44.65, 42.67],
      '5.0\u00a0km',
    );
    expect(sampleMany).toHaveBeenCalledWith(
      [
        { longitude: 44.6, latitude: 42.6 },
        { longitude: 44.65, latitude: 42.67 },
      ],
      expect.any(AbortSignal),
    );
    await vi.waitFor(() => {
      expect(setPlannedLinePreview).toHaveBeenLastCalledWith(
        'measurement',
        [44.66, 42.68],
        [44.65, 42.67],
        '5.0\u00a0km\nElevation +985\u00a0m',
      );
    });
    nativeMap.fire('click', {
      lngLat: { lng: 44.7, lat: 42.7 },
      originalEvent: { button: 0 },
    });
    expect(listener).toHaveBeenLastCalledWith({ longitude: 44.7, latitude: 42.7 });

    facade.setInteractionMode('default');
    expect(clearPlannedLinePreview).toHaveBeenLastCalledWith('measurement');
    nativeMap.fire('mousemove', { point: { x: 100, y: 100 } });
    expect(setPlannedLinePreview).toHaveBeenCalledTimes(3);
    expect(clearPlannedLinePreview).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('labels the touch ruler total at its last point instead of following taps', async () => {
    const services = createTestServices();
    const nativeMap = new FakeNativeMap();
    const setPlannedLinePreview = vi.fn();
    const clearPlannedLinePreview = vi.fn();
    const layerController = {
      attach: vi.fn(),
      detach: vi.fn(),
      setPlannedLinePreview,
      clearPlannedLinePreview,
    } as unknown as MapLibreLayerController;
    const sampleMany = vi.fn<ElevationProvider['sampleMany']>(() =>
      Promise.resolve([
        { status: 'available', meters: 1_000 },
        { status: 'available', meters: 1_250 },
      ]),
    );
    const facade = new MapLibreFacade(
      services.logger,
      undefined,
      undefined,
      undefined,
      layerController,
      { sample: vi.fn(), sampleMany },
    );
    facade.attach(nativeMap as unknown as MapLibreMap);
    facade.setCursorPreviewEnabled(false);
    facade.setInteractionMode('measurement');

    // A first tap has nothing to measure yet.
    facade.setPlanningPreview({
      anchor: { longitude: 44.6, latitude: 42.6 },
      measurement: { origin: { longitude: 44.6, latitude: 42.6 }, distanceMeters: 0 },
    });
    expect(setPlannedLinePreview).not.toHaveBeenCalled();

    facade.setPlanningPreview({
      anchor: { longitude: 44.66, latitude: 42.68 },
      measurement: {
        origin: { longitude: 44.6, latitude: 42.6 },
        distanceMeters: 3_600,
      },
    });
    expect(setPlannedLinePreview).toHaveBeenLastCalledWith(
      'measurement',
      [44.66, 42.68],
      [44.66, 42.68],
      '3.6\u00a0km',
    );
    await vi.waitFor(() => {
      expect(setPlannedLinePreview).toHaveBeenLastCalledWith(
        'measurement',
        [44.66, 42.68],
        [44.66, 42.68],
        '3.6\u00a0km\nElevation +250\u00a0m',
      );
    });

    // Taps emit compatibility mouse events; they must not move or clear the readout.
    const calls = setPlannedLinePreview.mock.calls.length;
    nativeMap.fire('mousemove', { point: { x: 100, y: 100 } });
    nativeMap.getCanvas().dispatchEvent(new MouseEvent('mouseleave'));
    expect(setPlannedLinePreview).toHaveBeenCalledTimes(calls);
    expect(clearPlannedLinePreview).not.toHaveBeenCalled();
  });

  describe('render benchmark sun shadows', () => {
    const shadowMetrics: TerrainShadowMetricsSnapshot = {
      tilesRendered: 0,
      tilesFromCache: 0,
      tilesFailed: 0,
      pendingTiles: 0,
      totalComputeMs: 0,
      maxComputeMs: 0,
      totalDemFetchMs: 0,
      demTilesFetched: 0,
      memoryBytes: 0,
      stages: {},
    };
    const previousInstantMs = Date.parse('2026-07-01T09:00:00Z');
    const benchmarkInstantMs = Date.parse('2026-12-21T05:30:00Z');

    function createBenchmarkFacade() {
      const services = createTestServices();
      const nativeMap = new FakeNativeMap();
      nativeMap.initialTerrain = { source: 'terrain-dem', exaggeration: 1.15 };
      const setSunShadow = vi.fn<MapLibreLayerController['setSunShadow']>();
      const facade = new MapLibreFacade(
        services.logger,
        undefined,
        undefined,
        undefined,
        {
          attach: vi.fn(),
          detach: vi.fn(),
          handleRasterSourceData: vi.fn(() => false),
          handleRasterSourceFailure: vi.fn(),
          handleRasterSourceRecovered: vi.fn(),
          isRasterSourceRecoveryComplete: vi.fn(() => false),
          setTerrainInteractionActive: vi.fn(),
          setPlannedLinePreview: vi.fn(),
          clearPlannedLinePreview: vi.fn(),
          setSunShadow,
          getSunShadowMetrics: vi.fn(() => shadowMetrics),
          resetSunShadowMetrics: vi.fn(),
        },
      );
      facade.attach(nativeMap as unknown as MapLibreMap);
      nativeMap.fire('load');
      vi.mocked(runRenderBenchmark).mockReset();
      return { facade, setSunShadow };
    }

    it('restores the previous sun shadows when a sun-shadow run is stopped', async () => {
      const { facade, setSunShadow } = createBenchmarkFacade();
      mapLayerStore.setState({
        sunShadow: {
          enabled: false,
          instantMs: previousInstantMs,
          availability: 'available',
          playback: { status: 'idle' },
          noticePending: false,
          startTime: defaultSunShadowStartTime,
        },
      });
      vi.mocked(runRenderBenchmark).mockImplementation(
        (_map, _onStep, signal, sunShadow) => {
          sunShadow?.setInstant(benchmarkInstantMs);
          return new Promise((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                reject(new Error('The benchmark stopped.'));
              },
              { once: true },
            );
          });
        },
      );
      const stop = new AbortController();

      const run = facade.runRenderBenchmark(vi.fn(), stop.signal, { sunShadows: true });
      stop.abort();

      await expect(run).rejects.toThrow('The benchmark stopped.');
      expect(setSunShadow.mock.calls).toEqual([
        [{ enabled: true, instantMs: benchmarkInstantMs, keepNotice: true }],
        [{ enabled: false, instantMs: previousInstantMs, keepNotice: true }],
      ]);
      facade.destroy();
    });

    it('refuses a sun-shadow run where shadows cannot render', async () => {
      const { facade, setSunShadow } = createBenchmarkFacade();
      mapLayerStore.setState({
        sunShadow: {
          enabled: true,
          instantMs: previousInstantMs,
          availability: 'unavailable',
          playback: { status: 'idle' },
          noticePending: false,
          startTime: defaultSunShadowStartTime,
        },
      });

      await expect(
        facade.runRenderBenchmark(vi.fn(), new AbortController().signal, {
          sunShadows: true,
        }),
      ).rejects.toThrow(
        'This browser cannot render sun shadows, so the sun-shadow benchmark cannot run.',
      );
      expect(runRenderBenchmark).not.toHaveBeenCalled();
      expect(setSunShadow).not.toHaveBeenCalled();
      facade.destroy();
    });

    it('measures a plain run without the default sun shadows and restores them', async () => {
      const { facade, setSunShadow } = createBenchmarkFacade();
      mapLayerStore.setState({
        sunShadow: {
          enabled: true,
          instantMs: previousInstantMs,
          availability: 'available',
          playback: { status: 'idle' },
          noticePending: false,
          startTime: defaultSunShadowStartTime,
        },
      });
      vi.mocked(runRenderBenchmark).mockRejectedValue(new Error('No WebGL.'));

      await expect(
        facade.runRenderBenchmark(vi.fn(), new AbortController().signal, {
          sunShadows: false,
        }),
      ).rejects.toThrow('No WebGL.');
      expect(vi.mocked(runRenderBenchmark).mock.calls[0]?.[3]).toBeNull();
      expect(setSunShadow.mock.calls).toEqual([
        [{ enabled: false, instantMs: previousInstantMs, keepNotice: true }],
        [{ enabled: true, instantMs: previousInstantMs, keepNotice: true }],
      ]);
      facade.destroy();
    });
  });

  describe('track video camera', () => {
    const route: TrackVideoRoute = {
      points: [
        { coordinate: [43.1, 42.7], distanceMeters: 0, sourceSegmentIndex: 0 },
        { coordinate: [43.2, 42.7], distanceMeters: 8_180, sourceSegmentIndex: 0 },
      ],
      elapsedSeconds: [0, 7_200],
      recordedTime: false,
      startMs: Date.parse('2026-07-01T05:00:00Z'),
      ascentMeters: undefined,
      segments: [{ type: 'descent', startMeters: 0, endMeters: 8_180 }],
      terrain: null,
      fixedSunInstantMs: null,
      labels: { time: () => 'clock', distance: () => 'km', ascent: () => 'm' },
      overlayBottomShare: 0,
    };

    /** The route with DEM from `elevationAt`, loaded through `loadTerrainSampler`. */
    function withTerrain(
      loadTerrainSampler: TerrainSamplerSource['loadTerrainSampler'],
    ): TrackVideoRoute {
      return {
        ...route,
        points: [
          { coordinate: [43.1, 42.7], distanceMeters: 0, sourceSegmentIndex: 0 },
          { coordinate: [43.1006, 42.7], distanceMeters: 50, sourceSegmentIndex: 0 },
          { coordinate: [43.1015, 42.7], distanceMeters: 120, sourceSegmentIndex: 0 },
          { coordinate: [43.102, 42.7], distanceMeters: 180, sourceSegmentIndex: 0 },
          { coordinate: [43.2, 42.7], distanceMeters: 8_180, sourceSegmentIndex: 0 },
        ],
        elapsedSeconds: [0, 45, 105, 160, 7_200],
        terrain: { loadTerrainSampler },
      };
    }

    function createTrackVideoFacade(
      recordTrackVideo: MapLibreLayerController['recordTrackVideo'],
      options: { readonly terrain?: boolean } = {},
    ) {
      const services = createTestServices();
      const nativeMap = new FakeNativeMap();
      if (options.terrain === true) {
        nativeMap.initialTerrain = { source: 'terrain-dem', exaggeration: 1.15 };
      }
      const onViewSettled = vi.fn();
      const facade = new MapLibreFacade(
        services.logger,
        onViewSettled,
        undefined,
        undefined,
        {
          attach: vi.fn(),
          detach: vi.fn(),
          handleRasterSourceData: vi.fn(),
          handleRasterSourceFailure: vi.fn(),
          handleRasterSourceRecovered: vi.fn(),
          isRasterSourceRecoveryComplete: vi.fn(() => true),
          setTerrainInteractionActive: vi.fn(),
          setPlannedLinePreview: vi.fn(),
          clearPlannedLinePreview: vi.fn(),
          recordTrackVideo,
        },
      );
      // jsdom lays nothing out; the camera's distance follows the canvas height.
      Object.defineProperty(nativeMap.getCanvas(), 'clientHeight', { value: 900 });
      facade.attach(nativeMap as unknown as MapLibreMap);
      nativeMap.fire('load');
      const before = facade.getCamera();
      nativeMap.jumpCalls.splice(0);
      onViewSettled.mockClear();
      return { facade, nativeMap, onViewSettled, before, services };
    }

    it('persists none of its frames and restores the camera afterwards', async () => {
      const { facade, nativeMap, onViewSettled, before } = createTrackVideoFacade(
        () => {
          nativeMap.jumpTo({ center: [43.15, 42.7], zoom: 14 }, trackVideoCameraJump);
          return Promise.resolve(Uint8Array.of(1));
        },
      );

      await expect(
        facade.recordTrackVideo(route, new AbortController().signal, vi.fn()),
      ).resolves.toEqual(Uint8Array.of(1));

      expect(nativeMap.jumpCalls).toHaveLength(2);
      expect(onViewSettled).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ camera: before }),
      );
      facade.destroy();
    });

    it("keeps the user's view when their move stops the recording", async () => {
      // The test tsconfig predates `Promise.withResolvers`, so the executor form remains.
      let stop: (error: unknown) => void = () => undefined;
      const stopped = new Promise<Uint8Array>((_resolve, reject) => {
        stop = reject;
      });
      let started: () => void = () => undefined;
      const running = new Promise<void>((resolve) => {
        started = resolve;
      });
      const { facade, nativeMap, onViewSettled } = createTrackVideoFacade(() => {
        started();
        return stopped;
      });

      const recording = facade.recordTrackVideo(
        route,
        new AbortController().signal,
        vi.fn(),
      );
      await running;
      nativeMap.easeTo({ center: [44, 42], zoom: 9 });
      nativeMap.fire('movestart', {});
      nativeMap.fire('moveend', {});
      stop(new DOMException('Aborted.', 'AbortError'));

      await expect(recording).rejects.toMatchObject({ name: 'AbortError' });
      expect(nativeMap.jumpCalls).toEqual([]);
      expect(onViewSettled).toHaveBeenCalledOnce();
      expect(onViewSettled.mock.calls[0]?.[0]).toMatchObject({
        camera: { longitude: 44, latitude: 42, zoom: 9 },
      });
      facade.destroy();
    });

    it("turns the 3D camera aside where the route's DEM hides the hiker", async () => {
      // A slope climbing steeply westward, behind an eastbound hiker.
      const sampler: LoadedTerrainSampler = {
        elevationAt: (_latitude, longitude) => 1_000 + (43.2 - longitude) * 300_000,
        baseResolutionMeters: 30,
        maximumElevationMeters: 5_000_000,
      };
      const loadTerrainSampler = vi.fn<TerrainSamplerSource['loadTerrainSampler']>(() =>
        Promise.resolve(sampler),
      );
      const recordTrackVideo = vi.fn<MapLibreLayerController['recordTrackVideo']>(() =>
        Promise.resolve(Uint8Array.of(1)),
      );
      const { facade } = createTrackVideoFacade(recordTrackVideo, { terrain: true });

      await facade.recordTrackVideo(
        withTerrain(loadTerrainSampler),
        new AbortController().signal,
        vi.fn(),
      );

      // One route point per 100 m, and the finish.
      expect(loadTerrainSampler).toHaveBeenCalledExactlyOnceWith(
        [
          { longitude: 43.1, latitude: 42.7 },
          { longitude: 43.1015, latitude: 42.7 },
          { longitude: 43.2, latitude: 42.7 },
        ],
        expect.any(AbortSignal),
      );
      // Eastbound travel faces 90°; the camera has turned well to the side.
      const frame = recordTrackVideo.mock.calls[0]?.[0].frames[300];
      expect(Math.abs((frame?.bearing ?? 90) - 90)).toBeGreaterThan(30);
      facade.destroy();
    });

    it('loads no DEM in 2D and faces the course', async () => {
      const loadTerrainSampler = vi.fn<TerrainSamplerSource['loadTerrainSampler']>();
      const recordTrackVideo = vi.fn<MapLibreLayerController['recordTrackVideo']>(() =>
        Promise.resolve(Uint8Array.of(1)),
      );
      const { facade } = createTrackVideoFacade(recordTrackVideo);

      await facade.recordTrackVideo(
        withTerrain(loadTerrainSampler),
        new AbortController().signal,
        vi.fn(),
      );

      expect(loadTerrainSampler).not.toHaveBeenCalled();
      expect(recordTrackVideo.mock.calls[0]?.[0].frames[300]?.bearing).toBeCloseTo(90);
      facade.destroy();
    });

    it('records facing the course when the DEM fails to load', async () => {
      const recordTrackVideo = vi.fn<MapLibreLayerController['recordTrackVideo']>(() =>
        Promise.resolve(Uint8Array.of(1)),
      );
      const { facade, services } = createTrackVideoFacade(recordTrackVideo, {
        terrain: true,
      });

      await expect(
        facade.recordTrackVideo(
          withTerrain(() => Promise.reject(new Error('Tile failed.'))),
          new AbortController().signal,
          vi.fn(),
        ),
      ).resolves.toEqual(Uint8Array.of(1));

      expect(
        services.logger
          .getEvents()
          .filter((event) => event.name === 'map.track-video.occlusion-failed'),
      ).toMatchObject([{ level: 'warn' }]);
      expect(recordTrackVideo.mock.calls[0]?.[0].frames[300]?.bearing).toBeCloseTo(90);
      facade.destroy();
    });

    it("stops while it prepares when the user moves the map, keeping the user's view", async () => {
      // DEM loading that only ends when aborted.
      const loadTerrainSampler = vi.fn<TerrainSamplerSource['loadTerrainSampler']>(
        (_coordinates, abort) =>
          new Promise((_resolve, reject) => {
            abort.addEventListener('abort', () => {
              reject(new DOMException('Aborted.', 'AbortError'));
            });
          }),
      );
      const recordTrackVideo = vi.fn<MapLibreLayerController['recordTrackVideo']>();
      const { facade, nativeMap, onViewSettled } = createTrackVideoFacade(
        recordTrackVideo,
        { terrain: true },
      );

      const recording = facade.recordTrackVideo(
        withTerrain(loadTerrainSampler),
        new AbortController().signal,
        vi.fn(),
      );
      nativeMap.easeTo({ center: [44, 42], zoom: 9 });
      nativeMap.fire('movestart', {});
      nativeMap.fire('moveend', {});

      await expect(recording).rejects.toMatchObject({ name: 'AbortError' });
      expect(loadTerrainSampler).toHaveBeenCalledOnce();
      expect(recordTrackVideo).not.toHaveBeenCalled();
      expect(nativeMap.jumpCalls).toEqual([]);
      expect(onViewSettled.mock.calls[0]?.[0]).toMatchObject({
        camera: { longitude: 44, latitude: 42, zoom: 9 },
      });
      facade.destroy();
    });

    it('stops as stopped when the map closes while it prepares', async () => {
      // DEM loading that fails with the abort reason, as the raster provider does.
      const loadTerrainSampler = vi.fn<TerrainSamplerSource['loadTerrainSampler']>(
        (_coordinates, abort) =>
          new Promise((_resolve, reject) => {
            abort.addEventListener('abort', () => {
              try {
                abort.throwIfAborted();
              } catch (error) {
                reject(error instanceof Error ? error : new Error(String(error)));
              }
            });
          }),
      );
      const { facade } = createTrackVideoFacade(vi.fn(), { terrain: true });

      const recording = facade.recordTrackVideo(
        withTerrain(loadTerrainSampler),
        new AbortController().signal,
        vi.fn(),
      );
      facade.destroy();

      await expect(recording).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('stops without starting over a camera move under way, leaving it alone', async () => {
      const recordTrackVideo = vi.fn<MapLibreLayerController['recordTrackVideo']>();
      const { facade, nativeMap } = createTrackVideoFacade(recordTrackVideo);
      nativeMap.moving = true;

      await expect(
        facade.recordTrackVideo(route, new AbortController().signal, vi.fn()),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(recordTrackVideo).not.toHaveBeenCalled();
      expect(nativeMap.jumpCalls).toEqual([]);
      facade.destroy();
    });
  });
});
