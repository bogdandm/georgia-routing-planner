import { msg } from '@lingui/core/macro';
import {
  MercatorCoordinate,
  type EaseToOptions,
  type ErrorEvent as MapLibreErrorEvent,
  type Map as MapLibreMap,
  type MapMouseEvent,
  type MapSourceDataEvent,
  type MapStyleDataEvent,
} from 'maplibre-gl';

import type { DiagnosticLogger } from '@/application/ports/DiagnosticLogger';
import { defaultTerrainOverlayPreferences } from '@/application/ports/MapLayerPreferencesRepository';
import type {
  ElevationCoordinate,
  ElevationProvider,
  LoadedTerrainSampler,
} from '@/application/ports/ElevationProvider';
import type { MapViewState } from '@/application/ports/MapCameraRepository';
import type { MapProviderConfiguration } from '@/bootstrap/configuration/MapProviderConfiguration';
import type { MapDiagnosticsSnapshotStore } from '@/diagnostics/snapshots/MapDiagnosticsSnapshotStore';
import { appI18n } from '@/presentation/localization/appI18n';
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
  borderZoneLayerIds,
  mapLayerIds,
  mapSourceIds,
  naprOrthophotoSourceIds,
  routePlanLayerIds,
  sovietTopographicSourceIds,
  sentinelMosaicIdPrefixes,
} from '@/presentation/map/mapIds';
import { mapVisualPalette } from '@/presentation/map/mapVisualPalette';
import type { TrackPathProjection } from '@/presentation/tracks/trackPathEditor';
import { createTerrainDemSource } from '@/presentation/map/terrainOverlayStyle';
import {
  runRenderBenchmark,
  type RenderBenchmarkOptions,
  type RenderBenchmarkReport,
  type RenderBenchmarkStep,
  type SunShadowBenchmarkHooks,
} from '@/presentation/map/renderBenchmark';
import { mapLayerStore } from '@/presentation/map/mapLayerStore';
import { captureMapPng } from '@/presentation/map/mapCapture';
import { directedCameraFit } from '@/presentation/map/directedCameraFit';
import {
  isTrackVideoCameraJump,
  planTrackVideo,
  trackVideoHasDarkness,
  type TrackVideoRoute,
} from '@/presentation/map/trackVideo';
import type {
  MapLibreLayerController,
  PlannedLineOverlay,
} from '@/presentation/map/MapLibreLayerController';
import { mapFailureDetails } from '@/presentation/map/mapFailureDetails';
import { MapPointerGestureControl } from '@/presentation/map/MapPointerGestureControl';
import {
  MapLibrePointInspector,
  type PointInspectorPopup,
} from '@/presentation/map/MapLibrePointInspector';
import {
  geodesicDistanceMeters,
  selectNearestPoi,
} from '@/presentation/map/selectNearestPoi';
import {
  defaultGeorgiaCamera,
  type MapCoordinate,
  type MapCamera,
  type MapCameraStep,
  type MapDebugOptions,
  type MapDiagnosticsSnapshot,
  type MapFailureCategory,
  type MapFitPadding,
  type MapPointInspection,
  type NearbyPoi,
  type MapSourceFailure,
  type MapTravelPath,
  type MapViewportBounds,
  type MapViewportSnapshot,
  type MapWebGlCapabilities,
  type TerrainMode,
  type TerrainTransitionResult,
} from '@/presentation/map/mapTypes';
import {
  formatDistanceWithMeters,
  formatElevationChange,
} from '@/presentation/tracks/trackFormatters';

/** Navigator-style camera pitch for fits that face a travel path in 3D. */
const directedFitPitchDegrees = 45;
/** Below this pitch a track video looks almost straight down, and no relief hides the hiker. */
const minimumOcclusionPitchDegrees = 15;
/** A track video loads the DEM around one route point per this many meters. */
const trackVideoTerrainSpacingMeters = 100;

/** Space kept between a revealed inspection point and the visible map edges. */
const pointRevealMarginPx = 24;
const pointSheetRevealEvent = { pointSheetReveal: true };

/**
 * MapLibre's keyboard steps. A pan moves the current center by the offset, so panning left
 * places it 100 px right of the screen center.
 */
const cameraSteps: Record<
  MapCameraStep,
  {
    readonly offset?: readonly [number, number];
    readonly zoom?: number;
    readonly bearing?: number;
    readonly pitch?: number;
  }
> = {
  'pan-left': { offset: [100, 0] },
  'pan-right': { offset: [-100, 0] },
  'pan-up': { offset: [0, 100] },
  'pan-down': { offset: [0, -100] },
  'zoom-in': { zoom: 1 },
  'zoom-out': { zoom: -1 },
  'rotate-left': { bearing: -15 },
  'rotate-right': { bearing: 15 },
  'pitch-up': { pitch: 10 },
  'pitch-down': { pitch: -10 },
};

/** Screen radius around a track-editing click that still hits a track point. */
const trackPointHitPixels = 12;
const trackPointDragThresholdPixels = 4;

const initialSnapshot: MapDiagnosticsSnapshot = {
  lifecycle: 'loading',
  camera: defaultGeorgiaCamera,
  terrainMode: 'flat',
  styleId: 'Georgia hiking basemap v1',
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

interface MapProviderOptions {
  readonly terrain: MapProviderConfiguration['terrain'];
  readonly sourceLayers?: Pick<
    MapProviderConfiguration['vector']['sourceLayers'],
    'peaks' | 'places' | 'pois' | 'waterNames'
  >;
  readonly requestTimeoutMs: number;
  readonly equivalentErrorWindowMs: number;
}

export function mapProviderOptions(
  configuration: MapProviderConfiguration,
): MapProviderOptions {
  const { peaks, places, pois, waterNames } = configuration.vector.sourceLayers;
  return {
    terrain: configuration.terrain,
    sourceLayers: { peaks, places, pois, waterNames },
    requestTimeoutMs: configuration.policy.requestTimeoutMs,
    equivalentErrorWindowMs: configuration.policy.equivalentErrorWindowMs,
  };
}

/**
 * Waits before each new attempt after a failed switch to 3D: one missed DEM tile fails
 * the switch, and most failures are brief network errors.
 */
export const terrainRetryDelaysMs: readonly number[] = [1_000, 3_000];

interface FailureBucket {
  readonly failure: MapSourceFailure;
  readonly lastLoggedAtMs: number;
}

type MapLayerControllerLifecycle = Pick<
  MapLibreLayerController,
  | 'attach'
  | 'clearPlannedLinePreview'
  | 'detach'
  | 'handleRasterSourceData'
  | 'handleRasterSourceFailure'
  | 'handleRasterSourceRecovered'
  | 'isRasterSourceRecoveryComplete'
  | 'setPlannedLinePreview'
  | 'setTerrainInteractionActive'
> &
  Partial<
    Pick<
      MapLibreLayerController,
      | 'getRasterSourceId'
      | 'getSunShadowMetrics'
      | 'getTerrainOverlayPreferences'
      | 'isExpectedRasterCancellation'
      | 'recordTrackVideo'
      | 'resetSunShadowMetrics'
      | 'setLayerVisibility'
      | 'setSunShadow'
    >
  >;

type SunShadowController = Pick<
  MapLibreLayerController,
  'getSunShadowMetrics' | 'resetSunShadowMetrics' | 'setSunShadow'
>;

function hasSunShadowControl(
  controller: MapLayerControllerLifecycle | undefined,
): controller is MapLayerControllerLifecycle & SunShadowController {
  return (
    controller?.setSunShadow !== undefined &&
    controller.getSunShadowMetrics !== undefined &&
    controller.resetSunShadowMetrics !== undefined
  );
}

const sourceRecoveryStabilityMs = 2_000;

function getErrorSourceId(event: MapLibreErrorEvent): string | null {
  const sourceId = (event as unknown as { readonly sourceId?: unknown }).sourceId;
  return typeof sourceId === 'string' ? sourceId : null;
}

function isSatelliteSourceId(sourceId: string): boolean {
  return (
    sourceId === mapSourceIds.sentinelRasterA ||
    sourceId === mapSourceIds.sentinelRasterB ||
    sourceId.startsWith(sentinelMosaicIdPrefixes.source)
  );
}

/** Layer types MapLibre draws over 3D terrain directly, never into its drape textures. */
const undrapedLayerTypes: Readonly<Record<string, true>> = {
  circle: true,
  symbol: true,
  'fill-extrusion': true,
  heatmap: true,
};

/** The private MapLibre handler that discards cached drapes when tile data changes. */
interface TerrainDrapeDataHandler {
  _handleTerrainDataEvent?: (
    event: MapSourceDataEvent | MapStyleDataEvent,
    terrainSourceId: string,
  ) => void;
}

/**
 * In 3D, MapLibre renders fills, lines, and rasters into cached textures draped over each
 * terrain tile, and discards every drape under a tile whenever any source reloads that
 * tile, even a source drawn only as circles or symbols outside the drapes. Moving the
 * chart hover point updates such a source on every pointer move, so each move re-rendered
 * every visible drape with all its imagery. Tile updates from sources without a draped
 * layer keep the cached drapes; every other event still reaches MapLibre's handler.
 * Returns the cleanup that restores MapLibre's own handler.
 */
function keepDrapesOnUndrapedSourceData(map: MapLibreMap): () => void {
  // The handler is private in MapLibre's types; it is an ordinary prototype method.
  const native = map as unknown as TerrainDrapeDataHandler;
  const handleTerrainData = native._handleTerrainDataEvent;
  // Test fakes have no MapLibre internals to wrap.
  if (handleTerrainData === undefined) return () => undefined;
  native._handleTerrainDataEvent = (event, terrainSourceId) => {
    if (
      event.dataType === 'source' &&
      event.tile !== undefined &&
      event.sourceId !== terrainSourceId &&
      !map.getLayersOrder().some((layerId) => {
        const layer = map.getLayer(layerId);
        return (
          layer?.source === event.sourceId && undrapedLayerTypes[layer.type] !== true
        );
      })
    ) {
      return;
    }
    handleTerrainData.call(map, event, terrainSourceId);
  };
  return () => {
    delete native._handleTerrainDataEvent;
  };
}

function idsEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function isCanceledMapRequest(event: MapLibreErrorEvent): boolean {
  const error = event.error;
  const errorName =
    typeof (error as unknown as { readonly name?: unknown }).name === 'string'
      ? (error as unknown as { readonly name: string }).name
      : null;
  return (
    errorName === 'AbortError' ||
    /\b(?:abort(?:ed)?|cancel(?:ed|led)|superseded)\b/iu.test(error.message)
  );
}

function categorizeMapError(
  event: MapLibreErrorEvent,
  lifecycle: MapDiagnosticsSnapshot['lifecycle'],
  resolvedSourceId: string | null = getErrorSourceId(event),
): MapFailureCategory {
  const sourceId = resolvedSourceId;
  if (sourceId === mapSourceIds.terrainDem) return 'terrain';
  if (
    sourceId === mapSourceIds.basemapVector ||
    sourceId === mapSourceIds.basemapDetailVector ||
    sourceId === mapSourceIds.pointFeatures ||
    sourceId === mapSourceIds.skiRuns
  ) {
    return 'base-vector';
  }
  if (
    (sourceId !== null && isSatelliteSourceId(sourceId)) ||
    sourceId === mapSourceIds.satelliteBasemap ||
    sourceId === mapSourceIds.bingSatelliteBasemap ||
    sourceId === mapSourceIds.esriSatelliteBasemap ||
    Object.values(naprOrthophotoSourceIds).includes(
      sourceId as (typeof naprOrthophotoSourceIds)[keyof typeof naprOrthophotoSourceIds],
    ) ||
    Object.values(sovietTopographicSourceIds).includes(
      sourceId as (typeof sovietTopographicSourceIds)[keyof typeof sovietTopographicSourceIds],
    )
  ) {
    return 'satellite-raster';
  }

  const message = event.error.message.toLowerCase();
  if (message.includes('glyph') || message.includes('sprite')) return 'glyph-sprite';
  if (message.includes('style') || lifecycle === 'loading') return 'style';
  return 'unknown';
}

function recoverableMessage(
  category: MapFailureCategory,
  details: ReturnType<typeof mapFailureDetails>,
  recoveryState: MapSourceFailure['recoveryState'],
): string {
  switch (category) {
    case 'base-vector':
      return 'Some basemap tiles could not load. You can keep using areas that are already visible.';
    case 'glyph-sprite':
      return 'Some map labels or icons could not load. Roads and terrain remain available.';
    case 'terrain':
      return '3D terrain is unavailable. The 2D basemap remains usable.';
    case 'satellite-raster': {
      const status =
        details.httpStatus === null ? '' : ` (HTTP ${String(details.httpStatus)})`;
      const recovery =
        recoveryState === 'scheduled'
          ? ' Retrying automatically.'
          : recoveryState === 'alternative-provider'
            ? ' TiTiler is unavailable; switching to direct pre-rendered Sentinel imagery.'
            : recoveryState === 'exhausted'
              ? ' Automatic retries were exhausted; reapply the scene to try again.'
              : recoveryState === 'not-retryable'
                ? ' Reapply the scene after correcting the request or provider issue.'
                : '';
      switch (details.reason) {
        case 'rate-limit':
          return `The satellite imagery renderer is rate-limiting requests${status}.${recovery}`;
        case 'http-server':
          return `The satellite imagery renderer returned a server error${status}.${recovery}`;
        case 'timeout':
          return `The satellite imagery request timed out${status}.${recovery}`;
        case 'network':
          return `The satellite imagery request failed because of a network connection error.${recovery}`;
        case 'no-response':
          return `The satellite imagery tile received no HTTP response (network, CORS, or provider connection failure).${recovery}`;
        case 'http-client':
          return `The satellite imagery renderer rejected the tile request${status}.${recovery}`;
        default:
          return `Some satellite imagery tiles could not load${status}. Open developer diagnostics for details.${recovery}`;
      }
    }
    default:
      return 'Part of the map could not load. The available basemap remains usable.';
  }
}

/**
 * Owns the single native MapLibre instance, its listeners, terrain transitions, and
 * bounded diagnostic snapshot. React interacts only through the `MapFacade` contract.
 */
export class MapLibreFacade implements MapFacade {
  readonly #listeners = new Set<() => void>();
  readonly #planningClickListeners = new Set<(coordinate: MapCoordinate) => void>();
  readonly #streetViewClickListeners = new Set<(coordinate: MapCoordinate) => void>();
  readonly #trackPointClickListeners = new Set<(click: TrackPointClick) => void>();
  readonly #borderZoneEntryClickListeners = new Set<() => void>();
  readonly #trackPointHoverListeners = new Set<
    (pointer: TrackPointPointer | null) => void
  >();
  readonly #viewportMovementListeners = new Set<(event: MapViewportMovement) => void>();
  #map: MapLibreMap | null = null;
  #snapshot: MapDiagnosticsSnapshot = initialSnapshot;
  #firstIdleRecorded = false;
  #lastTerrainPitch = 45;
  #terrainTransition: {
    readonly mode: TerrainMode;
    readonly promise: Promise<TerrainTransitionResult>;
  } | null = null;
  #terrainCameraAdjustmentActive = false;
  /**
   * Set while the render benchmark or a track video scripts the camera, whose views are
   * never the user's; detaching the map aborts it.
   */
  #scriptedCamera: AbortController | null = null;
  #terrainSourceRefreshRequired = false;
  #terrainRetryRevision = 0;
  #cancelTerrainWait: (() => void) | null = null;
  readonly #failureBuckets = new Map<string, FailureBucket>();
  readonly #sourceRecoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  #mountedAt = 0;
  #lastCameraDiagnosticAt = 0;
  #styleSnapshotQueued = false;
  #initialViewportSettled = false;
  #pointInspection: MapPointInspection = { status: 'closed' };
  #pointInspectionSequence = 0;
  #pointInspectionAbort: AbortController | null = null;
  #pendingNearbyPoiRefresh: {
    readonly sequence: number;
    readonly startedAt: number;
    /** Frames before the search's own navigation still show the previous view. */
    readonly cameraCommandIssued: boolean;
  } | null = null;
  #completedPointInspectionSequence = 0;
  /** Touch sheet height currently applied as bottom camera padding. */
  #bottomOverlayInsetPx = 0;
  #pendingPointRevealWidth: number | null = null;
  #pointReveal: { readonly before: MapCamera; settled: MapCamera | null } | null = null;
  readonly #pointInspector: PointInspectorPopup;
  readonly #pointerGestures = new MapPointerGestureControl({
    onCameraGestureEnd: () => {
      this.handleMoveEnd();
    },
    onShiftClick: (event) => {
      this.handleShiftClick(event);
    },
  });
  #interactionMode: MapInteractionMode = 'default';
  #planningPreview: PlanningPreview | null = null;
  /** Overlay holding the drawn cursor preview, so a mode change clears the right one. */
  #planningPreviewOverlay: PlannedLineOverlay | null = null;
  #planningPreviewCursor: MapCoordinate | null = null;
  /** Ruler only: terrain change from the first point to the cursor, when sampled. */
  #cursorElevationChangeMeters: number | null = null;
  #cursorElevationAbort: AbortController | null = null;
  /**
   * Without a hovering pointer there is no cursor to follow: touch taps also emit
   * compatibility mouse events, so the ruler readout stays on the last point instead.
   */
  #cursorPreviewEnabled = true;
  #trackPointDragHandlers: TrackPointDragHandlers | null = null;
  #trackPointDrag: {
    readonly handlers: TrackPointDragHandlers;
    readonly x: number;
    readonly y: number;
    readonly cursor: string;
    dragging: boolean;
  } | null = null;
  #trackPointDragFrame: number | null = null;
  #pendingTrackPointDragCoordinate: MapCoordinate | null = null;
  #trackBendHoverFrame: number | null = null;
  #pendingTrackBendHoverPoint: TrackPathProjection['pointer'] | null = null;
  #trackBendHoverElement: HTMLDivElement | null = null;
  /** A captured press publishes its stationary click itself, never through MapLibre. */
  #suppressTrackPointClick = false;
  #restoreTerrainDataHandler: () => void = () => undefined;

  public constructor(
    private readonly logger: DiagnosticLogger,
    private readonly onViewSettled: (view: MapViewState) => void = () => undefined,
    private readonly provider?: MapProviderOptions,
    private readonly snapshotStore?: MapDiagnosticsSnapshotStore,
    private readonly layerController?: MapLayerControllerLifecycle,
    private readonly elevationProvider?: ElevationProvider,
    pointInspector: PointInspectorPopup = new MapLibrePointInspector(),
  ) {
    this.#pointInspector = pointInspector;
    this.snapshotStore?.update(this.#snapshot);
  }

  /** Attaches exactly one native map and transfers listener ownership from any prior map. */
  public attach(map: MapLibreMap): void {
    if (this.#map === map) {
      return;
    }
    this.detach();
    this.#map = map;
    this.#restoreTerrainDataHandler = keepDrapesOnUndrapedSourceData(map);
    this.applyInteractionCursor();
    this.#pointerGestures.attach(map.getCanvasContainer(), map);
    this.#pointerGestures.setTerrainOrbitEnabled(
      this.#snapshot.terrainMode === 'terrain',
    );
    // Camera capture runs first; plain left presses then get a chance before native pan.
    map
      .getCanvasContainer()
      .addEventListener('mousedown', this.handleTrackPointMouseDown, true);
    map
      .getCanvasContainer()
      .addEventListener('click', this.handleTrackPointNativeClick, true);
    this.#pointInspector.attach(map);
    map.on('style.load', this.handleStyleLoad);
    map.on('load', this.handleLoad);
    map.on('styledata', this.handleStyleData);
    map.on('idle', this.handleIdle);
    map.on('render', this.handleRender);
    map.on('movestart', this.handleMoveStart);
    map.on('moveend', this.handleMoveEnd);
    map.on('mousemove', this.handleMapMouseMove);
    map.on('click', this.handleMapClick);
    map.on('sourcedata', this.handleSourceData);
    map.on('error', this.handleError);
    map.on('terrain', this.handleTerrainChange);
    this.handleTerrainChange();
    map.getCanvas().addEventListener('webglcontextlost', this.handleContextLost);
    map
      .getCanvas()
      .addEventListener('webglcontextrestored', this.handleContextRestored);
    map
      .getCanvasContainer()
      .addEventListener('mouseleave', this.handleCanvasMouseLeave);
    this.layerController?.attach(map);
    this.#mountedAt = performance.now();
    this.logger.log({ level: 'info', name: 'map.lifecycle.mounted' });

    if (map.loaded()) {
      this.handleStyleLoad();
      this.handleLoad();
    } else if (map.getLayer(mapLayerIds.background) !== undefined) {
      // react-map-gl can expose its ref just after style.load fired. The canonical
      // background layer proves the parsed application style is already mutable even
      // while its tile-backed sources are still loading.
      this.handleStyleLoad();
    }
  }

  public subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  public subscribeViewportMovement(
    listener: (event: MapViewportMovement) => void,
  ): () => void {
    this.#viewportMovementListeners.add(listener);
    // A subscriber that arrives after the initial settle (for example a remounted
    // workspace attached to a ready map) receives the current settled view.
    const map = this.#map;
    if (this.#initialViewportSettled && map !== null && !map.isMoving()) {
      const viewport = this.getViewportSnapshot();
      if (viewport !== null) listener({ phase: 'settled', viewport });
    }
    return () => {
      this.#viewportMovementListeners.delete(listener);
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

  public subscribeStreetViewClicks(
    listener: (coordinate: MapCoordinate) => void,
  ): () => void {
    this.#streetViewClickListeners.add(listener);
    return () => {
      this.#streetViewClickListeners.delete(listener);
    };
  }

  public subscribeTrackPointClicks(
    listener: (click: TrackPointClick) => void,
  ): () => void {
    this.#trackPointClickListeners.add(listener);
    return () => {
      this.#trackPointClickListeners.delete(listener);
    };
  }

  public subscribeBorderZoneEntryClicks(listener: () => void): () => void {
    this.#borderZoneEntryClickListeners.add(listener);
    return () => {
      this.#borderZoneEntryClickListeners.delete(listener);
    };
  }

  public subscribeTrackPointHover(
    listener: (pointer: TrackPointPointer | null) => void,
  ): () => void {
    this.#trackPointHoverListeners.add(listener);
    return () => {
      this.#trackPointHoverListeners.delete(listener);
    };
  }

  public setTrackPointDragHandlers(handlers: TrackPointDragHandlers | null): void {
    if (this.#trackPointDragHandlers === handlers) return;
    this.clearTrackBendHover();
    this.finishTrackPointDrag(null);
    this.#trackPointDragHandlers = handlers;
  }

  public getCamera(): MapCamera {
    return this.#map === null ? this.#snapshot.camera : this.readCamera(this.#map);
  }

  public getViewportSnapshot(): MapViewportSnapshot | null {
    const map = this.#map;
    if (map === null) return null;

    const bounds = map.getBounds();
    const center = map.getCenter();
    return {
      bounds: {
        west: bounds.getWest(),
        south: bounds.getSouth(),
        east: bounds.getEast(),
        north: bounds.getNorth(),
      },
      center: { longitude: center.lng, latitude: center.lat },
      zoom: map.getZoom(),
    };
  }

  public getDiagnosticsSnapshot(): MapDiagnosticsSnapshot {
    return this.#snapshot;
  }

  public getPointInspection(): MapPointInspection {
    return this.#pointInspection;
  }

  public getPointInspectionContent(): HTMLElement {
    return this.#pointInspector.content;
  }

  public setPointInspectionPopupEnabled(enabled: boolean): void {
    this.#pointInspector.setPopupEnabled(enabled);
    // The popup replaces the touch sheet, so the sheet's padding no longer applies.
    if (enabled) {
      this.#bottomOverlayInsetPx = 0;
      this.#pendingPointRevealWidth = null;
      this.resetOverlayPadding();
    }
  }

  public revealPointInspection(bottomInsetPx: number, sheetWidthPx: number): void {
    const map = this.#map;
    const inspection = this.#pointInspection;
    if (map === null || inspection.status === 'closed') return;
    // navigateTo and fitBounds pad by it until the inspection closes, so a search move
    // started after this call lands above the sheet.
    this.#bottomOverlayInsetPx = bottomInsetPx;
    this.#pendingPointRevealWidth = map.isMoving() ? sheetWidthPx : null;
    if (this.#pendingPointRevealWidth !== null) return;
    const canvas = map.getCanvas();
    const canvasHeight = canvas.clientHeight;
    if (canvasHeight - bottomInsetPx < 2 * pointRevealMarginPx) return;
    const center: [number, number] = [
      inspection.coordinate.longitude,
      inspection.coordinate.latitude,
    ];
    const { x, y } = map.project(center);
    const sheetLeft = (canvas.clientWidth - sheetWidthPx) / 2;
    // Search moves still use bottom padding, but an uncovered tap stays put.
    if (
      x < sheetLeft ||
      x > sheetLeft + sheetWidthPx ||
      y <= canvasHeight - bottomInsetPx - pointRevealMarginPx ||
      y > canvasHeight
    ) {
      return;
    }
    this.#pointReveal ??= { before: this.readCamera(map), settled: null };
    map.easeTo(
      { center, padding: this.overlayPadding(), duration: 300 },
      pointSheetRevealEvent,
    );
  }

  /**
   * Camera padding that keeps the touch sheet out of the visible area. Unlike a screen
   * offset or a pan, MapLibre padding moves the vanishing point, so it stays exact over
   * pitched 3D terrain.
   */
  private overlayPadding() {
    return { top: 0, right: 0, bottom: this.#bottomOverlayInsetPx, left: 0 };
  }

  /**
   * Removes the sheet padding and restores the camera if the sheet alone moved it.
   * A move still in flight finishes first so closing does not cut it short.
   */
  private resetOverlayPadding(): void {
    const map = this.#map;
    if (map === null) return;
    map.off('moveend', this.handleOverlayResetMoveEnd);
    if (this.#bottomOverlayInsetPx !== 0) return;
    if (map.isMoving()) {
      map.on('moveend', this.handleOverlayResetMoveEnd);
      return;
    }
    const camera = this.#pointReveal?.before ?? null;
    this.#pointReveal = null;
    if (camera === null && (map.getPadding().bottom ?? 0) === 0) return;
    const options: EaseToOptions = { padding: this.overlayPadding(), duration: 300 };
    if (camera !== null) {
      options.center = [camera.longitude, camera.latitude];
      options.zoom = camera.zoom;
      options.bearing = camera.bearing;
      options.pitch = camera.pitch;
    }
    map.easeTo(options);
  }

  private readonly handleOverlayResetMoveEnd = (): void => {
    this.resetOverlayPadding();
  };

  public setCursorPreviewEnabled(enabled: boolean): void {
    if (this.#cursorPreviewEnabled === enabled) return;
    this.#cursorPreviewEnabled = enabled;
    this.clearPlanningPreview();
    this.showAnchoredMeasurement();
  }

  public getNearestPoi(coordinate: MapCoordinate): NearbyPoi | null {
    const map = this.#map;
    if (map === null) return null;
    try {
      return this.queryNearestPoi(map, coordinate);
    } catch {
      return null;
    }
  }

  public openPointInspection(
    coordinate: MapCoordinate,
    options?: { readonly refreshNearbyPoiWhenSettled?: boolean },
  ): void {
    const map = this.#map;
    if (
      map === null ||
      this.#interactionMode !== 'default' ||
      !Number.isFinite(coordinate.longitude) ||
      !Number.isFinite(coordinate.latitude) ||
      coordinate.longitude < -180 ||
      coordinate.longitude > 180 ||
      coordinate.latitude < -90 ||
      coordinate.latitude > 90
    ) {
      return;
    }
    this.#pointInspectionSequence += 1;
    const sequence = this.#pointInspectionSequence;
    const startedAt = performance.now();
    const refreshNearbyPoiWhenSettled = options?.refreshNearbyPoiWhenSettled === true;
    this.#pendingNearbyPoiRefresh = refreshNearbyPoiWhenSettled
      ? { sequence, startedAt, cameraCommandIssued: false }
      : null;
    this.#pointInspectionAbort?.abort();
    const abortController = new AbortController();
    this.#pointInspectionAbort = abortController;
    this.updatePointInspection({
      status: 'open',
      coordinate,
      elevation: { status: 'loading' },
      nearbyPoi: { status: 'loading' },
    });
    this.logger.log({ level: 'info', name: 'map.point-inspection.started' });
    void this.inspectPoint(
      map,
      coordinate,
      sequence,
      abortController.signal,
      startedAt,
      !refreshNearbyPoiWhenSettled,
    );
  }

  public closePointInspection(): void {
    this.#pointInspectionSequence += 1;
    this.#pointInspectionAbort?.abort();
    this.#pointInspectionAbort = null;
    this.#pendingNearbyPoiRefresh = null;
    this.#bottomOverlayInsetPx = 0;
    this.#pendingPointRevealWidth = null;
    this.resetOverlayPadding();
    if (this.#pointInspection.status !== 'closed') {
      this.#pointInspector.close();
      this.updatePointInspection({ status: 'closed' });
      this.logger.log({ level: 'debug', name: 'map.point-inspection.closed' });
    }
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
    const map = this.#map;
    if (map === null) return;
    this.#pointReveal = null;
    const center: [number, number] = [target.longitude, target.latitude];
    const padding = this.overlayPadding();
    const options = {
      center,
      zoom:
        target.exactZoom === true && target.zoom !== undefined
          ? target.zoom
          : this.#snapshot.terrainMode === 'terrain'
            ? 15
            : (target.zoom ?? Math.max(map.getZoom(), 13)),
      duration: 650,
      essential: true,
      padding,
    };
    if (visibleAreaPadding === undefined) {
      map.easeTo(options);
    } else {
      map.easeTo({
        ...options,
        offset: [
          (visibleAreaPadding.left - visibleAreaPadding.right) / 2,
          (visibleAreaPadding.top - visibleAreaPadding.bottom) / 2,
        ],
      });
    }
    this.markNearbyPoiCameraCommandIssued();
    this.logger.log({
      level: 'info',
      name: 'map.navigation.requested',
      data: { status: 'accepted' },
    });
  }

  /** PNG of the map as drawn in the next frame, without controls; see `captureMapPng`. */
  public captureMapImage(): Promise<Blob> {
    const map = this.#map;
    if (map === null) return Promise.reject(new Error('The map is not ready.'));
    return captureMapPng(map);
  }

  public resetNorth(): void {
    const map = this.#map;
    if (map === null) return;
    map.easeTo({
      bearing: 0,
      pitch: this.#snapshot.terrainMode === 'terrain' ? directedFitPitchDegrees : 0,
      duration: 650,
      essential: true,
    });
    this.logger.log({
      level: 'info',
      name: 'map.navigation.north-reset',
      data: { status: 'accepted' },
    });
  }

  public stepCamera(step: MapCameraStep): void {
    const map = this.#map;
    if (map === null) return;
    const { offset = [0, 0], zoom = 0, bearing = 0, pitch = 0 } = cameraSteps[step];
    map.easeTo({
      center: map.getCenter(),
      offset: [...offset],
      zoom: map.getZoom() + zoom,
      bearing: map.getBearing() + bearing,
      pitch: map.getPitch() + pitch,
      duration: 300,
      easing: (t) => t * (2 - t),
      // A held key repeats before the previous ease ends; one id lets the eases chain.
      easeId: 'keyboard-camera-step',
    });
  }

  public fitBounds(
    bounds: MapViewportBounds,
    maxZoom: number,
    padding?: MapFitPadding,
    path?: MapTravelPath,
  ): void {
    const map = this.#map;
    if (map === null) return;
    this.#pointReveal = null;
    const canvas = map.getCanvas();
    // Terrain is sampled only inside the current view: elsewhere no DEM tile is rendered
    // and MapLibre would report sea level.
    const visibleBounds = map.getBounds();
    const directedFit =
      path === undefined || this.#snapshot.terrainMode !== 'terrain'
        ? null
        : directedCameraFit({
            path,
            viewport: { width: canvas.clientWidth, height: canvas.clientHeight },
            padding: padding ?? { top: 56, right: 56, bottom: 56, left: 56 },
            pitchDegrees: directedFitPitchDegrees,
            fieldOfViewDegrees: map.getVerticalFieldOfView(),
            terrainExaggeration: this.provider?.terrain.exaggeration ?? 1,
            maxZoom,
            renderedElevationAt: ({ longitude, latitude }) =>
              visibleBounds.contains([longitude, latitude])
                ? map.queryTerrainElevation([longitude, latitude])
                : null,
          });
    const lngLatBounds: [[number, number], [number, number]] = [
      [bounds.west, bounds.south],
      [bounds.east, bounds.north],
    ];
    if (directedFit === null && this.#bottomOverlayInsetPx > 0) {
      // Fit inside the area above the touch sheet: size the zoom for that area and let
      // camera padding center the bounds in it, which a fit offset cannot do in 3D.
      const fitPadding = padding ?? { top: 56, right: 56, bottom: 56, left: 56 };
      const camera = map.cameraForBounds(lngLatBounds, {
        // cameraForBounds also subtracts the padding already on the map.
        padding: {
          ...fitPadding,
          bottom:
            fitPadding.bottom +
            this.#bottomOverlayInsetPx -
            (map.getPadding().bottom ?? 0),
        },
        maxZoom,
        bearing: map.getBearing(),
      });
      map.easeTo({
        // The Web Mercator midpoint, which the zoom above was sized around.
        center: [
          (bounds.west + bounds.east) / 2,
          new MercatorCoordinate(
            0,
            (MercatorCoordinate.fromLngLat([0, bounds.north]).y +
              MercatorCoordinate.fromLngLat([0, bounds.south]).y) /
              2,
          ).toLngLat().lat,
        ],
        zoom: camera?.zoom ?? map.getZoom(),
        padding: this.overlayPadding(),
        duration: 650,
        essential: true,
      });
    } else if (directedFit === null) {
      map.fitBounds(lngLatBounds, {
        padding: padding ?? 56,
        maxZoom,
        duration: 650,
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      });
    } else {
      // The solver assumes the vanishing point at the canvas center, so clear padding.
      map.flyTo({
        center: [directedFit.center.longitude, directedFit.center.latitude],
        zoom: directedFit.zoom,
        bearing: directedFit.bearing,
        pitch: directedFitPitchDegrees,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        duration: 650,
        essential: true,
      });
    }
    this.markNearbyPoiCameraCommandIssued();
    this.logger.log({
      level: 'info',
      name: 'map.navigation.bounds-requested',
      data: { status: 'accepted' },
    });
  }

  /** Serializes terrain transitions so sources, listeners, and camera changes cannot race. */
  public setTerrainMode(mode: TerrainMode): Promise<TerrainTransitionResult> {
    const transition = this.#terrainTransition;
    if (transition !== null) {
      if (transition.mode === mode) {
        return transition.promise;
      }
      return Promise.resolve({
        status: 'failed',
        reason: 'Another terrain transition is already in progress.',
      });
    }

    const currentMode =
      this.#map === null
        ? this.#snapshot.terrainMode
        : this.#map.getTerrain() === null
          ? 'flat'
          : 'terrain';
    if (currentMode === mode) {
      if (this.#snapshot.terrainMode !== mode) {
        this.updateSnapshot({ terrainMode: mode });
      }
      // A restored or shared 3D view mounts as a pitched flat map until terrain starts.
      // Choosing 2D must level that camera and persist the flat mode. Jump only when
      // leveling is needed so a redundant request cannot interrupt navigation; jumpTo
      // emits `moveend`, whose handler persists the leveled view.
      if (mode === 'flat' && this.#map !== null) {
        const camera = this.readCamera(this.#map);
        if (camera.bearing !== 0 || camera.pitch !== 0) {
          this.#map.jumpTo({ bearing: 0, pitch: 0 });
        } else {
          this.persistSettledView({ camera, terrainMode: 'flat' });
        }
      }
      return Promise.resolve({ status: 'success', mode });
    }

    this.#terrainCameraAdjustmentActive = true;
    const promise = this.transitionTerrain(mode).finally(() => {
      this.#terrainCameraAdjustmentActive = false;
      this.#terrainTransition = null;
      // Intermediate terrain moveends are suppressed, so publish the final view once.
      if (this.#map !== null) this.emitSettledViewport(this.#map);
    });
    this.#terrainTransition = { mode, promise };
    return promise;
  }

  /**
   * Runs the developer render benchmark in 3D at its fixed scene, then restores the
   * user's terrain mode, camera, and, after a sun-shadow run, sun-shadow settings.
   * Neither the temporary 3D mode nor benchmark camera moves are persisted; `signal`
   * and detaching the map stop the run.
   */
  public async runRenderBenchmark(
    onStep: (step: RenderBenchmarkStep) => void,
    signal: AbortSignal,
    options: RenderBenchmarkOptions,
  ): Promise<RenderBenchmarkReport> {
    const map = this.#map;
    if (map === null || this.#scriptedCamera !== null) {
      throw new Error('The map is not ready for a render benchmark.');
    }
    const layers = this.layerController;
    const sunShadowControl = hasSunShadowControl(layers) ? layers : null;
    if (
      options.sunShadows &&
      (sunShadowControl === null ||
        mapLayerStore.getState().sunShadow.availability === 'unavailable')
    ) {
      throw new Error(
        'This browser cannot render sun shadows, so the sun-shadow benchmark cannot run.',
      );
    }
    const previousSunShadow = mapLayerStore.getState().sunShadow;
    // Choosing sun shadows also shows hidden relief shading, which the run then hides again.
    const previousReliefVisible = mapLayerStore.getState().visibility['terrain-relief'];
    const sunShadowHooks: SunShadowBenchmarkHooks | null =
      sunShadowControl === null || !options.sunShadows
        ? null
        : {
            setInstant: (instantMs) => {
              sunShadowControl.setSunShadow({
                enabled: true,
                instantMs,
                keepNotice: true,
              });
            },
            metrics: () => sunShadowControl.getSunShadowMetrics(),
            resetMetrics: () => {
              sunShadowControl.resetSunShadowMetrics();
            },
          };
    const camera = this.readCamera(map);
    const previousMode = this.#snapshot.terrainMode;
    const controller = new AbortController();
    this.#scriptedCamera = controller;
    try {
      // Sun shadows are the default relief shading; the plain run measures the map without.
      if (!options.sunShadows) {
        sunShadowControl?.setSunShadow({
          enabled: false,
          instantMs: previousSunShadow.instantMs,
          keepNotice: true,
        });
      }
      if (previousMode !== 'terrain') {
        const result = await this.setTerrainMode('terrain');
        if (result.status === 'failed') throw new Error(result.reason);
      }
      return await runRenderBenchmark(
        map,
        onStep,
        AbortSignal.any([signal, controller.signal]),
        sunShadowHooks,
      );
    } finally {
      sunShadowControl?.setSunShadow({
        enabled: previousSunShadow.enabled,
        instantMs: previousSunShadow.instantMs,
        keepNotice: true,
      });
      if (
        !previousReliefVisible &&
        mapLayerStore.getState().visibility['terrain-relief']
      ) {
        layers?.setLayerVisibility?.('terrain-relief', false);
      }
      const attached = this.#map === map;
      if (attached && previousMode !== 'terrain')
        await this.setTerrainMode(previousMode);
      this.#scriptedCamera = null;
      // Not a benchmark move: `moveend` persists the restored view and snapshot camera.
      if (attached) {
        map.jumpTo({
          center: [camera.longitude, camera.latitude],
          zoom: camera.zoom,
          bearing: camera.bearing,
          pitch: camera.pitch,
        });
      }
    }
  }

  public async recordTrackVideo(
    route: TrackVideoRoute,
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
  ): Promise<Uint8Array> {
    const map = this.#map;
    // A move already under way is the user's: restoring over it would undo it. Not
    // starting is a stop, like the user moving the map during the recording.
    if (map === null || map.isMoving() || this.#scriptedCamera !== null) {
      throw new DOMException('The map is not ready for a track video.', 'AbortError');
    }
    const layers = this.layerController;
    if (layers?.recordTrackVideo === undefined) {
      throw new Error('The map is not ready for a track video.');
    }
    // The view to return to; the video keeps its zoom and pitch, within bounds.
    const camera = this.readCamera(map);
    // The gate is held from the start, through DEM preparation, so no other scripted
    // camera starts meanwhile and detaching the map aborts the preparation too.
    const controller = new AbortController();
    this.#scriptedCamera = controller;
    // A user's move stops the video, prepared or recording; the layer controller sees
    // the same move. It is the user's view from then on: its `moveend` persists, and
    // the camera is not restored over it.
    const stop = { byUserMove: false };
    const noteUserMove = (event: object) => {
      if (isTrackVideoCameraJump(event)) return;
      stop.byUserMove = true;
      if (this.#scriptedCamera === controller) this.#scriptedCamera = null;
      controller.abort();
    };
    map.on('movestart', noteUserMove);
    const videoSignal = AbortSignal.any([signal, controller.signal]);
    try {
      const ground = await this.trackVideoGround(route, camera.pitch, videoSignal);
      videoSignal.throwIfAborted();
      // Sight lines from the camera need a tilted 3D view; the flashlight any view.
      const terrain =
        ground !== null &&
        this.#snapshot.terrainMode === 'terrain' &&
        camera.pitch >= minimumOcclusionPitchDegrees
          ? {
              sampler: ground,
              heightPixels: map.getCanvas().clientHeight,
              fieldOfViewDegrees: map.getVerticalFieldOfView(),
              exaggeration: this.provider?.terrain.exaggeration ?? 1,
            }
          : null;
      const plan = planTrackVideo(route, camera, terrain, ground);
      videoSignal.throwIfAborted();
      return await layers.recordTrackVideo(
        plan,
        videoSignal,
        onProgress,
        route.overlayBottomShare,
      );
    } catch (error) {
      // Detaching the map aborts with a plain error; every stop is an `AbortError`.
      if (videoSignal.aborted && !(error instanceof DOMException)) {
        throw new DOMException('The track video was stopped.', 'AbortError');
      }
      throw error;
    } finally {
      map.off('movestart', noteUserMove);
      if (this.#scriptedCamera === controller) this.#scriptedCamera = null;
      // Not a scripted move: `moveend` persists the restored view and snapshot camera.
      if (this.#map === map && !stop.byUserMove) {
        map.jumpTo({
          center: [camera.longitude, camera.latitude],
          zoom: camera.zoom,
          bearing: camera.bearing,
          pitch: camera.pitch,
        });
      }
    }
  }

  /**
   * The bare-earth DEM around the route, loaded like the route lighting's, since the map
   * holds terrain tiles only around the current view: in 3D at
   * `minimumOcclusionPitchDegrees` or more for the camera's sight lines, and after dark
   * for the flashlight's light on the relief. Null when neither needs it, without a DEM
   * source, and, logged, when loading fails.
   */
  private async trackVideoGround(
    route: TrackVideoRoute,
    pitch: number,
    signal: AbortSignal,
  ): Promise<LoadedTerrainSampler | null> {
    const sightLines =
      this.#snapshot.terrainMode === 'terrain' && pitch >= minimumOcclusionPitchDegrees;
    if (route.terrain === null || !(sightLines || trackVideoHasDarkness(route))) {
      return null;
    }
    const coordinates: ElevationCoordinate[] = [];
    let nextMeters = 0;
    for (const [index, point] of route.points.entries()) {
      if (point.distanceMeters < nextMeters && index < route.points.length - 1)
        continue;
      coordinates.push({
        longitude: point.coordinate[0],
        latitude: point.coordinate[1],
      });
      nextMeters = point.distanceMeters + trackVideoTerrainSpacingMeters;
    }
    try {
      return await route.terrain.loadTerrainSampler(coordinates, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      this.logger.log({ level: 'warn', name: 'map.track-video.occlusion-failed' });
      return null;
    }
  }

  /** Hands a settled view to persistence, except scripted temporary views. */
  private persistSettledView(view: MapViewState): void {
    if (this.#scriptedCamera !== null) return;
    this.onViewSettled(view);
  }

  public setDebugOptions(options: MapDebugOptions): void {
    const map = this.#map;
    if (map === null) {
      return;
    }
    map.showTileBoundaries = options.showTileBoundaries;
    map.showCollisionBoxes = options.showCollisionBoxes;
  }

  public setInteractionMode(mode: MapInteractionMode): void {
    if (this.#interactionMode === mode) return;
    this.clearTrackBendHover();
    this.finishTrackPointDrag(null);
    if (this.#interactionMode === 'track-editing') {
      for (const listener of this.#trackPointHoverListeners) listener(null);
    }
    this.#interactionMode = mode;
    if (mode === 'track-editing') this.closePointInspection();
    this.clearPlanningPreview();
    this.applyInteractionCursor();
    this.showAnchoredMeasurement();
  }

  public setPlanningPreview(preview: PlanningPreview | null): void {
    const current = this.#planningPreview;
    if (
      current?.anchor.longitude === preview?.anchor.longitude &&
      current?.anchor.latitude === preview?.anchor.latitude &&
      current?.measurement?.origin.longitude ===
        preview?.measurement?.origin.longitude &&
      current?.measurement?.origin.latitude === preview?.measurement?.origin.latitude &&
      current?.measurement?.distanceMeters === preview?.measurement?.distanceMeters
    ) {
      return;
    }
    this.#planningPreview = preview;
    this.clearPlanningPreview();
    this.showAnchoredMeasurement();
  }

  /**
   * Releases only the current native map attachment. Subscribers remain registered so
   * React Strict Mode can replay the ref lifecycle and attach the same facade again.
   */
  public detachMap(): void {
    this.#cancelTerrainWait?.();
    this.detach();
    // The detached map sends no more pointer events, so its hover ends here.
    for (const listener of this.#trackPointHoverListeners) listener(null);
  }

  public destroy(): void {
    this.detachMap();
    this.#pointInspector.destroy();
    this.#listeners.clear();
    this.#viewportMovementListeners.clear();
    this.#planningClickListeners.clear();
    this.#streetViewClickListeners.clear();
    this.#trackPointClickListeners.clear();
    this.#trackPointHoverListeners.clear();
    this.#trackPointDragHandlers = null;
    this.#cursorElevationAbort?.abort();
  }

  private readonly handleLoad = (): void => {
    const map = this.#map;
    if (map === null) {
      return;
    }
    this.publishReadySnapshot(map);
    if (!this.#initialViewportSettled) {
      this.#initialViewportSettled = true;
      this.emitSettledViewport(map);
    }
    const durationMs = Math.max(0, performance.now() - this.#mountedAt);
    this.logger.log({
      level: 'info',
      name: 'map.lifecycle.loaded',
      data: { durationMs },
    });
  };

  private readonly handleStyleLoad = (): void => {
    const map = this.#map;
    if (map === null) return;
    this.layerController?.attach(map);
    this.publishReadySnapshot(map);
    // The camera is usable once the style is ready; waiting for the full `load` would
    // keep viewport consumers unavailable until every initial tile arrives.
    if (!this.#initialViewportSettled) {
      this.#initialViewportSettled = true;
      this.emitSettledViewport(map);
    }
    const style = map.getStyle();
    this.logger.log({
      level: 'info',
      name: 'map.style.ready',
      data: {
        count: style.layers.length,
        status: style.name ?? initialSnapshot.styleId,
      },
    });
  };

  private publishReadySnapshot(map: MapLibreMap): void {
    const style = map.getStyle();
    const terrainMode = map.getTerrain() === null ? 'flat' : 'terrain';
    this.updateSnapshot({
      lifecycle:
        this.#snapshot.message === null ||
        this.#snapshot.recoverableFailures.length === 0
          ? 'ready'
          : 'degraded',
      camera: this.readCamera(map),
      terrainMode,
      styleId: style.name ?? initialSnapshot.styleId,
      sourceIds: Object.keys(style.sources),
      layerIds: style.layers.map((layer) => layer.id),
      webGlContext: 'available',
      webGlCapabilities: this.readWebGlCapabilities(map),
      message: this.#snapshot.message,
    });
  }

  private readonly handleStyleData = (): void => {
    const map = this.#map;
    if (map === null || this.#styleSnapshotQueued) return;
    this.#styleSnapshotQueued = true;
    queueMicrotask(() => {
      this.#styleSnapshotQueued = false;
      if (this.#map !== map) return;
      const style = map.getStyle();
      const sourceIds = Object.keys(style.sources);
      const layerIds = style.layers.map((layer) => layer.id);
      if (
        idsEqual(sourceIds, this.#snapshot.sourceIds) &&
        idsEqual(layerIds, this.#snapshot.layerIds)
      ) {
        return;
      }
      this.updateSnapshot({ sourceIds, layerIds });
    });
  };

  private readonly handleIdle = (): void => {
    // Idle fires after every repaint and only diagnostics export/drawer read it, so the
    // timestamp is stored without notifying React subscribers.
    this.#snapshot = { ...this.#snapshot, lastIdleAt: new Date().toISOString() };
    this.snapshotStore?.replaceSilently(this.#snapshot);
    if (!this.#firstIdleRecorded) {
      this.#firstIdleRecorded = true;
      this.logger.log({
        level: 'info',
        name: 'map.lifecycle.first-idle',
        data: { durationMs: Math.max(0, performance.now() - this.#mountedAt) },
      });
    }
  };

  private readonly handleMoveEnd = (event?: object): void => {
    // Each step of a pointer camera gesture is its own MapLibre move; the gesture
    // settles once when it ends, like MapLibre's own drag gestures.
    if (this.#pointerGestures.movingCamera) return;
    this.layerController?.setTerrainInteractionActive(false);
    // Terrain mode changes deliberately issue intermediate camera commands. Persisting
    // one of those transient views can restore a pitched flat map or a level 3D map.
    // Scripted benchmark and track-video scenes are never the user's view either.
    if (this.#terrainCameraAdjustmentActive || this.#scriptedCamera !== null) return;
    if (this.#map !== null) {
      const camera = this.readCamera(this.#map);
      const reveal = this.#pointReveal;
      if (reveal !== null) {
        if (event !== undefined && 'pointSheetReveal' in event) {
          reveal.settled = camera;
        } else if (
          reveal.settled !== null &&
          (camera.longitude !== reveal.settled.longitude ||
            camera.latitude !== reveal.settled.latitude ||
            camera.zoom !== reveal.settled.zoom ||
            camera.bearing !== reveal.settled.bearing ||
            camera.pitch !== reveal.settled.pitch)
        ) {
          // A layout-only resize emits moveend too, but does not replace the view.
          this.#pointReveal = null;
        }
      }
      this.updateSnapshot({ camera });
      this.persistSettledView({ camera, terrainMode: this.#snapshot.terrainMode });
      this.emitSettledViewport(this.#map);
      const now = Date.now();
      if (now - this.#lastCameraDiagnosticAt >= 5_000) {
        this.#lastCameraDiagnosticAt = now;
        this.logger.log({
          level: 'debug',
          name: 'map.camera.settled',
          data: { cameraZoom: Math.round(camera.zoom * 10) / 10 },
        });
      }
    }
    if (this.#pendingPointRevealWidth !== null) {
      this.revealPointInspection(
        this.#bottomOverlayInsetPx,
        this.#pendingPointRevealWidth,
      );
    }
  };

  /**
   * MapLibre drapes every world copy of a raster tile into one 3D terrain tile, because it
   * matches them by canonical tile only, so semi-transparent overlays such as sun shadows
   * compound two or three times into tile-shaped seams on a zoomed-out 3D map. World
   * copies are therefore drawn in 2D only. A 2D pan across the antimeridian can leave the
   * center outside ±180°, where a single world draws nothing, so it is wrapped first.
   */
  private readonly handleTerrainChange = (): void => {
    const map = this.#map;
    if (map === null) return;
    const renderWorldCopies = map.getTerrain() === null;
    if (map.getRenderWorldCopies() === renderWorldCopies) return;
    const { lng: longitude, lat: latitude } = map.getCenter();
    if (!renderWorldCopies && Math.abs(longitude) > 180) {
      const wrappedLongitude = ((((longitude + 180) % 360) + 360) % 360) - 180;
      map.jumpTo({ center: [wrappedLongitude, latitude] });
    }
    map.setRenderWorldCopies(renderWorldCopies);
  };

  private readonly handleMoveStart = (): void => {
    // A custom gesture can interrupt the reveal before it emits a settled pose.
    if (this.#pointerGestures.movingCamera) this.#pointReveal = null;
    this.clearTrackBendHover();
    this.layerController?.setTerrainInteractionActive(true);
    for (const listener of this.#viewportMovementListeners) {
      listener({ phase: 'moving' });
    }
  };

  private readonly handleMapMouseMove = (event: MapMouseEvent): void => {
    const map = this.#map;
    if (map === null || this.#trackPointDrag !== null) return;
    this.scheduleTrackBendHover(event);
    if (this.#interactionMode === 'track-editing') {
      const pointer = this.trackPointPointer(map, event.point, {
        longitude: event.lngLat.lng,
        latitude: event.lngLat.lat,
      });
      for (const listener of this.#trackPointHoverListeners) listener(pointer);
      return;
    }
    if (!this.#cursorPreviewEnabled) return;
    const cursor = map.unproject(event.point);
    this.showPlanningPreviewAt({ longitude: cursor.lng, latitude: cursor.lat });
  };

  private readonly handleCanvasMouseLeave = (): void => {
    this.clearTrackBendHover();
    for (const listener of this.#trackPointHoverListeners) listener(null);
    if (this.#cursorPreviewEnabled) this.clearPlanningPreview();
  };

  /** Touch ruler: labels the measured total at the last point once there are two. */
  private showAnchoredMeasurement(): void {
    const preview = this.#planningPreview;
    if (
      this.#cursorPreviewEnabled ||
      preview?.measurement === undefined ||
      preview.measurement.distanceMeters === 0
    ) {
      return;
    }
    this.showPlanningPreviewAt(preview.anchor);
  }

  private showPlanningPreviewAt(cursorCoordinate: MapCoordinate): void {
    const overlay = this.planningOverlay();
    const measurement = this.#planningPreview?.measurement;
    if (overlay === null || this.#planningPreview === null || this.#map === null) {
      return;
    }
    this.#planningPreviewOverlay = overlay;
    this.#planningPreviewCursor = cursorCoordinate;
    this.drawPlanningPreview();
    if (overlay !== 'measurement' || measurement === undefined) return;

    // The previous change stays visible until the new cursor sample resolves; cached
    // DEM tiles make that near-immediate, and a moving cursor aborts stale samples.
    this.#cursorElevationAbort?.abort();
    const elevationProvider = this.elevationProvider;
    if (elevationProvider === undefined) return;
    const controller = new AbortController();
    this.#cursorElevationAbort = controller;
    void elevationProvider
      .sampleMany([measurement.origin, cursorCoordinate], controller.signal)
      .then(([origin, target]) => {
        if (controller.signal.aborted) return;
        this.#cursorElevationChangeMeters =
          origin?.status === 'available' && target?.status === 'available'
            ? target.meters - origin.meters
            : null;
        this.drawPlanningPreview();
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        this.#cursorElevationChangeMeters = null;
        this.drawPlanningPreview();
      });
  }

  private readonly handleMapClick = (event: MapMouseEvent): void => {
    const map = this.#map;
    if (this.#suppressTrackPointClick) {
      this.#suppressTrackPointClick = false;
      return;
    }
    if (
      map === null ||
      this.#interactionMode === 'marker-placement' ||
      this.#interactionMode === 'weather-point-selection'
    ) {
      return;
    }
    if (this.borderZoneEntryAt(map, event.point) && event.originalEvent.button === 0) {
      for (const listener of this.#borderZoneEntryClickListeners) listener();
      return;
    }
    const coordinate = {
      longitude: event.lngLat.lng,
      latitude: event.lngLat.lat,
    };
    if (this.planningOverlay() !== null) {
      if (event.originalEvent.button !== 0) return;
      for (const listener of this.#planningClickListeners) listener(coordinate);
      return;
    }
    if (this.#interactionMode === 'street-view') {
      if (event.originalEvent.button !== 0) return;
      for (const listener of this.#streetViewClickListeners) listener(coordinate);
      return;
    }
    if (this.#interactionMode === 'track-editing') {
      if (event.originalEvent.button !== 0) return;
      this.publishTrackPointClick(
        map,
        event.point,
        coordinate,
        event.originalEvent.shiftKey,
      );
      return;
    }
    if (this.#pointInspection.status === 'open') {
      const visible = this.#pointInspector.isVisible();
      this.closePointInspection();
      if (visible) return;
    }
    this.openPointInspection(coordinate);
  };

  /** Whether a border-zone entry triangle is drawn within the hit tolerance of `point`. */
  private borderZoneEntryAt(
    map: MapLibreMap,
    point: { readonly x: number; readonly y: number },
  ): boolean {
    return (
      map.getLayer(borderZoneLayerIds.entries) !== undefined &&
      map.queryRenderedFeatures(
        [
          [point.x - trackPointHitPixels, point.y - trackPointHitPixels],
          [point.x + trackPointHitPixels, point.y + trackPointHitPixels],
        ],
        { layers: [borderZoneLayerIds.entries] },
      ).length > 0
    );
  }

  /** In 3D Shift+left presses orbit; one released in place extends a point selection. */
  private handleShiftClick(event: MouseEvent): void {
    const map = this.#map;
    if (map === null || this.#interactionMode !== 'track-editing') return;
    const bounds = map.getCanvasContainer().getBoundingClientRect();
    const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    const clicked = map.unproject([point.x, point.y]);
    this.publishTrackPointClick(
      map,
      point,
      { longitude: clicked.lng, latitude: clicked.lat },
      true,
    );
  }

  private publishTrackPointClick(
    map: MapLibreMap,
    point: { readonly x: number; readonly y: number },
    coordinate: MapCoordinate,
    shiftKey: boolean,
  ): void {
    const click: TrackPointClick = {
      ...this.trackPointPointer(map, point, coordinate),
      shiftKey,
    };
    for (const listener of this.#trackPointClickListeners) listener(click);
  }

  private trackPointPointer(
    map: MapLibreMap,
    point: { readonly x: number; readonly y: number },
    coordinate: MapCoordinate,
  ): TrackPointPointer {
    const offset = map.unproject([point.x + trackPointHitPixels, point.y]);
    return {
      coordinate,
      toleranceMeters: geodesicDistanceMeters(coordinate, {
        longitude: offset.lng,
        latitude: offset.lat,
      }),
    };
  }

  private trackPointDragProjection(
    map: MapLibreMap,
    point: TrackPathProjection['pointer'],
  ): TrackPathProjection | null {
    // Native feature queries account for terrain; geographic corner bounds do not.
    // Misses must reach camera pan without projecting a potentially 100k-point path.
    // Recorded Line legs also use the solid layer; editor mode decides bend eligibility.
    const layers = [
      routePlanLayerIds.waypoints,
      routePlanLayerIds.direct,
      routePlanLayerIds.routed,
    ].filter((id) => map.getLayer(id) !== undefined);
    if (
      layers.length === 0 ||
      map.queryRenderedFeatures(
        [
          [point.x - trackPointHitPixels, point.y - trackPointHitPixels],
          [point.x + trackPointHitPixels, point.y + trackPointHitPixels],
        ],
        { layers },
      ).length === 0
    ) {
      return null;
    }
    const coordinate = map.unproject([point.x, point.y]);
    return {
      pointer: point,
      project: ([longitude, latitude]) =>
        map.project([
          longitude + 360 * Math.round((coordinate.lng - longitude) / 360),
          latitude,
        ]),
    };
  }

  private scheduleTrackBendHover(event: MapMouseEvent): void {
    if (
      this.#trackPointDragHandlers?.hover === undefined ||
      (this.#interactionMode !== 'route-planning' &&
        this.#interactionMode !== 'track-editing') ||
      event.originalEvent.buttons ||
      event.originalEvent.ctrlKey ||
      event.originalEvent.shiftKey ||
      event.originalEvent.altKey ||
      event.originalEvent.metaKey
    ) {
      this.clearTrackBendHover();
      return;
    }
    this.#pendingTrackBendHoverPoint = { x: event.point.x, y: event.point.y };
    if (this.#trackBendHoverFrame !== null) return;
    this.#trackBendHoverFrame = requestAnimationFrame(() => {
      this.#trackBendHoverFrame = null;
      const point = this.#pendingTrackBendHoverPoint;
      this.#pendingTrackBendHoverPoint = null;
      const map = this.#map;
      if (map === null || point === null || map.isMoving()) {
        this.clearTrackBendHover();
        return;
      }
      const projection = this.trackPointDragProjection(map, point);
      const handle =
        projection === null ? null : this.#trackPointDragHandlers?.hover?.(projection);
      if (handle === null || handle === undefined) {
        this.clearTrackBendHover();
        return;
      }
      if (this.#trackBendHoverElement === null) {
        const element = document.createElement('div');
        element.className = 'map-track-bend-handle';
        element.setAttribute('aria-hidden', 'true');
        element.style.borderColor = mapVisualPalette.userGeometry.gpxTrack;
        map.getCanvasContainer().append(element);
        this.#trackBendHoverElement = element;
      }
      this.#trackBendHoverElement.style.left = `${String(handle.x)}px`;
      this.#trackBendHoverElement.style.top = `${String(handle.y)}px`;
    });
  }

  private clearTrackBendHover(): void {
    if (this.#trackBendHoverFrame !== null) {
      cancelAnimationFrame(this.#trackBendHoverFrame);
      this.#trackBendHoverFrame = null;
    }
    this.#pendingTrackBendHoverPoint = null;
    this.#trackBendHoverElement?.remove();
    this.#trackBendHoverElement = null;
  }

  private readonly handleTrackPointMouseDown = (event: MouseEvent): void => {
    this.clearTrackBendHover();
    const map = this.#map;
    const handlers = this.#trackPointDragHandlers;
    if (this.#trackPointDrag !== null) return;
    this.#suppressTrackPointClick = false;
    if (
      map === null ||
      handlers === null ||
      event.target !== map.getCanvas() ||
      event.button !== 0 ||
      event.buttons !== 1 ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      (this.#interactionMode !== 'route-planning' &&
        this.#interactionMode !== 'track-editing')
    ) {
      return;
    }
    const position = this.trackPointMousePosition(map, event);
    // A press on an entry triangle stays a click, which reveals the border-zone alert.
    if (this.borderZoneEntryAt(map, position)) return;
    const projection = this.trackPointDragProjection(map, position);
    if (projection === null || !handlers.start(projection)) return;
    this.clearPlanningPreview();
    event.preventDefault();
    event.stopImmediatePropagation();
    this.#trackPointDrag = {
      handlers,
      x: event.clientX,
      y: event.clientY,
      cursor: map.getCanvas().style.cursor,
      dragging: false,
    };
    this.#suppressTrackPointClick = true;
    window.addEventListener('mousemove', this.handleTrackPointMouseMove, true);
    window.addEventListener('mouseup', this.handleTrackPointMouseUp, true);
    window.addEventListener('blur', this.handleTrackPointBlur);
    window.addEventListener('keydown', this.handleTrackPointKeyDown, true);
  };

  private trackPointMousePosition(map: MapLibreMap, event: MouseEvent) {
    const bounds = map.getCanvasContainer().getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  private trackPointDragHasMoved(event: MouseEvent): boolean {
    const drag = this.#trackPointDrag;
    if (drag === null) return false;
    if (
      !drag.dragging &&
      Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >=
        trackPointDragThresholdPixels
    ) {
      drag.dragging = true;
      const canvas = this.#map?.getCanvas();
      if (canvas !== undefined) canvas.style.cursor = 'grabbing';
    }
    return drag.dragging;
  }

  private readonly handleTrackPointMouseMove = (event: MouseEvent): void => {
    const map = this.#map;
    if (map === null || this.#trackPointDrag === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!this.trackPointDragHasMoved(event)) return;
    const point = this.trackPointMousePosition(map, event);
    const coordinate = map.unproject([point.x, point.y]);
    this.#pendingTrackPointDragCoordinate = {
      longitude:
        coordinate.lng >= -180 && coordinate.lng <= 180
          ? coordinate.lng
          : ((((coordinate.lng + 180) % 360) + 360) % 360) - 180,
      latitude: coordinate.lat,
    };
    if (this.#trackPointDragFrame !== null) return;
    this.#trackPointDragFrame = requestAnimationFrame(() => {
      this.#trackPointDragFrame = null;
      const pending = this.#pendingTrackPointDragCoordinate;
      this.#pendingTrackPointDragCoordinate = null;
      if (pending !== null) this.#trackPointDrag?.handlers.move(pending);
    });
  };

  private readonly handleTrackPointMouseUp = (event: MouseEvent): void => {
    const map = this.#map;
    if (map === null || this.#trackPointDrag === null || event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const point = this.trackPointMousePosition(map, event);
    const released = map.unproject([point.x, point.y]);
    const coordinate = {
      longitude:
        released.lng >= -180 && released.lng <= 180
          ? released.lng
          : ((((released.lng + 180) % 360) + 360) % 360) - 180,
      latitude: released.lat,
    };
    const dragged = this.trackPointDragHasMoved(event);
    const mode = this.#interactionMode;
    this.finishTrackPointDrag(dragged ? coordinate : null);
    // Ending a candidate can rerender the owner; only the original mode gets its click.
    if (dragged || this.#map !== map || this.#interactionMode !== mode) return;
    if (mode === 'route-planning') {
      for (const listener of this.#planningClickListeners) listener(coordinate);
    } else if (mode === 'track-editing') {
      this.publishTrackPointClick(map, point, coordinate, event.shiftKey);
    }
  };

  private readonly handleTrackPointNativeClick = (event: MouseEvent): void => {
    const map = this.#map;
    if (
      !this.#suppressTrackPointClick ||
      map === null ||
      (event.target !== map.getCanvas() && event.target !== map.getCanvasContainer())
    ) {
      return;
    }
    this.#suppressTrackPointClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  private readonly handleTrackPointBlur = (): void => {
    this.finishTrackPointDrag(null);
  };

  private readonly handleTrackPointKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    this.finishTrackPointDrag(null);
  };

  private finishTrackPointDrag(coordinate: MapCoordinate | null): void {
    const drag = this.#trackPointDrag;
    if (drag === null) return;
    this.#trackPointDrag = null;
    window.removeEventListener('mousemove', this.handleTrackPointMouseMove, true);
    window.removeEventListener('mouseup', this.handleTrackPointMouseUp, true);
    window.removeEventListener('blur', this.handleTrackPointBlur);
    window.removeEventListener('keydown', this.handleTrackPointKeyDown, true);
    if (this.#trackPointDragFrame !== null) {
      cancelAnimationFrame(this.#trackPointDragFrame);
      this.#trackPointDragFrame = null;
    }
    this.#pendingTrackPointDragCoordinate = null;
    const canvas = this.#map?.getCanvas();
    if (canvas !== undefined) canvas.style.cursor = drag.cursor;
    drag.handlers.end(coordinate);
  }

  private queryNearestPoi(
    map: MapLibreMap,
    coordinate: MapCoordinate,
  ): NearbyPoi | null {
    const sourceLayers = this.provider?.sourceLayers;
    if (
      sourceLayers === undefined ||
      map.getSource(mapSourceIds.basemapVector) === undefined
    ) {
      return null;
    }
    const features = [
      ...map.querySourceFeatures(mapSourceIds.basemapVector, {
        sourceLayer: sourceLayers.pois,
      }),
      ...map.querySourceFeatures(mapSourceIds.basemapVector, {
        sourceLayer: sourceLayers.peaks,
      }),
      ...map.querySourceFeatures(mapSourceIds.basemapVector, {
        sourceLayer: sourceLayers.places,
      }),
      ...map.querySourceFeatures(mapSourceIds.basemapVector, {
        sourceLayer: sourceLayers.waterNames,
      }),
    ];
    return selectNearestPoi(features, coordinate);
  }

  private inspectNearbyPoi(
    map: MapLibreMap,
    coordinate: MapCoordinate,
  ): Exclude<MapPointInspection, { status: 'closed' }>['nearbyPoi'] {
    try {
      const feature = this.queryNearestPoi(map, coordinate);
      return feature === null ? { status: 'none' } : { status: 'found', poi: feature };
    } catch {
      return { status: 'error' };
    }
  }

  // A search opens its inspection before issuing its camera command (MapWorkspace holds
  // the camera for it, and terrain transitions can hold a fit longer), so earlier frames
  // still show the previous view.
  private markNearbyPoiCameraCommandIssued(): void {
    const pending = this.#pendingNearbyPoiRefresh;
    if (pending !== null) {
      this.#pendingNearbyPoiRefresh = { ...pending, cameraCommandIssued: true };
    }
  }

  // MapLibre fires `render` after it updates source tiles for the frame's camera, so a
  // still camera with a loaded basemap means the destination's features are queryable.
  // `idle` would also wait for unrelated sources (contours, relief, imagery, weather),
  // and one tile that never settles there withholds it until the camera moves again.
  private readonly handleRender = (): void => {
    const pending = this.#pendingNearbyPoiRefresh;
    const map = this.#map;
    const inspection = this.#pointInspection;
    if (
      pending === null ||
      !pending.cameraCommandIssued ||
      map === null ||
      pending.sequence !== this.#pointInspectionSequence ||
      inspection.status === 'closed' ||
      map.isMoving() ||
      (map.getSource(mapSourceIds.basemapVector) !== undefined &&
        !map.isSourceLoaded(mapSourceIds.basemapVector))
    ) {
      return;
    }
    this.#pendingNearbyPoiRefresh = null;
    this.updatePointInspection({
      ...inspection,
      nearbyPoi: this.inspectNearbyPoi(map, inspection.coordinate),
    });
    this.logPointInspectionCompleted(pending.sequence, pending.startedAt);
  };

  private async inspectPoint(
    map: MapLibreMap,
    coordinate: { readonly longitude: number; readonly latitude: number },
    sequence: number,
    signal: AbortSignal,
    startedAt: number,
    inspectNearbyPoiImmediately: boolean,
  ): Promise<void> {
    const nearbyPoi = inspectNearbyPoiImmediately
      ? this.inspectNearbyPoi(map, coordinate)
      : ({ status: 'loading' } as const);

    if (!this.isCurrentInspection(map, sequence, signal)) return;
    this.updatePointInspection({
      status: 'open',
      coordinate,
      elevation: { status: 'loading' },
      nearbyPoi,
    });

    let elevation: Exclude<MapPointInspection, { status: 'closed' }>['elevation'];
    try {
      const nativeElevation = map.queryTerrainElevation([
        coordinate.longitude,
        coordinate.latitude,
      ]);
      if (typeof nativeElevation === 'number' && Number.isFinite(nativeElevation)) {
        elevation = {
          status: 'available',
          meters: nativeElevation / (this.provider?.terrain.exaggeration ?? 1),
        };
      } else if (this.elevationProvider === undefined) {
        elevation = { status: 'unavailable' };
      } else {
        const sample = await this.elevationProvider.sample(coordinate, signal);
        elevation =
          sample.status === 'available'
            ? { status: 'available', meters: sample.meters }
            : { status: 'unavailable' };
      }
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError')
      ) {
        return;
      }
      elevation = { status: 'error' };
    }

    if (!this.isCurrentInspection(map, sequence, signal)) return;
    this.#pointInspectionAbort = null;
    const inspection = this.#pointInspection;
    if (inspection.status === 'closed') return;
    this.updatePointInspection({ ...inspection, elevation });
    this.logPointInspectionCompleted(sequence, startedAt);
  }

  private logPointInspectionCompleted(sequence: number, startedAt: number): void {
    const inspection = this.#pointInspection;
    if (
      inspection.status === 'closed' ||
      inspection.elevation.status === 'loading' ||
      inspection.nearbyPoi.status === 'loading' ||
      this.#completedPointInspectionSequence === sequence
    ) {
      return;
    }
    this.#completedPointInspectionSequence = sequence;
    this.logger.log({
      level:
        inspection.elevation.status === 'error' ||
        inspection.nearbyPoi.status === 'error'
          ? 'warn'
          : 'info',
      name: 'map.point-inspection.completed',
      data: {
        durationMs: Math.max(0, performance.now() - startedAt),
        status:
          inspection.elevation.status === 'error' ||
          inspection.nearbyPoi.status === 'error'
            ? 'partial'
            : 'ready',
        count: inspection.nearbyPoi.status === 'found' ? 1 : 0,
      },
    });
  }

  private isCurrentInspection(
    map: MapLibreMap,
    sequence: number,
    signal: AbortSignal,
  ): boolean {
    return (
      this.#map === map && this.#pointInspectionSequence === sequence && !signal.aborted
    );
  }

  private readonly handleError = (event: MapLibreErrorEvent): void => {
    // Camera changes routinely cancel obsolete tile requests. Treating those as
    // failures creates a diagnostics/subscriber render storm during pan and zoom.
    if (isCanceledMapRequest(event)) return;
    if (this.layerController?.isExpectedRasterCancellation?.(event) === true) return;
    const sourceId =
      getErrorSourceId(event) ??
      this.layerController?.getRasterSourceId?.(event) ??
      null;
    const category = categorizeMapError(event, this.#snapshot.lifecycle, sourceId);
    if (
      category === 'satellite-raster' &&
      sourceId !== null &&
      this.#map?.getSource(sourceId) === undefined
    ) {
      // Removing or superseding a raster can deliver a late error from its old tiles.
      // It no longer represents any source the user can see or recover.
      return;
    }
    const details = mapFailureDetails(event);
    if (category !== 'style') {
      if (sourceId !== null) this.cancelSourceRecovery(sourceId);
      const recovery =
        sourceId !== null && isSatelliteSourceId(sourceId)
          ? (this.layerController?.handleRasterSourceFailure(event) ?? {
              state: 'not-applicable' as const,
              retryAttempt: 0,
              retryDelayMs: 0,
            })
          : {
              state: 'not-applicable' as const,
              retryAttempt: 0,
              retryDelayMs: 0,
            };
      this.recordRecoverableFailure(category, sourceId, details, recovery);
      this.updateSnapshot({
        lifecycle: 'degraded',
        ...(category === 'terrain' ? { terrainMode: 'flat' as const } : {}),
        message: recoverableMessage(category, details, recovery.state),
      });
      return;
    }

    const message =
      'The map style could not be loaded. Check the provider configuration or open developer diagnostics.';
    this.updateSnapshot({ lifecycle: 'fatal', message });
    this.logger.log({
      level: 'error',
      name: 'map.style.failed',
    });
  };

  private readonly handleSourceData = (event: MapSourceDataEvent): void => {
    const sourceId = event.sourceId;
    const map = this.#map;
    if (map === null) return;
    if (map.getSource(sourceId) === undefined) {
      // MapLibre emits one final source-data event synchronously while removeSource is
      // tearing down its tile manager. It is cancellation evidence, not a map failure.
      this.discardRemovedSourceFailures(sourceId);
      return;
    }
    const recoveredFailedTiles = isSatelliteSourceId(sourceId)
      ? (this.layerController?.handleRasterSourceData(event) ?? false)
      : true;
    let loaded = event.isSourceLoaded;
    if (!loaded) {
      try {
        loaded = map.isSourceLoaded(sourceId);
      } catch {
        // A stale source-data event can arrive after its replaceable source was removed.
        return;
      }
    }
    if (!loaded) return;
    if (isSatelliteSourceId(sourceId) && !recoveredFailedTiles) return;
    if (this.#sourceRecoveryTimers.has(sourceId)) return;
    const hasActiveFailure = [...this.#failureBuckets.values()].some(
      (bucket) =>
        bucket.failure.sourceId === sourceId &&
        bucket.failure.recoveryState !== 'recovered',
    );
    if (!hasActiveFailure) return;
    this.#sourceRecoveryTimers.set(
      sourceId,
      setTimeout(() => {
        this.#sourceRecoveryTimers.delete(sourceId);
        this.confirmSourceRecovery(sourceId);
      }, sourceRecoveryStabilityMs),
    );
  };

  private discardRemovedSourceFailures(sourceId: string): void {
    this.cancelSourceRecovery(sourceId);
    let discarded = false;
    for (const [key, bucket] of this.#failureBuckets) {
      if (bucket.failure.sourceId !== sourceId) continue;
      discarded = true;
      this.#failureBuckets.delete(key);
    }
    if (!discarded) return;
    const recoverableFailures = [...this.#failureBuckets.values()].map(
      (bucket) => bucket.failure,
    );
    const hasActiveFailure = recoverableFailures.some(
      (failure) => failure.recoveryState !== 'recovered',
    );
    this.updateSnapshot({
      recoverableFailures,
      ...(!hasActiveFailure && this.#snapshot.lifecycle === 'degraded'
        ? { lifecycle: 'ready' as const, message: null }
        : {}),
    });
    this.logger.log({
      level: 'info',
      name: 'map.source.cancellation-cleared',
      data: { sourceId },
    });
  }

  private confirmSourceRecovery(sourceId: string): void {
    const map = this.#map;
    if (map === null) return;
    try {
      if (!map.isSourceLoaded(sourceId)) return;
    } catch {
      return;
    }
    if (
      isSatelliteSourceId(sourceId) &&
      !(this.layerController?.isRasterSourceRecoveryComplete(sourceId) ?? false)
    )
      return;
    let recovered = false;
    for (const [key, bucket] of this.#failureBuckets) {
      if (
        bucket.failure.sourceId !== sourceId ||
        bucket.failure.recoveryState === 'recovered'
      ) {
        continue;
      }
      recovered = true;
      this.#failureBuckets.set(key, {
        ...bucket,
        failure: { ...bucket.failure, recoveryState: 'recovered' },
      });
    }
    if (!recovered) return;
    this.layerController?.handleRasterSourceRecovered(sourceId);
    const recoverableFailures = [...this.#failureBuckets.values()].map(
      (bucket) => bucket.failure,
    );
    const hasActiveFailure = recoverableFailures.some(
      (failure) => failure.recoveryState !== 'recovered',
    );
    this.updateSnapshot({
      recoverableFailures,
      lifecycle: hasActiveFailure ? 'degraded' : 'ready',
      message: hasActiveFailure ? this.#snapshot.message : null,
    });
    this.logger.log({
      level: 'info',
      name: 'map.source.recovered',
      data: { sourceId },
    });
  }

  private cancelSourceRecovery(sourceId: string): void {
    const timer = this.#sourceRecoveryTimers.get(sourceId);
    if (timer !== undefined) clearTimeout(timer);
    this.#sourceRecoveryTimers.delete(sourceId);
  }

  private cancelAllSourceRecoveries(): void {
    for (const timer of this.#sourceRecoveryTimers.values()) clearTimeout(timer);
    this.#sourceRecoveryTimers.clear();
  }

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.updateSnapshot({
      lifecycle: 'fatal',
      webGlContext: 'lost',
      message: 'The browser lost the WebGL context.',
    });
    this.logger.log({ level: 'error', name: 'map.webgl.context-lost' });
  };

  private readonly handleContextRestored = (): void => {
    this.updateSnapshot({
      lifecycle: 'ready',
      webGlContext: 'restored',
      ...(this.#map === null
        ? {}
        : { webGlCapabilities: this.readWebGlCapabilities(this.#map) }),
      message: null,
    });
    this.logger.log({ level: 'info', name: 'map.webgl.context-restored' });
  };

  private readCamera(map: MapLibreMap): MapCamera {
    const center = map.getCenter();
    return {
      longitude: center.lng,
      latitude: center.lat,
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      pitch: map.getPitch(),
    };
  }

  private readWebGlCapabilities(map: MapLibreMap): MapWebGlCapabilities {
    if (typeof WebGLRenderingContext === 'undefined') {
      return {
        contextType: 'unknown',
        version: null,
        maxTextureSize: null,
        antialias: null,
      };
    }

    try {
      const canvas = map.getCanvas();
      const webGl2 = canvas.getContext('webgl2');
      const context = webGl2 ?? canvas.getContext('webgl');
      if (context === null) {
        return {
          contextType: 'unavailable',
          version: null,
          maxTextureSize: null,
          antialias: null,
        };
      }
      const version = context.getParameter(context.VERSION) as unknown;
      const maxTextureSize = context.getParameter(context.MAX_TEXTURE_SIZE) as unknown;
      return {
        contextType: webGl2 === null ? 'webgl' : 'webgl2',
        version: typeof version === 'string' ? version : null,
        maxTextureSize: typeof maxTextureSize === 'number' ? maxTextureSize : null,
        antialias: context.getContextAttributes()?.antialias ?? null,
      };
    } catch {
      return {
        contextType: 'unknown',
        version: null,
        maxTextureSize: null,
        antialias: null,
      };
    }
  }

  private async transitionTerrain(mode: TerrainMode): Promise<TerrainTransitionResult> {
    const map = this.#map;
    if (map === null) {
      return { status: 'failed', reason: 'The map is not ready yet.' };
    }

    if (mode === 'flat') {
      const camera = this.readCamera(map);
      if (camera.pitch > 0) {
        this.#lastTerrainPitch = camera.pitch;
      }
      // Level the terrain-relative camera before removing its elevation reference.
      // Removing terrain from a pitched camera can move its geographic target while
      // MapLibre reconciles the camera with sea level.
      map.jumpTo({
        center: [camera.longitude, camera.latitude],
        zoom: camera.zoom,
        bearing: 0,
        pitch: 0,
      });
      map.setTerrain(null);
      const flatCamera = this.readCamera(map);
      this.updateSnapshot({
        lifecycle: 'ready',
        terrainMode: 'flat',
        camera: flatCamera,
        message: null,
      });
      this.persistSettledView({ camera: flatCamera, terrainMode: 'flat' });
      this.logger.log({ level: 'info', name: 'map.terrain.disabled' });
      return { status: 'success', mode };
    }

    const provider = this.provider;
    if (provider === undefined) {
      return { status: 'failed', reason: 'Terrain configuration is unavailable.' };
    }

    const camera = this.readCamera(map);
    const pitch = camera.pitch > 0 ? camera.pitch : this.#lastTerrainPitch;
    try {
      if (map.getSource(mapSourceIds.terrainDem) === undefined) {
        map.addSource(
          mapSourceIds.terrainDem,
          createTerrainDemSource(
            provider.terrain,
            this.layerController?.getTerrainOverlayPreferences?.().demTileSize ??
              defaultTerrainOverlayPreferences.demTileSize,
          ),
        );
      }
      if (this.#terrainSourceRefreshRequired) {
        const terrainSource = map.getSource(mapSourceIds.terrainDem) as {
          setTiles?: (tiles: string[]) => void;
        };
        if (terrainSource.setTiles === undefined) {
          throw new Error('The terrain source cannot refresh its tiles.');
        }
        this.#terrainRetryRevision += 1;
        const tileUrl = provider.terrain.tileUrl;
        const separator = tileUrl.includes('?') ? '&' : '?';
        terrainSource.setTiles([
          `${tileUrl}${separator}terrainEnableRetry=${String(this.#terrainRetryRevision)}`,
        ]);
        this.#terrainSourceRefreshRequired = false;
        this.logger.log({ level: 'info', name: 'map.terrain.retry-started' });
      }
      // A restored 3D view can mount as a pitched flat camera. Level it before the DEM
      // changes the center elevation so a mountain cannot temporarily cover the camera
      // and trigger MapLibre's emergency camera correction.
      map.jumpTo({
        center: [camera.longitude, camera.latitude],
        zoom: camera.zoom,
        bearing: camera.bearing,
        pitch: 0,
      });
      map.setTerrain({
        source: mapSourceIds.terrainDem,
        exaggeration: provider.terrain.exaggeration,
      });
      await this.waitForTerrainSource(map, provider.requestTimeoutMs);
      map.jumpTo({
        center: [camera.longitude, camera.latitude],
        zoom: camera.zoom,
        bearing: camera.bearing,
        pitch,
      });
      const terrainCamera = this.readCamera(map);
      this.updateSnapshot({
        lifecycle: 'ready',
        terrainMode: 'terrain',
        camera: terrainCamera,
        sourceIds: Object.keys(map.getStyle().sources),
        message: null,
      });
      this.persistSettledView({ camera: terrainCamera, terrainMode: 'terrain' });
      this.logger.log({ level: 'info', name: 'map.terrain.enabled' });
      return { status: 'success', mode };
    } catch {
      this.#terrainSourceRefreshRequired = true;
      map.setTerrain(null);
      map.jumpTo({
        center: [camera.longitude, camera.latitude],
        zoom: camera.zoom,
        bearing: camera.bearing,
        pitch: 0,
      });
      const fallbackCamera = this.readCamera(map);
      this.updateSnapshot({
        lifecycle: 'degraded',
        terrainMode: 'flat',
        camera: fallbackCamera,
        sourceIds: Object.keys(map.getStyle().sources),
        message: '3D terrain is unavailable. The 2D basemap remains usable.',
      });
      this.logger.log({ level: 'warn', name: 'map.terrain.enable-failed' });
      return {
        status: 'failed',
        reason: 'Terrain data could not be loaded. Check the connection and try again.',
      };
    }
  }

  private waitForTerrainSource(map: MapLibreMap, timeoutMs: number): Promise<void> {
    if (map.isSourceLoaded(mapSourceIds.terrainDem)) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        map.off('sourcedata', handleSourceData);
        map.off('error', handleSourceError);
        this.#cancelTerrainWait = null;
      };
      const handleSourceData = (event: MapSourceDataEvent) => {
        if (
          event.sourceId === mapSourceIds.terrainDem &&
          (event.isSourceLoaded || map.isSourceLoaded(mapSourceIds.terrainDem))
        ) {
          cleanup();
          resolve();
        }
      };
      const handleSourceError = (event: MapLibreErrorEvent) => {
        if (getErrorSourceId(event) === mapSourceIds.terrainDem) {
          cleanup();
          reject(new Error('Terrain source failed.'));
        }
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('Terrain source timed out.'));
      }, timeoutMs);
      this.#cancelTerrainWait = () => {
        cleanup();
        reject(new Error('Terrain transition was cancelled.'));
      };

      map.on('sourcedata', handleSourceData);
      map.on('error', handleSourceError);
    });
  }

  private recordRecoverableFailure(
    category: MapFailureCategory,
    sourceId: string | null,
    details: ReturnType<typeof mapFailureDetails>,
    recovery: {
      readonly state: MapSourceFailure['recoveryState'];
      readonly retryAttempt: number;
    },
  ): void {
    const now = Date.now();
    const key = `${category}:${sourceId ?? 'none'}:${details.reason}:${details.httpStatus === null ? 'none' : String(details.httpStatus)}`;
    const previous = this.#failureBuckets.get(key);
    const failure: MapSourceFailure = {
      category,
      sourceId,
      reason: details.reason,
      httpStatus: details.httpStatus,
      count: Math.min(9_999, (previous?.failure.count ?? 0) + 1),
      lastOccurredAt: new Date(now).toISOString(),
      recoveryState: recovery.state,
      retryAttempt: recovery.retryAttempt,
    };
    const windowMs = this.provider?.equivalentErrorWindowMs ?? 10_000;
    const shouldLog =
      previous === undefined || now - previous.lastLoggedAtMs >= windowMs;

    if (previous === undefined && this.#failureBuckets.size >= 8) {
      // Bound cardinality as well as event count; arbitrary provider errors cannot grow memory.
      const oldestKey = this.#failureBuckets.keys().next().value;
      if (oldestKey !== undefined) this.#failureBuckets.delete(oldestKey);
    }
    this.#failureBuckets.set(key, {
      failure,
      lastLoggedAtMs:
        previous === undefined || shouldLog ? now : previous.lastLoggedAtMs,
    });
    this.updateSnapshot({
      recoverableFailures: [...this.#failureBuckets.values()].map(
        (bucket) => bucket.failure,
      ),
    });

    if (shouldLog) {
      this.logger.log({
        level: 'warn',
        name: 'map.source.failed',
        data: {
          category,
          count: failure.count,
          reason: details.reason,
          recoveryState: recovery.state,
          retryAttempt: recovery.retryAttempt,
          ...(details.httpStatus === null ? {} : { status: details.httpStatus }),
          ...(sourceId === null ? {} : { sourceId }),
        },
      });
    }
  }

  private emitSettledViewport(map: MapLibreMap): void {
    const viewport = this.getViewportSnapshot();
    if (this.#map !== map || viewport === null) return;
    for (const listener of this.#viewportMovementListeners) {
      listener({ phase: 'settled', viewport });
    }
  }

  private updateSnapshot(changed: Partial<MapDiagnosticsSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...changed };
    this.#pointerGestures.setTerrainOrbitEnabled(
      this.#snapshot.terrainMode === 'terrain',
    );
    this.snapshotStore?.update(this.#snapshot);
    for (const listener of this.#listeners) {
      listener();
    }
  }

  private updatePointInspection(inspection: MapPointInspection): void {
    this.#pointInspection = inspection;
    if (inspection.status === 'open') this.#pointInspector.show(inspection);
    for (const listener of this.#listeners) listener();
  }

  private applyInteractionCursor(): void {
    const map = this.#map;
    if (map === null) return;
    map.getCanvas().style.cursor =
      this.#interactionMode === 'default' || this.#interactionMode === 'track-editing'
        ? ''
        : 'crosshair';
  }

  /** Route planning and the ruler both build lines from primary map clicks. */
  private planningOverlay(): PlannedLineOverlay | null {
    if (this.#interactionMode === 'route-planning') return 'route-plan';
    if (this.#interactionMode === 'measurement') return 'measurement';
    return null;
  }

  /**
   * Route planning labels the cursor segment; the ruler labels the total distance through
   * the cursor and, once sampled, the elevation change from its first point.
   */
  private drawPlanningPreview(): void {
    const preview = this.#planningPreview;
    const overlay = this.#planningPreviewOverlay;
    const cursor = this.#planningPreviewCursor;
    if (preview === null || overlay === null || cursor === null) return;
    const segmentMeters = geodesicDistanceMeters(preview.anchor, cursor);
    const lines = [
      formatDistanceWithMeters(
        (preview.measurement?.distanceMeters ?? 0) + segmentMeters,
        appI18n,
      ),
    ];
    if (
      preview.measurement !== undefined &&
      this.#cursorElevationChangeMeters !== null
    ) {
      const elevationChange = formatElevationChange(
        this.#cursorElevationChangeMeters,
        appI18n,
      );
      lines.push(appI18n._(msg`Elevation ${elevationChange}`));
    }
    this.layerController?.setPlannedLinePreview(
      overlay,
      [preview.anchor.longitude, preview.anchor.latitude],
      [cursor.longitude, cursor.latitude],
      lines.join('\n'),
    );
  }

  private clearPlanningPreview(): void {
    this.#cursorElevationAbort?.abort();
    this.#cursorElevationAbort = null;
    this.#cursorElevationChangeMeters = null;
    this.#planningPreviewCursor = null;
    if (this.#planningPreviewOverlay === null) return;
    this.layerController?.clearPlannedLinePreview(this.#planningPreviewOverlay);
    this.#planningPreviewOverlay = null;
  }

  private detach(): void {
    this.clearTrackBendHover();
    this.finishTrackPointDrag(null);
    this.#suppressTrackPointClick = false;
    this.#scriptedCamera?.abort(
      new Error('The map closed during a scripted camera run.'),
    );
    this.cancelAllSourceRecoveries();
    this.#initialViewportSettled = false;
    const map = this.#map;
    if (map === null) {
      return;
    }
    map.off('style.load', this.handleStyleLoad);
    map.off('load', this.handleLoad);
    map.off('styledata', this.handleStyleData);
    map.off('idle', this.handleIdle);
    map.off('render', this.handleRender);
    map.off('movestart', this.handleMoveStart);
    map.off('moveend', this.handleMoveEnd);
    map.off('moveend', this.handleOverlayResetMoveEnd);
    map.off('mousemove', this.handleMapMouseMove);
    map.off('click', this.handleMapClick);
    map.off('sourcedata', this.handleSourceData);
    map.off('error', this.handleError);
    map.off('terrain', this.handleTerrainChange);
    this.#restoreTerrainDataHandler();
    this.#restoreTerrainDataHandler = () => undefined;
    map.getCanvas().removeEventListener('webglcontextlost', this.handleContextLost);
    map
      .getCanvas()
      .removeEventListener('webglcontextrestored', this.handleContextRestored);
    map
      .getCanvasContainer()
      .removeEventListener('mouseleave', this.handleCanvasMouseLeave);
    map
      .getCanvasContainer()
      .removeEventListener('mousedown', this.handleTrackPointMouseDown, true);
    map
      .getCanvasContainer()
      .removeEventListener('click', this.handleTrackPointNativeClick, true);
    map.getCanvas().style.cursor = '';
    this.#pointerGestures.detach();
    this.layerController?.detach(map);
    this.#pointInspectionSequence += 1;
    this.#pointInspectionAbort?.abort();
    this.#pointInspectionAbort = null;
    this.#pendingNearbyPoiRefresh = null;
    this.#bottomOverlayInsetPx = 0;
    this.#pendingPointRevealWidth = null;
    this.#pointReveal = null;
    this.#pointInspector.close();
    this.#map = null;
    // React renders the popup content from this state, so it must observe the close.
    if (this.#pointInspection.status !== 'closed') {
      this.updatePointInspection({ status: 'closed' });
    }
    this.logger.log({ level: 'debug', name: 'map.lifecycle.unmounted' });
  }
}
