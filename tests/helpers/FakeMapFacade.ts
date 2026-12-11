import type {
  MapFacade,
  MapInteractionMode,
  MapViewportMovement,
  PlanningPreview,
  TrackPointClick,
  TrackPointDragHandlers,
  TrackPointPointer,
} from '@/presentation/map/MapFacade';
import {
  defaultGeorgiaCamera,
  type MapCoordinate,
  type MapCamera,
  type MapCameraStep,
  type MapDebugOptions,
  type MapDiagnosticsSnapshot,
  type MapFitPadding,
  type MapPointInspection,
  type NearbyPoi,
  type MapTravelPath,
  type MapViewportBounds,
  type MapViewportSnapshot,
  type TerrainMode,
  type TerrainTransitionResult,
} from '@/presentation/map/mapTypes';
import type {
  RenderBenchmarkReport,
  RenderBenchmarkStep,
} from '@/presentation/map/renderBenchmark';
import type { TrackVideoRoute } from '@/presentation/map/trackVideo';

export class FakeMapFacade implements MapFacade {
  readonly #listeners = new Set<() => void>();
  readonly #planningClickListeners = new Set<(coordinate: MapCoordinate) => void>();
  readonly #streetViewClickListeners = new Set<(coordinate: MapCoordinate) => void>();
  readonly #trackPointClickListeners = new Set<(click: TrackPointClick) => void>();
  readonly #borderZoneEntryClickListeners = new Set<() => void>();
  readonly #trackPointHoverListeners = new Set<
    (pointer: TrackPointPointer | null) => void
  >();
  readonly #movementListeners = new Set<(event: MapViewportMovement) => void>();
  public destroyed = false;
  public debugOptions: MapDebugOptions | null = null;
  public terrainModeRequests: TerrainMode[] = [];
  public interactionModes: MapInteractionMode[] = [];
  public planningPreviews: (PlanningPreview | null)[] = [];
  public trackPointDragHandlers: TrackPointDragHandlers | null = null;
  public navigationRequests: {
    readonly longitude: number;
    readonly latitude: number;
    readonly zoom?: number;
  }[] = [];
  public navigationPaddingRequests: (MapFitPadding | undefined)[] = [];
  public fitBoundsRequests: {
    readonly bounds: MapViewportBounds;
    readonly maxZoom: number;
    readonly padding: MapFitPadding | undefined;
    readonly path: MapTravelPath | undefined;
  }[] = [];
  public northResets = 0;
  public readonly cameraSteps: MapCameraStep[] = [];
  public readonly trackVideoRequests: TrackVideoRoute[] = [];
  public pointInspection: MapPointInspection = { status: 'closed' };
  public readonly pointInspectionContent = document.createElement('div');
  public pointInspectionPopupEnabled = true;
  public cursorPreviewEnabled = true;
  public pointInspectionRequests: MapCoordinate[] = [];
  public pointInspectionOptions: (
    { readonly refreshNearbyPoiWhenSettled?: boolean } | undefined
  )[] = [];
  public pointInspectionRevealInsets: number[] = [];
  public nearestPoi: NearbyPoi | null = null;
  public terrainTransition:
    ((mode: TerrainMode) => Promise<TerrainTransitionResult>) | null = null;
  public snapshot: MapDiagnosticsSnapshot = {
    lifecycle: 'loading',
    camera: defaultGeorgiaCamera,
    terrainMode: 'flat',
    styleId: 'test-style',
    sourceIds: [],
    layerIds: ['background'],
    lastIdleAt: null,
    webGlContext: 'unknown',
    webGlCapabilities: {
      contextType: 'unknown',
      version: null,
      maxTextureSize: null,
      antialias: null,
    },
    recoverableFailures: [],
    message: null,
  };
  public viewportSnapshot: MapViewportSnapshot = {
    bounds: { west: 42.8, south: 41.6, east: 44, north: 42.6 },
    center: {
      longitude: defaultGeorgiaCamera.longitude,
      latitude: defaultGeorgiaCamera.latitude,
    },
    zoom: 8,
  };

  public subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  public subscribeViewportMovement(
    listener: (event: MapViewportMovement) => void,
  ): () => void {
    this.#movementListeners.add(listener);
    return () => {
      this.#movementListeners.delete(listener);
    };
  }

  public subscribePlanningClicks(
    listener: (coordinate: MapCoordinate) => void,
  ): () => void {
    this.#planningClickListeners.add(listener);
    return () => {
      this.#planningClickListeners.delete(listener);
    };
  }

  public emitPlanningClick(coordinate: MapCoordinate): void {
    for (const listener of this.#planningClickListeners) listener(coordinate);
  }

  public subscribeStreetViewClicks(
    listener: (coordinate: MapCoordinate) => void,
  ): () => void {
    this.#streetViewClickListeners.add(listener);
    return () => {
      this.#streetViewClickListeners.delete(listener);
    };
  }

  public emitStreetViewClick(coordinate: MapCoordinate): void {
    for (const listener of this.#streetViewClickListeners) listener(coordinate);
  }

  public subscribeTrackPointClicks(
    listener: (click: TrackPointClick) => void,
  ): () => void {
    this.#trackPointClickListeners.add(listener);
    return () => {
      this.#trackPointClickListeners.delete(listener);
    };
  }

  public emitTrackPointClick(click: TrackPointClick): void {
    for (const listener of this.#trackPointClickListeners) listener(click);
  }

  public subscribeBorderZoneEntryClicks(listener: () => void): () => void {
    this.#borderZoneEntryClickListeners.add(listener);
    return () => {
      this.#borderZoneEntryClickListeners.delete(listener);
    };
  }

  public emitBorderZoneEntryClick(): void {
    for (const listener of this.#borderZoneEntryClickListeners) listener();
  }

  public subscribeTrackPointHover(
    listener: (pointer: TrackPointPointer | null) => void,
  ): () => void {
    this.#trackPointHoverListeners.add(listener);
    return () => {
      this.#trackPointHoverListeners.delete(listener);
    };
  }

  public emitTrackPointHover(pointer: TrackPointPointer | null): void {
    for (const listener of this.#trackPointHoverListeners) listener(pointer);
  }

  public setTrackPointDragHandlers(handlers: TrackPointDragHandlers | null): void {
    this.trackPointDragHandlers = handlers;
  }

  public getCamera(): MapCamera {
    return this.snapshot.camera;
  }

  public getViewportSnapshot(): MapViewportSnapshot {
    return this.viewportSnapshot;
  }

  public getDiagnosticsSnapshot(): MapDiagnosticsSnapshot {
    return this.snapshot;
  }

  public getPointInspection(): MapPointInspection {
    return this.pointInspection;
  }

  public getPointInspectionContent(): HTMLElement {
    return this.pointInspectionContent;
  }

  public setPointInspectionPopupEnabled(enabled: boolean): void {
    this.pointInspectionPopupEnabled = enabled;
  }

  public revealPointInspection(bottomInsetPx: number, _sheetWidthPx: number): void {
    this.pointInspectionRevealInsets.push(bottomInsetPx);
  }

  public setCursorPreviewEnabled(enabled: boolean): void {
    this.cursorPreviewEnabled = enabled;
  }

  public getNearestPoi(_coordinate: MapCoordinate): NearbyPoi | null {
    return this.nearestPoi;
  }

  public openPointInspection(
    coordinate: MapCoordinate,
    options?: { readonly refreshNearbyPoiWhenSettled?: boolean },
  ): void {
    const inspectionCoordinate = { ...coordinate };
    this.pointInspectionRequests.push(inspectionCoordinate);
    this.pointInspectionOptions.push(options);
    this.pointInspection = {
      status: 'open',
      coordinate: inspectionCoordinate,
      elevation: { status: 'loading' },
      nearbyPoi: { status: 'loading' },
    };
    this.notify();
  }

  public closePointInspection(): void {
    this.pointInspection = { status: 'closed' };
    this.notify();
  }

  public setPointInspection(inspection: MapPointInspection): void {
    this.pointInspection = inspection;
    this.notify();
  }

  public navigateTo(
    target: {
      readonly longitude: number;
      readonly latitude: number;
      readonly zoom?: number;
      readonly exactZoom?: boolean;
    },
    visibleAreaPadding?: MapFitPadding,
  ): void {
    this.navigationRequests.push(target);
    this.navigationPaddingRequests.push(visibleAreaPadding);
  }

  public captureMapImage(): Promise<Blob> {
    return Promise.resolve(new Blob([], { type: 'image/png' }));
  }

  public recordTrackVideo(route: TrackVideoRoute): Promise<Uint8Array> {
    this.trackVideoRequests.push(route);
    return Promise.resolve(Uint8Array.of(0x6d, 0x70, 0x34));
  }

  public resetNorth(): void {
    this.northResets += 1;
  }

  public stepCamera(step: MapCameraStep): void {
    this.cameraSteps.push(step);
  }

  public fitBounds(
    bounds: MapViewportBounds,
    maxZoom: number,
    padding?: MapFitPadding,
    path?: MapTravelPath,
  ): void {
    this.fitBoundsRequests.push({ bounds, maxZoom, padding, path });
  }

  public setTerrainMode(mode: TerrainMode): Promise<TerrainTransitionResult> {
    this.terrainModeRequests.push(mode);
    if (this.terrainTransition !== null) {
      return this.terrainTransition(mode);
    }
    this.setSnapshot({ terrainMode: mode });
    return Promise.resolve({ status: 'success', mode });
  }

  public runRenderBenchmark(
    _onStep: (step: RenderBenchmarkStep) => void,
    _signal: AbortSignal,
  ): Promise<RenderBenchmarkReport> {
    return Promise.reject(new Error('The fake map cannot render a benchmark.'));
  }

  public setDebugOptions(options: MapDebugOptions): void {
    this.debugOptions = options;
  }

  public setInteractionMode(mode: MapInteractionMode): void {
    this.interactionModes.push(mode);
  }

  public setPlanningPreview(preview: PlanningPreview | null): void {
    this.planningPreviews.push(preview);
  }

  public destroy(): void {
    this.destroyed = true;
    this.#listeners.clear();
    this.#planningClickListeners.clear();
    this.#streetViewClickListeners.clear();
    this.#trackPointClickListeners.clear();
    this.#movementListeners.clear();
  }

  public setSnapshot(changed: Partial<MapDiagnosticsSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...changed };
    this.notify();
  }

  public emitViewportMoving(): void {
    for (const listener of this.#movementListeners) listener({ phase: 'moving' });
  }

  public emitViewportSettled(
    viewport: MapViewportSnapshot = this.viewportSnapshot,
  ): void {
    this.viewportSnapshot = viewport;
    for (const listener of this.#movementListeners) {
      listener({ phase: 'settled', viewport });
    }
  }

  private notify(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
