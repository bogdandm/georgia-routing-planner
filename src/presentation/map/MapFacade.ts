import type {
  MapCamera,
  MapCameraStep,
  MapDebugOptions,
  MapFitPadding,
  MapDiagnosticsSnapshot,
  MapCoordinate,
  MapPointInspection,
  NearbyPoi,
  MapTravelPath,
  MapViewportBounds,
  MapViewportSnapshot,
  TerrainMode,
  TerrainTransitionResult,
} from '@/presentation/map/mapTypes';
import type {
  RenderBenchmarkOptions,
  RenderBenchmarkReport,
  RenderBenchmarkStep,
} from '@/presentation/map/renderBenchmark';
import type { TrackVideoRoute } from '@/presentation/map/trackVideo';
import type { TrackPathProjection } from '@/presentation/tracks/trackPathEditor';

/**
 * `track-editing` keeps the normal cursor, never opens point inspection, and publishes
 * primary clicks and pointer hover through `subscribeTrackPointClicks` and
 * `subscribeTrackPointHover` instead of planning clicks. `street-view` publishes primary
 * clicks through `subscribeStreetViewClicks` and never opens point inspection.
 */
export type MapInteractionMode =
  | 'default'
  | 'marker-placement'
  | 'route-planning'
  | 'measurement'
  | 'track-editing'
  | 'weather-point-selection'
  | 'street-view';

/** Pointer position over the map while editing track points. */
export interface TrackPointPointer {
  readonly coordinate: MapCoordinate;
  /** Ground distance of 12 CSS px at the pointer, for nearest-point hit tolerance. */
  readonly toleranceMeters: number;
}

/** Primary map click while editing track points. */
export interface TrackPointClick extends TrackPointPointer {
  readonly shiftKey: boolean;
}

/** Native mouse drag lifecycle shared by route planning and track editing. */
export interface TrackPointDragHandlers {
  /** Optional visual hint: closest bend position in canvas CSS pixels, never an edit. */
  hover?(
    projection: TrackPathProjection,
  ): { readonly x: number; readonly y: number } | null;
  /** Captures a hit candidate without changing the draft or selection. */
  start(projection: TrackPathProjection): boolean;
  /** Preview only; emitted once per frame after at least 4 CSS px of travel. */
  move(coordinate: MapCoordinate): void;
  /** Exact release position, or null for a stationary press or cancellation. */
  end(coordinate: MapCoordinate | null): void;
}

export type MapViewportMovement =
  | { readonly phase: 'moving' }
  | { readonly phase: 'settled'; readonly viewport: MapViewportSnapshot };

/** Cursor preview that starts at the last accepted route-plan or ruler point. */
export interface PlanningPreview {
  readonly anchor: MapCoordinate;
  /** Ruler only: its first point and the straight-line distance measured up to `anchor`. */
  readonly measurement?: {
    readonly origin: MapCoordinate;
    readonly distanceMeters: number;
  };
}

/**
 * Capability boundary between declarative React UI and MapLibre's imperative native
 * object. Consumers observe serializable snapshots and never receive the native map.
 */
export interface MapFacade {
  subscribe(listener: () => void): () => void;
  /** Replays the current settled viewport when the map has already emitted its initial settle. */
  subscribeViewportMovement(listener: (event: MapViewportMovement) => void): () => void;
  /** Primary clicks while route planning or measuring; other modes never publish them. */
  subscribePlanningClicks(listener: (coordinate: MapCoordinate) => void): () => void;
  /** Primary clicks in Street View mode; other modes never publish them. */
  subscribeStreetViewClicks(listener: (coordinate: MapCoordinate) => void): () => void;
  /** Primary clicks while editing track points; other modes never publish them. */
  subscribeTrackPointClicks(listener: (click: TrackPointClick) => void): () => void;
  /** Primary clicks on a border-zone entry triangle, in every mode that handles clicks. */
  subscribeBorderZoneEntryClicks(listener: () => void): () => void;
  /** Pointer moves while editing track points; null once the pointer leaves the map. */
  subscribeTrackPointHover(
    listener: (pointer: TrackPointPointer | null) => void,
  ): () => void;
  /** Replacing/removing handlers cancels any captured candidate or drag. */
  setTrackPointDragHandlers(handlers: TrackPointDragHandlers | null): void;
  /** Reads the live camera, including movement; before attachment returns the last known view. */
  getCamera(): MapCamera;
  getDiagnosticsSnapshot(): MapDiagnosticsSnapshot;
  getViewportSnapshot(): MapViewportSnapshot | null;
  getPointInspection(): MapPointInspection;
  /** Popup-owned host element; React renders the open inspection's content into it. */
  getPointInspectionContent(): HTMLElement;
  /** Touch layouts disable the anchored popup and show the inspection in a sheet. */
  setPointInspectionPopupEnabled(enabled: boolean): void;
  /**
   * Reserves a bottom overlay (the touch sheet) of `bottomInsetPx` as camera padding
   * until the inspection closes, without moving the view, so later camera moves land
   * above it. Only taps covered by the centered sheet of `sheetWidthPx` are panned.
   */
  revealPointInspection(bottomInsetPx: number, sheetWidthPx: number): void;
  /**
   * Touch layouts disable the cursor-following planning preview; the ruler then labels
   * its total at the last point.
   */
  setCursorPreviewEnabled(enabled: boolean): void;
  getNearestPoi(coordinate: MapCoordinate): NearbyPoi | null;
  openPointInspection(
    coordinate: MapCoordinate,
    options?: { readonly refreshNearbyPoiWhenSettled?: boolean },
  ): void;
  closePointInspection(): void;

  /** Moves the native camera without exposing MapLibre to callers. */
  navigateTo(
    target: {
      readonly longitude: number;
      readonly latitude: number;
      readonly zoom?: number;
      /** Keeps `zoom` in 3D instead of the terrain close-up zoom. */
      readonly exactZoom?: boolean;
    },
    visibleAreaPadding?: MapFitPadding,
  ): void;

  /** PNG of the GL map as drawn in the next frame, without controls or HTML overlays. */
  captureMapImage(): Promise<Blob>;

  /**
   * Records a time-lapse MP4 of a timed route with sun shadows (see `planTrackVideo`),
   * then restores the camera; its camera steps are never persisted. In 3D the camera
   * turns aside where sight lines over the route's DEM show relief hiding the hiker. A
   * map not ready to start, a user's map move, a sun-shadow change, `signal`, or
   * detaching the map stops it with an `AbortError`.
   */
  recordTrackVideo(
    route: TrackVideoRoute,
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
  ): Promise<Uint8Array>;

  /** Turns the camera north; 3D keeps the directed-fit pitch. */
  resetNorth(): void;

  /** Eases the camera by one keyboard step, as MapLibre's own keyboard handler does. */
  stepCamera(step: MapCameraStep): void;

  /**
   * Fits a serializable geographic area without exposing native MapLibre bounds. With a
   * travel path in 3D, the camera faces along it at a fixed pitch and keeps its points
   * in view at their elevations.
   */
  fitBounds(
    bounds: MapViewportBounds,
    maxZoom: number,
    padding?: MapFitPadding,
    path?: MapTravelPath,
  ): void;

  /** Resolves after the requested terrain source is usable or flat fallback is restored. */
  setTerrainMode(mode: TerrainMode): Promise<TerrainTransitionResult>;
  /**
   * Developer benchmark in 3D at a fixed scene; restores the user's mode and camera,
   * and the sun-shadow settings when `options.sunShadows` measured shadows.
   * `signal` stops the run, and so does detaching the map.
   */
  runRenderBenchmark(
    onStep: (step: RenderBenchmarkStep) => void,
    signal: AbortSignal,
    options: RenderBenchmarkOptions,
  ): Promise<RenderBenchmarkReport>;
  setDebugOptions(options: MapDebugOptions): void;
  setInteractionMode(mode: MapInteractionMode): void;
  setPlanningPreview(preview: PlanningPreview | null): void;

  /** Cancels pending transitions and removes every native listener owned by the facade. */
  destroy(): void;
}
