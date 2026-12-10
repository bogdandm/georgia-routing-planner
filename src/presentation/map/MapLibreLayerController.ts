import {
  addProtocol,
  removeProtocol,
  type ErrorEvent as MapLibreErrorEvent,
  type GeoJSONSource,
  type Map as MapLibreMap,
  type MapSourceDataEvent,
  type SkySpecification,
  type Source,
} from 'maplibre-gl';
import type {
  Feature,
  FeatureCollection,
  GeoJSON,
  LineString,
  MultiLineString,
  MultiPoint,
  Point,
} from 'geojson';
import type {
  OmProtocolSettings,
  omProtocol as runOmProtocol,
} from '@openmeteo/weather-map-layer';
import lookupTimeZone from '@photostructure/tz-lookup';

import type { DiagnosticLogger } from '@/application/ports/DiagnosticLogger';
import type { IdGenerator } from '@/application/ports/IdGenerator';
import type { TrailRouteSearchTrace } from '@/application/ports/TrailRouter';
import type {
  LogicalMapLayerId,
  MapLayerPreferencesRepository,
  SatelliteRenderingMode,
  SatelliteRenderingTuning,
  TerrainDemTileSize,
  SunShadowStartTime,
  TerrainOverlayPreferences,
} from '@/application/ports/MapLayerPreferencesRepository';
import {
  defaultSatelliteRenderingMode,
  defaultSatelliteRenderingTuning,
  defaultSunShadowStartTime,
  defaultTerrainOverlayPreferences,
} from '@/application/ports/MapLayerPreferencesRepository';
import { supportedContourIntervals } from '@/application/ports/MapLayerPreferencesRepository';
import type { SentinelQueryDiagnostics } from '@/application/ports/SentinelQueryDiagnostics';
import { SentinelQueryOperation } from '@/application/satellite/SentinelQueryOperation';
import type { MapProviderConfiguration } from '@/bootstrap/configuration/MapProviderConfiguration';
import type { OpenMeteoSpatialMetadata } from '@/infrastructure/weather/loadOpenMeteoSpatialMetadata';
import {
  googleStreetViewAttribution,
  googleStreetViewCoverageMaxZoom,
} from '@/infrastructure/streetView/googleStreetViewCoverage';
import { streetViewCoverageTileUrl } from '@/presentation/map/StreetViewCoverageProtocol';
import type { TerrainComputeQueueState } from '@/infrastructure/elevation/TerrainComputeBackend';
import type { SatelliteSearchViewport } from '@/domain/satellite/SatelliteSearchCriteria';
import {
  calculateSatelliteMosaicCoveragePercent,
  maximumSatelliteMosaicSceneCount,
} from '@/domain/satellite/selectSatelliteMosaicScenes';
import {
  satelliteSceneBounds,
  satelliteSceneBoundsKey,
  satelliteSceneKey,
  type SatelliteScene,
} from '@/domain/satellite/SatelliteScene';
import { selectNearestForecastTimeIndex } from '@/domain/weather/selectNearestForecastTime';
import {
  directSunlightColor,
  relativeOpticalAirMass,
} from '@/domain/terrain/atmosphericSunlight';
import { solarPosition } from '@/domain/terrain/solarPosition';
import type { BorderZoneCollection } from '@/domain/borders/borderZones';
import type { SavedMarker } from '@/domain/markers/savedMarker';
import type { TrackMarker } from '@/domain/tracks/localTrack';
import { createBasemapImage } from '@/presentation/map/basemapSymbols';
import {
  basemapImageIds,
  borderZoneLayerIds,
  importedTrackEndpointImageIds,
  importedTrackLayerIds,
  importedTrackTimeLabelImageId,
  mapInsertionPoints,
  mapLayerIds,
  mapSourceIds,
  naprOrthophotoLayerIds,
  naprOrthophotoSourceIds,
  satelliteBasemapLayerIds,
  sovietTopographicLayerIds,
  sovietTopographicSourceIds,
  savedMarkerImageId,
  savedMarkerLayerIds,
  measurementLayerIds,
  routePlanLayerIds,
  routeSearchLayerIds,
  streetViewLayerIds,
  trackPointSelectionLayerIds,
  sentinelMosaicIdPrefixes,
  sentinelMapLayerIds,
  terrainOverlayLayerIds,
  weatherMapLayerIds,
} from '@/presentation/map/mapIds';
import {
  mapLayerStore,
  type MapLayerProblem,
  type SatelliteImageryProblem,
  type SatelliteMosaicRenderProgress,
  type TerrainOverlayProblem,
  type SunShadowPlayback,
  type WeatherMapProblem,
} from '@/presentation/map/mapLayerStore';
import {
  mapVisualModePaint,
  mapVisualModePaintPropertyNames,
  mapVisualPalette,
  type MapVisualMode,
  type MapVisualModePaint,
} from '@/presentation/map/mapVisualPalette';
import type { SatelliteCogTileProvider } from '@/presentation/map/SatelliteCogTileProvider';
import { createMarkerIconImage } from '@/presentation/markers/markerCatalog';
import {
  createContourLabelLayer,
  createContourLineLayer,
  createReliefShadeLayer,
  createSunShadowLayer,
  createSunShadowSky,
  createSunShadowSource,
  createTerrainContourSource,
  createTerrainDemSource,
  sunShadowSkyOff,
  type TerrainOverlaySnapshot,
  watchContourLabelTarget,
} from '@/presentation/map/terrainOverlayStyle';
import {
  createTrackEndpointIcon,
  createTrackTimeLabelImage,
  trackEndpointIconPixelRatio,
} from '@/presentation/map/trackEndpointIcons';
import {
  createImportedTrackEndpointCollection,
  createImportedTrackEndpointLayer,
  createImportedTrackLineLayer,
  createImportedTrackTimeLabelCollection,
  createImportedTrackTimeLayer,
  importedTrackCasingWidth,
  importedTrackLineWidth,
  satelliteFootprintPaint,
  sentinelRasterPaint,
  type ImportedTrackEndpoint,
  type ImportedTrackOverlaySnapshot,
  type ImportedTrackTimeLabel,
} from '@/presentation/map/mapStyleFactory';
import type { ContourTileGenerator } from '@/presentation/map/ContourTileGenerator';
import { FlashlightLayer } from '@/presentation/map/flashlightLayer';
import {
  keepDrawingInBackground,
  MapVideoRecorder,
  readWhenMapIdle,
  type VideoOverlay,
} from '@/presentation/map/mapCapture';
import {
  clampToDaylight,
  type DaylightWindow,
  daylightFrameInstants,
  daylightWindow,
  localDayBounds,
  sessionStartInstant,
} from '@/presentation/map/sunShadowDaylight';
import {
  isTrackVideoCameraJump,
  trackVideoCameraJump,
  type TrackVideoPlan,
} from '@/presentation/map/trackVideo';
import { instantToZonedWallTime } from '@/domain/time/zonedWallTime';
import {
  type TerrainShadowMetricsSnapshot,
  type TerrainShadowTileAddress,
  type TerrainShadowTileProvider,
  terrainShadowPrefetchBlockFrames,
} from '@/presentation/map/TerrainShadowTileProvider';
import {
  effectiveTerrainLightingTuning,
  sunShadowAtmosphereFromTuning,
  terrainLightingTuningStore,
  type TerrainLightingTuningState,
  terrainShadowShadingFromTuning,
} from '@/presentation/map/terrainLightingTuning';
import {
  terrainShadowPlaybackTileLimit,
  terrainShadowReliefMinZoom,
} from '@/infrastructure/terrainShadow/TerrainShadowProtocol';
import { SunDiskOverlay } from '@/presentation/map/sunDiskOverlay';
import { mapFailureDetails } from '@/presentation/map/mapFailureDetails';
import type {
  MapLayerPreset,
  MapRecoveryState,
  TerrainMode,
} from '@/presentation/map/mapTypes';
import {
  weatherCloudCoverColorScale,
  weatherPrecipitationColorScale,
} from '@/presentation/weather/weatherMapStyle';

interface PlannedLineSection {
  readonly kind: 'routed' | 'direct';
  readonly coordinates: readonly (readonly [number, number])[];
}

/**
 * `numbered` draws route-plan waypoints as numbered circles; `dots` draws every anchor
 * of an edited saved track as one small unlabelled dot, so tracks with many thousands of
 * anchors stay one MultiPoint feature without symbol placement.
 */
export type PlannedLineWaypointStyle = 'numbered' | 'dots';

interface PlannedLineFeatureProperties {
  readonly kind:
    'routed' | 'direct' | 'waypoint' | 'anchor' | 'preview' | 'preview-label';
  readonly number?: string;
  readonly distanceLabel?: string;
}

interface PlannedLineState {
  readonly sections: readonly PlannedLineSection[];
  readonly waypoints: readonly (readonly [number, number])[];
  readonly waypointStyle: PlannedLineWaypointStyle;
  readonly preview: {
    readonly start: readonly [number, number];
    readonly cursor: readonly [number, number];
    readonly distanceLabel: string;
  } | null;
}

/** Map coordinates of the selected track points and the track runs between them. */
export interface TrackPointSelectionGeometry {
  readonly lines: readonly (readonly (readonly [number, number])[])[];
  readonly points: readonly (readonly [number, number])[];
}

/**
 * Click-built lines share one blue rendering: route planning and the map ruler each own
 * an independent source so both can be visible at once without overwriting each other.
 */
const plannedLineStyles = {
  'route-plan': { sourceId: mapSourceIds.routePlan, layerIds: routePlanLayerIds },
  measurement: { sourceId: mapSourceIds.measurement, layerIds: measurementLayerIds },
} as const;

export type PlannedLineOverlay = keyof typeof plannedLineStyles;

const plannedLineOverlays: readonly PlannedLineOverlay[] = [
  'route-plan',
  'measurement',
];

const emptyPlannedLine: PlannedLineState = {
  sections: [],
  waypoints: [],
  waypointStyle: 'numbered',
  preview: null,
};

function plannedWaypointFeatures(
  waypoints: readonly (readonly [number, number])[],
  style: PlannedLineWaypointStyle,
): Feature<Point | MultiPoint, PlannedLineFeatureProperties>[] {
  if (style === 'numbered') {
    return waypoints.map((coordinate, index) => ({
      type: 'Feature',
      properties: { kind: 'waypoint', number: String(index + 1) },
      geometry: { type: 'Point', coordinates: [...coordinate] },
    }));
  }
  if (waypoints.length === 0) return [];
  return [
    {
      type: 'Feature',
      properties: { kind: 'anchor' },
      geometry: {
        type: 'MultiPoint',
        coordinates: waypoints.map((coordinate) => [...coordinate]),
      },
    },
  ];
}

function sameCoordinates(
  left: readonly (readonly [number, number])[],
  right: readonly (readonly [number, number])[],
): boolean {
  return (
    left.length === right.length &&
    left.every((coordinate, index) => {
      const other = right[index];
      return coordinate[0] === other?.[0] && coordinate[1] === other[1];
    })
  );
}

function sameTrackPointSelection(
  left: TrackPointSelectionGeometry | null,
  right: TrackPointSelectionGeometry | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    sameCoordinates(left.points, right.points) &&
    left.lines.length === right.lines.length &&
    left.lines.every((line, index) => sameCoordinates(line, right.lines[index] ?? []))
  );
}

function isValidMapCoordinate([longitude, latitude]: readonly [
  number,
  number,
]): boolean {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    latitude >= -90 &&
    latitude <= 90
  );
}

interface RasterLayerSlot {
  readonly sourceId: string;
  readonly layerId: string;
}

interface MosaicRasterEntry {
  readonly boundsKey: string;
  readonly scene: SatelliteScene;
  readonly sceneKey: string;
  readonly slot: RasterLayerSlot;
}

const rasterSlots = [
  { sourceId: mapSourceIds.sentinelRasterA, layerId: sentinelMapLayerIds.rasterA },
  { sourceId: mapSourceIds.sentinelRasterB, layerId: sentinelMapLayerIds.rasterB },
] as const satisfies readonly RasterLayerSlot[];

const satelliteBasemapSourceIds = [
  mapSourceIds.satelliteBasemap,
  mapSourceIds.bingSatelliteBasemap,
  mapSourceIds.esriSatelliteBasemap,
  naprOrthophotoSourceIds.national2016To2017,
  naprOrthophotoSourceIds.westernGeorgia2020,
  naprOrthophotoSourceIds.kutaisi2020,
  naprOrthophotoSourceIds.racha2025,
  sovietTopographicSourceIds.nationwide25k,
  sovietTopographicSourceIds.detailed10k,
] as const;

const staticSatelliteLayerIds = [
  'google-satellite',
  'bing-satellite',
  'esri-satellite',
  'napr-orthophoto',
  'soviet-topographic',
] as const satisfies readonly LogicalMapLayerId[];

type StaticSatelliteLayerId = (typeof staticSatelliteLayerIds)[number];

const staticSatelliteReadinessSourceIdsByLayer: Readonly<
  Record<StaticSatelliteLayerId, readonly string[]>
> = {
  'google-satellite': [mapSourceIds.satelliteBasemap],
  'bing-satellite': [mapSourceIds.bingSatelliteBasemap],
  'esri-satellite': [mapSourceIds.esriSatelliteBasemap],
  'napr-orthophoto': Object.values(naprOrthophotoSourceIds),
  'soviet-topographic': [sovietTopographicSourceIds.nationwide25k],
};

function isStaticSatelliteLayerId(
  layerId: LogicalMapLayerId,
): layerId is StaticSatelliteLayerId {
  return staticSatelliteLayerIds.includes(layerId as StaticSatelliteLayerId);
}

function isSatelliteBasemapSourceId(
  sourceId: string,
): sourceId is (typeof satelliteBasemapSourceIds)[number] {
  return satelliteBasemapSourceIds.includes(
    sourceId as (typeof satelliteBasemapSourceIds)[number],
  );
}

/**
 * Fill and line layers take the OSM overlay opacity as layer opacity, multiplied by the
 * mode's layer opacity, so overlapping features of one layer (road junctions, nested
 * reserves) do not darken where alpha would accumulate. MapLibre draws each such layer
 * through an offscreen pass, which it skips at layer opacity 1. Symbols and circles have
 * no layer opacity.
 */
const openStreetMapOpacityProperties = {
  [mapLayerIds.landcover]: ['fill-layer-opacity'],
  [mapLayerIds.glacierAreas]: ['fill-layer-opacity'],
  [mapLayerIds.landcoverDetails]: ['fill-layer-opacity'],
  [mapLayerIds.skiForests]: ['fill-layer-opacity'],
  [mapLayerIds.landcoverPatterns]: ['fill-layer-opacity'],
  [mapLayerIds.landcoverPatternDetails]: ['fill-layer-opacity'],
  [mapLayerIds.skiForestPatterns]: ['fill-layer-opacity'],
  [mapLayerIds.cemeteries]: ['fill-layer-opacity'],
  [mapLayerIds.landuse]: ['fill-layer-opacity'],
  [mapLayerIds.brownfieldAreas]: ['fill-layer-opacity'],
  [mapLayerIds.buildings]: ['fill-layer-opacity'],
  [mapLayerIds.water]: ['fill-layer-opacity'],
  [mapLayerIds.waterOutlines]: ['line-layer-opacity'],
  [mapLayerIds.intermittentWaterOutlines]: ['line-layer-opacity'],
  [mapLayerIds.protectedAreas]: ['fill-layer-opacity'],
  [mapLayerIds.protectedAreaOutlines]: ['line-layer-opacity'],
  [mapLayerIds.waterways]: ['line-layer-opacity'],
  [mapLayerIds.intermittentWaterways]: ['line-layer-opacity'],
  [mapLayerIds.ridges]: ['line-layer-opacity'],
  [mapLayerIds.cliffs]: ['line-layer-opacity'],
  [mapLayerIds.boundaries]: ['line-layer-opacity'],
  [mapLayerIds.countryBorders]: ['line-layer-opacity'],
  [mapLayerIds.disputedBorders]: ['line-layer-opacity'],
  [mapLayerIds.restrictedAreas]: ['line-layer-opacity'],
  [mapLayerIds.hikingPaths]: ['line-layer-opacity'],
  [mapLayerIds.hikingPathDetails]: ['line-layer-opacity'],
  [mapLayerIds.hikingBridleways]: ['line-layer-opacity'],
  [mapLayerIds.hikingSteps]: ['line-layer-opacity'],
  [mapLayerIds.aerialways]: ['line-layer-opacity'],
  [mapLayerIds.zipLines]: ['line-layer-opacity'],
  [mapLayerIds.fords]: ['icon-opacity'],
  [mapLayerIds.roadCasings]: ['line-layer-opacity'],
  [mapLayerIds.roads]: ['line-layer-opacity'],
  [mapLayerIds.roadLabels]: ['text-opacity'],
  [mapLayerIds.hikingPathLabels]: ['text-opacity'],
  [mapLayerIds.aerialwayLabels]: ['text-opacity'],
  [mapLayerIds.skiLiftStations]: ['icon-opacity'],
  [mapLayerIds.skiPois]: ['icon-opacity'],
  [mapLayerIds.riverLabels]: ['text-opacity'],
  [mapLayerIds.ridgeLabels]: ['text-opacity'],
  [mapLayerIds.protectedAreaLabels]: ['text-opacity'],
  [mapLayerIds.hikingPois]: ['icon-opacity'],
  [mapLayerIds.waterPoints]: ['icon-opacity', 'text-opacity'],
  [mapLayerIds.caves]: ['icon-opacity', 'text-opacity'],
  [mapLayerIds.hikingPoiLabels]: ['text-opacity'],
  [mapLayerIds.peaks]: ['circle-opacity', 'circle-stroke-opacity'],
  [mapLayerIds.mountainPasses]: ['icon-opacity'],
  [mapLayerIds.peakLabels]: ['text-opacity'],
  [mapLayerIds.waterLabels]: ['text-opacity'],
  [mapLayerIds.placeLabels]: ['text-opacity'],
  [terrainOverlayLayerIds.contourMinor]: ['line-layer-opacity'],
  [terrainOverlayLayerIds.contourIndex]: ['line-layer-opacity'],
  [terrainOverlayLayerIds.contourLabels]: ['text-opacity'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

type MapVisualModePaintProperty = (typeof mapVisualModePaintPropertyNames)[number];

/**
 * Paint the OSM overlay opacity writes in a visual mode: over imagery it scales each
 * reference layer's mode opacity (layer opacity for fills and lines, per-feature opacity
 * for symbols and circles). On the vector map every layer keeps its mode opacity.
 */
export function openStreetMapOpacityPaint(
  mode: MapVisualMode,
  opacity: number,
): MapVisualModePaint {
  const modePaint: MapVisualModePaint = mapVisualModePaint[mode];
  const effectiveOpacity = mode === 'satellite' ? opacity : 1;
  const paint: Record<string, Partial<Record<MapVisualModePaintProperty, number>>> = {};
  for (const [layerId, properties] of Object.entries(openStreetMapOpacityProperties)) {
    const layerPaint: Partial<Record<MapVisualModePaintProperty, number>> = {};
    for (const property of properties) {
      const baseOpacity = modePaint[layerId]?.[property];
      layerPaint[property] =
        effectiveOpacity * (typeof baseOpacity === 'number' ? baseOpacity : 1);
    }
    paint[layerId] = layerPaint;
  }
  return paint;
}

const maximumRasterRecoveryAttempts = 3;
const rasterRecoveryBaseDelayMs = 1_000;
const rasterSourceStabilityMs = 2_000;
type RasterSourceReadiness = 'stable' | 'loaded';
const canceledDirectSourceErrorWindowMs = 5_000;
const terrainQueuePublishIntervalMs = 250;
// Quick pans load a few DEM tiles from cache; only sustained loading reaches the status.
const terrainDemLoadingIndicatorDelayMs = 300;
/** Tile shading from a lighting tuning edit waits this long for further edits. */
const lightingTuningTileDelayMs = 200;

/** Shadow tiles are keyed by whole minutes, so finer instant changes redraw nothing. */
function quantizeSunShadowInstant(instantMs: number): number {
  return Math.floor(instantMs / 60_000) * 60_000;
}

/**
 * The sun layer draws relief for the real sun, so the fixed-light hillshade is excluded
 * through its zoom range while it draws. Visibility preferences, weather suppression,
 * and their many writers stay untouched.
 */
const sunHiddenReliefMinZoom = 24;
/**
 * Day playback frames: as many as sun instants 10 minutes apart would give, but whole
 * minutes around sunrise and sunset and up to three average steps apart at midday
 * (`daylightFrameInstants`); each shows for 150 ms (~6.7 fps). Views with more tiles than
 * that density fits into `terrainShadowPlaybackTileLimit` take a longer average step.
 */
const sunShadowPlaybackAverageStepMinutes = 10;
/** Fewer lit frames than this would no longer read as an animated day. */
const sunShadowPlaybackMinimumLitFrames = 24;
const sunShadowPlaybackFrameMs = 150;
/**
 * Distinct sun minutes after the shown one whose shadows a video recording computes
 * ahead; with the tiles in view, their masks fit the worker's transient cache.
 */
const recordingLookaheadMinutes = 2;
/**
 * Frames this close to sunrise or sunset at the center still cache masks somewhere in
 * view: tiles differ by minutes, and the worker's night test waits until civil twilight
 * has ended plus a 1° margin (the Sun about 7° below the horizon), roughly 40 minutes in
 * Georgia.
 */
const sunShadowLitFrameSlackMs = 45 * 60_000;
/**
 * Playback may start before its prefetch ends; the estimated remaining computation is
 * stretched by this factor so a slower stretch rarely makes the animation wait.
 */
const sunShadowPlaybackEstimateMargin = 1.25;

/**
 * Whether an animation starting now at frame 0, one frame per `sunShadowPlaybackFrameMs`,
 * reaches every frame only after the prefetch cached it. A prefetch block's frames become
 * ready together with its last tile, so each block must be done by its first unready
 * frame's turn. Blocks cost their lit frames times `msPerLitFrame`; frames dark at the
 * center cost nothing. Without a measured rate only frames without lit work may wait.
 */
function sunShadowPlaybackCanStart(
  litFrames: readonly boolean[],
  readyFrames: number,
  msPerLitFrame: number | null,
): boolean {
  if (readyFrames === 0) return false;
  let pendingLitFrames = 0;
  for (let frame = readyFrames; frame < litFrames.length; frame += 1) {
    if (litFrames[frame] === true) pendingLitFrames += 1;
    const blockEnds =
      (frame + 1) % terrainShadowPrefetchBlockFrames === 0 ||
      frame === litFrames.length - 1;
    if (!blockEnds || pendingLitFrames === 0) continue;
    if (msPerLitFrame === null) return false;
    const firstUnreadyFrame = Math.max(
      readyFrames,
      frame - (frame % terrainShadowPrefetchBlockFrames),
    );
    if (
      pendingLitFrames * msPerLitFrame * sunShadowPlaybackEstimateMargin >
      firstUnreadyFrame * sunShadowPlaybackFrameMs
    ) {
      return false;
    }
  }
  return true;
}

type MapLayerCommandResult<Problem> =
  | { readonly status: 'success' }
  | { readonly status: 'failed'; readonly problem: Problem };

type MapLayerVisibilityResult = MapLayerCommandResult<MapLayerProblem>;

/** Slider drags apply `live` paint only; the released value is persisted as `commit`. */
type OpacityChange = 'live' | 'commit';

type SatelliteImageryCommandResult =
  | { readonly status: 'success' }
  | { readonly status: 'cancelled' }
  | { readonly status: 'failed'; readonly problem: SatelliteImageryProblem };

type TerrainOverlayCommandResult = MapLayerCommandResult<TerrainOverlayProblem>;
type WeatherMapCommandResult = MapLayerCommandResult<WeatherMapProblem>;
export interface WeatherMapControllerConfiguration {
  readonly model: 'ecmwf_ifs025';
  readonly metadataUrl: string;
  readonly loadMetadata: (signal: AbortSignal) => Promise<OpenMeteoSpatialMetadata>;
}

const weatherMapProtocolId = 'om';
const weatherCloudOpacity = 1;
const weatherPrecipitationOpacity = 0.76;
const weatherWindOpacity = 0.58;
const weatherMapSourceIds = [
  mapSourceIds.weatherClouds,
  mapSourceIds.weatherPrecipitation,
  mapSourceIds.weatherWind,
] as const;
const orderedWeatherMapLayerIds = [
  weatherMapLayerIds.clouds,
  weatherMapLayerIds.precipitation,
  weatherMapLayerIds.wind,
] as const;
type WeatherMapSourceId = (typeof weatherMapSourceIds)[number];

function isWeatherMapSourceId(sourceId: string): sourceId is WeatherMapSourceId {
  return weatherMapSourceIds.includes(sourceId as WeatherMapSourceId);
}

let weatherMapProtocolConsumers = 0;
interface WeatherMapProtocolModule {
  readonly defaultOmProtocolSettings: OmProtocolSettings;
  readonly omProtocol: typeof runOmProtocol;
  readonly updateCurrentBounds: (bounds: [number, number, number, number]) => void;
}

function loadWeatherMapProtocol(): Promise<WeatherMapProtocolModule> {
  return import('@openmeteo/weather-map-layer');
}
let weatherMapProtocolModulePromise: Promise<WeatherMapProtocolModule> | null = null;
let weatherMapProtocolModule: WeatherMapProtocolModule | null = null;

async function acquireWeatherMapProtocol(): Promise<void> {
  const pendingModule = weatherMapProtocolModulePromise ?? loadWeatherMapProtocol();
  weatherMapProtocolModulePromise = pendingModule;
  let protocolModule: WeatherMapProtocolModule;
  try {
    protocolModule = await pendingModule;
  } catch (error: unknown) {
    if (weatherMapProtocolModulePromise === pendingModule) {
      weatherMapProtocolModulePromise = null;
    }
    throw error;
  }
  weatherMapProtocolModule = protocolModule;
  const { defaultOmProtocolSettings, omProtocol } = protocolModule;
  if (weatherMapProtocolConsumers === 0) {
    const settings = {
      ...defaultOmProtocolSettings,
      maxStatesWithData: 3,
      colorScales: {
        ...defaultOmProtocolSettings.colorScales,
        cloud_cover: weatherCloudCoverColorScale,
        precipitation: weatherPrecipitationColorScale,
      },
    } satisfies typeof defaultOmProtocolSettings;
    const handler: Parameters<typeof addProtocol>[1] = async (
      parameters,
      controller,
    ) => {
      const response = await omProtocol(parameters, controller, settings);
      // Open-Meteo reports cancellation as null; MapLibre 6 requires data or rejection.
      if (response.data === null) {
        throw new DOMException('Weather map request aborted.', 'AbortError');
      }
      return { ...response, data: response.data };
    };
    addProtocol(weatherMapProtocolId, handler);
  }
  weatherMapProtocolConsumers += 1;
}

function releaseWeatherMapProtocol(): void {
  if (weatherMapProtocolConsumers === 0) return;
  weatherMapProtocolConsumers -= 1;
  if (weatherMapProtocolConsumers === 0) removeProtocol(weatherMapProtocolId);
}

export interface ImportedTrackHighlightSegment {
  readonly coordinates: readonly (readonly [number, number])[];
  readonly color: string;
}

/** Serializable inputs for comparison panes, read once per pane style. */
export interface SatelliteComparisonOverlays {
  readonly importedTrack: ImportedTrackOverlaySnapshot;
  readonly terrain: TerrainOverlaySnapshot;
}

/** The Sentinel imagery a track video window applies: one scene or one date's mosaic. */
export type TrackVideoSentinelImagery =
  | { readonly kind: 'scene'; readonly scene: SatelliteScene }
  | {
      readonly kind: 'mosaic';
      readonly scenes: readonly SatelliteScene[];
      readonly viewport: SatelliteSearchViewport;
      readonly selectedDate: string;
    };

/**
 * What the main map draws, as structured-cloneable data for a track video window. The
 * weather map and the pointer-driven overlays (trace point, point selection, climb focus,
 * planned lines, route-search trace) are left out; `sentinel` is null while the imagery
 * is hidden.
 */
export interface TrackVideoMapContent {
  readonly visibility: Readonly<Record<LogicalMapLayerId, boolean>>;
  readonly openStreetMapOpacity: number;
  readonly importedTrackOpacity: number;
  readonly importedTrackGeometry: MultiLineString;
  readonly importedTrackEndpoints: readonly ImportedTrackEndpoint[];
  readonly importedTrackTimeLabels: readonly ImportedTrackTimeLabel[];
  readonly importedTrackHighlightSegments: readonly ImportedTrackHighlightSegment[];
  readonly savedMarkers: readonly SavedMarker[];
  readonly trackMarkers: readonly TrackMapMarker[];
  readonly borderZones: {
    readonly track: BorderZoneCollection | null;
    readonly viewport: BorderZoneCollection | null;
  };
  readonly sentinel: TrackVideoSentinelImagery | null;
}

function copyImportedTrackHighlightSegments(
  segments: readonly ImportedTrackHighlightSegment[] | null,
): readonly ImportedTrackHighlightSegment[] {
  return (
    segments?.flatMap((segment) =>
      segment.coordinates.length < 2
        ? []
        : [
            {
              color: segment.color,
              coordinates: segment.coordinates.map(([longitude, latitude]) => [
                longitude,
                latitude,
              ]),
            },
          ],
    ) ?? []
  );
}

const logicalNativeLayerGroups: Readonly<
  Record<
    Exclude<LogicalMapLayerId, 'satellite-imagery' | 'scene-footprint'>,
    readonly string[]
  >
> = {
  'google-satellite': [satelliteBasemapLayerIds.imagery],
  'bing-satellite': [satelliteBasemapLayerIds.bing],
  'esri-satellite': [satelliteBasemapLayerIds.esri],
  'napr-orthophoto': [
    naprOrthophotoLayerIds.national2016To2017,
    naprOrthophotoLayerIds.westernGeorgia2020,
    naprOrthophotoLayerIds.kutaisi2020,
    naprOrthophotoLayerIds.racha2025,
  ],
  'soviet-topographic': [
    sovietTopographicLayerIds.nationwide25k,
    sovietTopographicLayerIds.detailed10k,
  ],
  'terrain-relief': [terrainOverlayLayerIds.reliefShade],
  'elevation-isolines': [
    terrainOverlayLayerIds.contourMinor,
    terrainOverlayLayerIds.contourIndex,
    terrainOverlayLayerIds.contourLabels,
  ],
  'natural-features': [
    mapLayerIds.landcover,
    mapLayerIds.glacierAreas,
    mapLayerIds.landcoverDetails,
    // Ski-mode forests also follow Natural features: both groups must be shown.
    mapLayerIds.skiForests,
    mapLayerIds.waterways,
    mapLayerIds.intermittentWaterways,
    mapLayerIds.ridges,
    mapLayerIds.cliffs,
    mapLayerIds.water,
    mapLayerIds.waterOutlines,
    mapLayerIds.intermittentWaterOutlines,
    mapLayerIds.waterPoints,
    mapLayerIds.caves,
    mapLayerIds.riverLabels,
    mapLayerIds.waterLabels,
    mapLayerIds.ridgeLabels,
  ],
  // GOST area signs: forest, swamp, scrub, plantation, scree, and cemetery patterns, plus
  // the protected-area NR sign, which therefore also needs Protected areas on.
  'natural-feature-patterns': [
    mapLayerIds.landcoverPatterns,
    mapLayerIds.landcoverPatternDetails,
    // Ski-mode tree signs follow Area patterns (and its 2D/3D choice) as well.
    mapLayerIds.skiForestPatterns,
    mapLayerIds.cemeteries,
    mapLayerIds.protectedAreas,
  ],
  'restricted-areas': [mapLayerIds.restrictedAreas],
  'protected-areas': [
    mapLayerIds.protectedAreas,
    mapLayerIds.protectedAreaOutlines,
    mapLayerIds.protectedAreaLabels,
  ],
  'detail-context': [mapLayerIds.brownfieldAreas, mapLayerIds.buildings],
  'hiking-paths': [
    mapLayerIds.hikingPaths,
    mapLayerIds.hikingPathDetails,
    mapLayerIds.hikingBridleways,
    mapLayerIds.hikingSteps,
    mapLayerIds.fords,
  ],
  roads: [
    mapLayerIds.roadCasings,
    mapLayerIds.roads,
    mapLayerIds.aerialways,
    mapLayerIds.zipLines,
    mapLayerIds.roadLabels,
    mapLayerIds.hikingPathLabels,
    mapLayerIds.aerialwayLabels,
  ],
  'places-and-pois': [
    mapLayerIds.hikingPois,
    mapLayerIds.hikingPoiLabels,
    mapLayerIds.peaks,
    mapLayerIds.mountainPasses,
    mapLayerIds.peakLabels,
    mapLayerIds.placeLabels,
  ],
  'imported-tracks': [
    importedTrackLayerIds.casing,
    importedTrackLayerIds.line,
    importedTrackLayerIds.focusCasingA,
    importedTrackLayerIds.focusLineA,
    importedTrackLayerIds.focusCasingB,
    importedTrackLayerIds.focusLineB,
    importedTrackLayerIds.endpoints,
    importedTrackLayerIds.hourTimes,
    importedTrackLayerIds.endpointTimes,
    importedTrackLayerIds.trace,
  ],
  'track-elevation-gradient': [
    importedTrackLayerIds.highlight,
    importedTrackLayerIds.focusHighlightA,
    importedTrackLayerIds.focusHighlightB,
  ],
  'ski-runs': [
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
  ],
};

/**
 * Ski mode replaces hiking paths and vegetation with pistes and always shows lifts. It
 * only masks native layers: the saved choices of the other groups stay untouched and
 * apply again when ski mode is turned off.
 */
const skiModeHiddenLayerIds: ReadonlySet<string> = new Set([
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
]);
const skiModeShownLayerIds: ReadonlySet<string> = new Set([
  mapLayerIds.aerialways,
  mapLayerIds.aerialwayLabels,
]);

/** Sub-layers draw only while their parent layer is visible as well. */
const logicalSubLayers = [
  { id: 'track-elevation-gradient', parent: 'imported-tracks' },
  { id: 'natural-feature-patterns', parent: 'natural-features' },
] as const satisfies readonly {
  readonly id: LogicalMapLayerId;
  readonly parent: LogicalMapLayerId;
}[];

function logicalLayerVisible(
  layerId: LogicalMapLayerId,
  visibility: Readonly<Record<LogicalMapLayerId, boolean>>,
): boolean {
  const parent = logicalSubLayers.find((subLayer) => subLayer.id === layerId)?.parent;
  return visibility[layerId] && (parent === undefined || visibility[parent]);
}

/** Logical layers whose native layers are fixed style layers, in application order. */
const baseLogicalLayerIds = [
  'google-satellite',
  'bing-satellite',
  'esri-satellite',
  'napr-orthophoto',
  'soviet-topographic',
  'terrain-relief',
  'elevation-isolines',
  'natural-features',
  'natural-feature-patterns',
  'restricted-areas',
  'protected-areas',
  'detail-context',
  'hiking-paths',
  'roads',
  'places-and-pois',
  'imported-tracks',
  'track-elevation-gradient',
  'ski-runs',
] as const satisfies readonly (keyof typeof logicalNativeLayerGroups)[];

/**
 * A native layer listed in several logical groups draws only while all of them do; ski
 * mode overrides that for the layers it replaces or always shows.
 */
function nativeLayerVisible(
  nativeId: string,
  visibility: Readonly<Record<LogicalMapLayerId, boolean>>,
): boolean {
  if (visibility['ski-runs']) {
    if (skiModeHiddenLayerIds.has(nativeId)) return false;
    if (skiModeShownLayerIds.has(nativeId)) return true;
  }
  return baseLogicalLayerIds.every(
    (layerId) =>
      !logicalNativeLayerGroups[layerId].includes(nativeId) ||
      logicalLayerVisible(layerId, visibility),
  );
}

/** Visibility of every fixed base-style native layer under the logical layer choices. */
export function baseNativeLayerVisibility(
  visibility: Readonly<Record<LogicalMapLayerId, boolean>>,
): ReadonlyMap<string, boolean> {
  const nativeVisibility = new Map<string, boolean>();
  for (const layerId of baseLogicalLayerIds) {
    for (const nativeId of logicalNativeLayerGroups[layerId]) {
      nativeVisibility.set(nativeId, nativeLayerVisible(nativeId, visibility));
    }
  }
  return nativeVisibility;
}

/** Opacity multiplier for the track outside a focused climb or descent. */
const importedTrackDimmedOpacityFactor = 0.15;
/**
 * Focus fades write their opacity every animation frame: the style disables paint
 * transitions because 3D terrain textures would freeze a transition at its first frame.
 */
const importedTrackFocusFadeMilliseconds = 300;
/** Two overlays let the next climb or descent fade in while the previous one fades out. */
const importedTrackFocusSlots = [
  {
    source: mapSourceIds.importedTrackFocusA,
    layerIds: [
      importedTrackLayerIds.focusCasingA,
      importedTrackLayerIds.focusLineA,
      importedTrackLayerIds.focusHighlightA,
    ],
  },
  {
    source: mapSourceIds.importedTrackFocusB,
    layerIds: [
      importedTrackLayerIds.focusCasingB,
      importedTrackLayerIds.focusLineB,
      importedTrackLayerIds.focusHighlightB,
    ],
  },
] as const;

type RasterSlot = (typeof rasterSlots)[number];
interface RasterTileCoordinate {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface RasterRecoveryTracker {
  attempts: number;
  timer: ReturnType<typeof setTimeout> | null;
  readonly pendingTiles: Map<string, RasterTileCoordinate>;
  hasUnscopedFailure: boolean;
  lastDetails: ReturnType<typeof mapFailureDetails>;
  scheduledDelayMs: number;
}

interface RasterRecoveryRequest {
  readonly state: MapRecoveryState;
  readonly retryAttempt: number;
  readonly retryDelayMs: number;
}

interface SavedMarkerImageState {
  readonly status: 'pending' | 'ready' | 'failed';
  readonly generation: number;
}

interface MissingSavedMarkerImage extends Pick<SavedMarker, 'iconKey' | 'colorKey'> {
  readonly imageId: string;
}

/** Transient map label data; passage times never become part of stored markers. */
export interface TrackMapMarker extends TrackMarker {
  readonly passageTime?: string;
}

interface RenderedMarker {
  readonly id: string;
  readonly name: string;
  readonly passageTime?: string;
  readonly coordinate: readonly [number, number];
  readonly iconKey: SavedMarker['iconKey'];
  readonly colorKey: SavedMarker['colorKey'];
  readonly kind: 'saved' | 'track';
}

interface SavedMarkerFeatureProperties {
  readonly id: string;
  readonly name: string;
  readonly iconKey: SavedMarker['iconKey'];
  readonly colorKey: SavedMarker['colorKey'];
  readonly kind: RenderedMarker['kind'];
}

function isGeoJsonSource(source: Source): source is GeoJSONSource {
  return 'setData' in source && typeof source.setData === 'function';
}

function sourceIdFromError(event: MapLibreErrorEvent): string | null {
  const value = (event as unknown as { readonly sourceId?: unknown }).sourceId;
  return typeof value === 'string' ? value : null;
}

function requestUrlFromError(event: MapLibreErrorEvent): string | null {
  const value = (event.error as unknown as { readonly url?: unknown }).url;
  return typeof value === 'string' ? value : null;
}

function requestMatchesTileTemplate(requestUrl: string, template: string): boolean {
  const placeholderIndex = template.indexOf('{');
  const staticPrefix =
    placeholderIndex === -1 ? template : template.slice(0, placeholderIndex);
  if (!requestUrl.startsWith(staticPrefix)) return false;

  const templateQueryIndex = template.indexOf('?');
  if (templateQueryIndex === -1) return true;
  const requestQueryIndex = requestUrl.indexOf('?');
  return (
    requestQueryIndex !== -1 &&
    requestUrl.slice(requestQueryIndex) === template.slice(templateQueryIndex)
  );
}

function tileCoordinateFromEvent(event: unknown): RasterTileCoordinate | null {
  const canonical =
    (
      event as {
        readonly coord?: { readonly canonical?: RasterTileCoordinate };
        readonly tile?: {
          readonly tileID?: {
            readonly canonical?: {
              readonly x?: unknown;
              readonly y?: unknown;
              readonly z?: unknown;
            };
          };
        };
      }
    ).tile?.tileID?.canonical ??
    (event as { readonly coord?: { readonly canonical?: RasterTileCoordinate } }).coord
      ?.canonical;
  if (
    canonical === undefined ||
    !Number.isInteger(canonical.x) ||
    !Number.isInteger(canonical.y) ||
    !Number.isInteger(canonical.z)
  ) {
    return null;
  }
  return {
    x: canonical.x as number,
    y: canonical.y as number,
    z: canonical.z as number,
  };
}

function applicationOriginCacheKey(): string {
  const origin = `${window.location.protocol}-${window.location.host}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 120);
  return origin === '' ? 'unknown-origin' : origin;
}

function isCanceledMapRequest(event: MapLibreErrorEvent): boolean {
  const errorName = (event.error as unknown as { readonly name?: unknown }).name;
  return (
    errorName === 'AbortError' ||
    /\b(?:abort(?:ed)?|cancel(?:ed|led)|superseded)\b/iu.test(event.error.message)
  );
}
function isAborted(signal: AbortSignal, error: unknown): boolean {
  return signal.aborted || error instanceof DOMException;
}

/**
 * Whether `auto` rendering should move a map's only Sentinel raster to direct rendering:
 * a 429 or response-less failure of that source's tiles. Chromium can omit the source ID
 * for cross-origin failures, so a source-less error counts unless its URL is another
 * template's.
 */
export function isSentinelDirectFallbackError(
  event: MapLibreErrorEvent,
  sourceId: string,
  tileUrl: string,
): boolean {
  const reportedSourceId = sourceIdFromError(event);
  if (reportedSourceId !== null && reportedSourceId !== sourceId) return false;
  const requestUrl = requestUrlFromError(event);
  if (
    reportedSourceId === null &&
    requestUrl !== null &&
    !requestMatchesTileTemplate(requestUrl, tileUrl)
  ) {
    return false;
  }
  const { reason } = mapFailureDetails(event);
  return reason === 'rate-limit' || reason === 'no-response';
}

type SentinelRasterProblem = Extract<
  SatelliteImageryProblem,
  { code: 'tile-failed' | 'unsupported-asset' }
>;

class SentinelRasterLoadError extends Error {
  public constructor(public readonly problem: SentinelRasterProblem) {
    super(`Sentinel raster failed: ${problem.code}`);
    this.name = 'SentinelRasterLoadError';
  }
}

type SceneApplyProblem = Extract<
  SatelliteImageryProblem,
  {
    code: 'map-not-ready' | 'unsupported-asset' | 'scene-render-failed' | 'tile-failed';
  }
>;

/** English text for the `satellite.imagery.apply-failed` diagnostic event. */
function describeSceneApplyProblem(problem: SceneApplyProblem): string {
  if (problem.code === 'map-not-ready') return 'The map is not ready yet.';
  if (problem.code === 'unsupported-asset') {
    return 'This scene has no supported true-color asset.';
  }
  if (problem.code === 'scene-render-failed') {
    return 'The true-color image could not be rendered. The vector basemap remains available.';
  }
  const status =
    problem.httpStatus === null ? '' : ` (HTTP ${String(problem.httpStatus)})`;
  switch (problem.reason) {
    case 'no-response':
      return 'The imagery tile request received no HTTP response (network, CORS, or provider connection failure). The current map remains usable; retry the scene.';
    case 'network':
      return 'The imagery tile request failed because of a network connection error. The current map remains usable; retry the scene.';
    case 'rate-limit':
      return `The imagery renderer is rate-limiting requests${status}. The current map remains usable; wait briefly, then retry.`;
    case 'timeout':
      return `The imagery renderer did not finish in time${status}. The current map remains usable; retry the scene.`;
    case 'http-server':
      return `The imagery renderer is temporarily unavailable${status}. The current map remains usable; retry shortly.`;
    case 'http-client':
      if (problem.httpStatus === 400 || problem.httpStatus === 422) {
        return `The imagery renderer rejected these stretch values${status}. Reset the imagery stretch or try less extreme values.`;
      }
      return `The imagery renderer rejected the tile request${status}. The current map remains usable; review the provider configuration.`;
    case 'unknown':
      return 'The imagery renderer did not return a usable tile. The current map remains usable; retry or reset the imagery stretch.';
  }
}

export interface SatelliteSceneRasterTiles {
  readonly tileUrl: string;
  readonly directTileUrl: string;
  readonly renderingMode: SatelliteRenderingMode;
  readonly tileSize: number;
  readonly minzoom: number;
  readonly maxzoom: number;
  readonly attribution: string;
}

/**
 * Owns logical visibility plus the replaceable Sentinel raster/footprint sources on the
 * long-lived native map. Provider URLs stay inside this adapter and never enter state.
 */
export class MapLibreLayerController {
  #map: MapLibreMap | null = null;
  #activeSlot: RasterSlot | null = null;
  #appliedScene: SatelliteScene | null = null;
  #selectedScene: SatelliteScene | null = null;
  #stagingScene: SatelliteScene | null = null;
  #persistedStateRestore: Promise<void> | null = null;
  readonly #mosaicEntries = new Map<string, MosaicRasterEntry>();
  readonly #stagingMosaicEntries = new Map<string, MosaicRasterEntry>();
  readonly #pendingMosaicSourceIds = new Set<string>();
  #mosaicApplicationScenes: readonly SatelliteScene[] | null = null;
  #mosaicApplyController: AbortController | null = null;
  #mosaicSelectedDate: string | null = null;
  #mosaicViewport: SatelliteSearchViewport | null = null;
  #mosaicIdSequence = 0;
  #mosaicSequence = 0;
  #activeApplyController: AbortController | null = null;
  #applySequence = 0;
  #renderingTuning: SatelliteRenderingTuning = defaultSatelliteRenderingTuning;
  #satelliteRenderingMode: SatelliteRenderingMode = defaultSatelliteRenderingMode;
  #terrainOverlayPreferences: TerrainOverlayPreferences =
    defaultTerrainOverlayPreferences;
  #contourFailureReported = false;
  #appliedContourTileUrl: string | null = null;
  /** Relief shading style: sun shadows rather than the hillshade. */
  #sunShadowEnabled = true;
  #sunShadowNoticePending = false;
  #sunShadowStartTime: SunShadowStartTime = defaultSunShadowStartTime;
  /** Shadow instant in epoch milliseconds, quantized to whole minutes. */
  #sunShadowInstantMs = quantizeSunShadowInstant(Date.now());
  #appliedSunShadowTileUrl: string | null = null;
  /**
   * True while a newer minute waits for the shadow source to finish loading the applied
   * one; the source's next loaded `sourcedata` applies the latest minute.
   */
  #sunShadowTilesDeferred = false;
  /** From the last `setSunShadow`: apply each minute at once even while one still loads. */
  #sunShadowDrawEveryStep = false;
  /** Present from Play until stop; aborting it cancels the day prefetch. */
  #sunShadowPlaybackAbort: AbortController | null = null;
  /**
   * The playback controller of a recording in progress: only while it is still the
   * playback do shadow tiles take `recording` quality and skip the worker's shared cache.
   */
  #sunShadowRecording: AbortController | null = null;
  /** Counts `setSunShadow` calls, so a recording can tell a chosen time from a clamp. */
  #sunShadowChoices = 0;
  #sunShadowPlaybackTimer: ReturnType<typeof setTimeout> | null = null;
  #sunShadowPlaybackFrames: readonly number[] = [];
  #sunShadowPlaybackIndex = 0;
  /** True until the session's start instant was moved to the map center's start time. */
  #sunShadowInstantIsSessionStart = true;
  /** A `setSunShadow` instant replaced the session start for the rest of the session. */
  #sunShadowInstantChosen = false;
  /** Sun disk over the 3D map while shadows draw; present while a map is attached. */
  #sunDisk: SunDiskOverlay | null = null;
  #stopContourLabelWatch: (() => void) | null = null;
  readonly #releaseSunShadowAvailability: () => void;
  readonly #releaseLightingTuning: () => void;
  /** Debounces tile shading from lighting tuning edits; see `handleLightingTuning`. */
  #lightingTuningTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  #appliedVisualMode: MapVisualMode | null = null;
  readonly #satelliteBasemapSources = new Map<string, Source>();
  readonly #readySatelliteBasemapSourceIds = new Set<string>();
  readonly #readyWeatherMapSourceIds = new Set<string>();
  #weatherSuppressedTerrainVisibility: {
    readonly 'terrain-relief': boolean;
    readonly 'elevation-isolines': boolean;
  } | null = null;
  /**
   * Area patterns keep one choice per 2D/3D mode; the store's visibility holds the
   * current mode's choice and persistence stores both. The mode follows the native
   * terrain, so patterns change together with the draped textures.
   */
  #terrainMode: TerrainMode = 'flat';
  #naturalFeaturePatternsByMode: Record<TerrainMode, boolean> = {
    flat: true,
    terrain: false,
  };
  readonly #weatherMapLayerAnchors = new Map<string, unknown>();
  #appliedWeatherMapOpacity: number | null = null;
  readonly #visualModeLayerAnchors = new Map<string, unknown>();
  readonly #releaseTerrainComputeStatus: () => void;
  readonly #releaseTerrainComputeQueue: () => void;
  #terrainQueuePublishTimer: ReturnType<typeof setTimeout> | null = null;
  #terrainDemLoadingTimer: ReturnType<typeof setTimeout> | null = null;
  #pendingTerrainQueue: TerrainComputeQueueState | null = null;
  #appliedOpenStreetMapOpacity: number | null = null;
  #importedTrackGeometry: MultiLineString = {
    type: 'MultiLineString',
    coordinates: [],
  };
  #importedTrackEndpoints: readonly ImportedTrackEndpoint[] = [];
  #importedTrackTimeLabels: readonly ImportedTrackTimeLabel[] = [];
  #importedTrackHighlightSegments: readonly ImportedTrackHighlightSegment[] = [];
  /** Segment, current visibility, and target visibility (0–1) of each focus overlay. */
  readonly #importedTrackFocusSegments: [
    readonly ImportedTrackHighlightSegment[],
    readonly ImportedTrackHighlightSegment[],
  ] = [[], []];
  readonly #importedTrackFocusWeights: [number, number] = [0, 0];
  readonly #importedTrackFocusTargets: [number, number] = [0, 0];
  #importedTrackFocusFrame: number | null = null;
  #importedTrackTraceCoordinate: readonly [number, number] | null = null;
  readonly #plannedLines: Record<PlannedLineOverlay, PlannedLineState> = {
    'route-plan': emptyPlannedLine,
    measurement: emptyPlannedLine,
  };
  #routeSearchTrace: TrailRouteSearchTrace | null = null;
  readonly #borderZones: {
    track: BorderZoneCollection | null;
    viewport: BorderZoneCollection | null;
  } = { track: null, viewport: null };
  #streetViewCoverageVisible = false;
  #trackPointSelection: TrackPointSelectionGeometry | null = null;
  /** Last value written per track layer paint property; a recreated layer is rewritten. */
  readonly #importedTrackPaint = new Map<
    string,
    { readonly layer: unknown; readonly value: number }
  >();
  #savedMarkers: readonly SavedMarker[] = [];
  #trackMarkers: readonly TrackMapMarker[] = [];
  #savedMarkerGeneration = 0;
  readonly #savedMarkerImages = new Map<string, SavedMarkerImageState>();
  readonly #savedMarkerImageIds = new Set<string>();
  // GeoJSON source objects that already hold the controller's current data. Setters drop
  // their entry; a source recreated by a style reload no longer matches and is refilled.
  readonly #currentGeoJsonSources = new Map<string, Source>();
  readonly #openStreetMapOpacityLayerAnchors = new Map<string, unknown>();
  readonly #rasterRecoveries = new Map<string, RasterRecoveryTracker>();
  readonly #directFallbackUrls = new Map<string, string>();
  readonly #rasterTileUrls = new Map<string, string>();
  readonly #staleRendererTileUrls = new Map<string, string>();
  readonly #directFallbackHandledEvents = new WeakSet<object>();
  readonly #directFallbackSources = new Set<string>();
  readonly #pendingDirectFallbacks = new Set<string>();
  readonly #waitingForRasterData = new Set<string>();
  #progressiveRasterSourceId: string | null = null;
  #stagingSourceId: string | null = null;
  #weatherProtocolRegistration: Promise<void> | null = null;
  #disposed = false;
  #expectedRasterCancellationUntil = 0;
  #weatherMetadataController: AbortController | null = null;
  #weatherProtocolRegistered = false;

  public constructor(
    private readonly renderer: MapProviderConfiguration['satellite']['renderer'],
    private readonly terrain: MapProviderConfiguration['terrain'],
    private readonly contourTiles: ContourTileGenerator,
    private readonly sunShadowTiles: TerrainShadowTileProvider,
    private readonly satelliteCogTiles: SatelliteCogTileProvider,
    private readonly logger: DiagnosticLogger,
    private readonly idGenerator: IdGenerator,
    private readonly diagnostics: SentinelQueryDiagnostics,
    private readonly preferences: MapLayerPreferencesRepository,
    private readonly weatherMap?: WeatherMapControllerConfiguration,
  ) {
    mapLayerStore.setState({
      terrainComputeStatus: contourTiles.getStatus(),
      terrainComputeQueue: contourTiles.getQueueState(),
    });
    this.#releaseTerrainComputeStatus = contourTiles.subscribeStatus((status) => {
      mapLayerStore.setState({ terrainComputeStatus: status });
    });
    // Queue state is UI-only and changes per contour tile; publishing it at most once
    // per interval keeps store subscribers from re-rendering on every tile during a drag.
    this.#releaseTerrainComputeQueue = contourTiles.subscribeQueueState((state) => {
      if (this.#terrainQueuePublishTimer !== null) {
        this.#pendingTerrainQueue = state;
        return;
      }
      mapLayerStore.setState({ terrainComputeQueue: state });
      this.#terrainQueuePublishTimer = setTimeout(
        this.publishPendingTerrainQueue,
        terrainQueuePublishIntervalMs,
      );
    });
    mapLayerStore.setState({
      sunShadow: {
        enabled: this.#sunShadowEnabled,
        instantMs: this.#sunShadowInstantMs,
        availability: sunShadowTiles.getAvailability(),
        playback: { status: 'idle' },
        noticePending: this.#sunShadowNoticePending,
        startTime: this.#sunShadowStartTime,
      },
    });
    this.#releaseSunShadowAvailability = sunShadowTiles.subscribeAvailability(
      (availability) => {
        mapLayerStore.setState({
          sunShadow: { ...mapLayerStore.getState().sunShadow, availability },
        });
        if (availability === 'unavailable' && this.#sunShadowPlaybackAbort !== null) {
          this.stopSunShadowPlayback();
          this.publishSunShadowPlayback({ status: 'failed' });
        }
        if (this.#map !== null) this.reconcileTerrainOverlays();
      },
    );
    this.sunShadowTiles.setShading(
      terrainShadowShadingFromTuning(
        effectiveTerrainLightingTuning(terrainLightingTuningStore.getState()),
      ),
    );
    this.#releaseLightingTuning = terrainLightingTuningStore.subscribe(
      this.handleLightingTuning,
    );
  }

  /**
   * Applies the lighting tuning panel: shadow opacity and sky at once, tile shading after
   * `lightingTuningTileDelayMs` without further edits, and the Before/After toggle at once.
   * Unchanged shading keeps the tile URL, so sky and opacity edits request no tiles. New
   * shade-pass lighting stops day playback and recording, whose frames were computed with
   * the previous lighting; palette edits only recolor cached masks and keep them running.
   */
  private readonly handleLightingTuning = (
    state: TerrainLightingTuningState,
    previous: TerrainLightingTuningState,
  ): void => {
    const tuning = effectiveTerrainLightingTuning(state);
    const previousTuning = effectiveTerrainLightingTuning(previous);
    if (tuning === previousTuning) return;
    if (
      this.#sunShadowPlaybackAbort !== null &&
      JSON.stringify(terrainShadowShadingFromTuning(tuning).lighting) !==
        JSON.stringify(terrainShadowShadingFromTuning(previousTuning).lighting)
    ) {
      this.stopSunShadowPlayback();
    }
    const map = this.#map;
    if (map?.getLayer(terrainOverlayLayerIds.sunShadow) !== undefined) {
      try {
        map.setPaintProperty(
          terrainOverlayLayerIds.sunShadow,
          'raster-opacity',
          tuning.sunShadowOpacity,
        );
        this.reconcileSunShadowSky(map, true);
      } catch {
        this.logger.log({ level: 'error', name: 'map.sun-shadow.render-failed' });
      }
    }
    clearTimeout(this.#lightingTuningTimer);
    this.#lightingTuningTimer = undefined;
    if (state.showDefaults === previous.showDefaults) {
      this.#lightingTuningTimer = setTimeout(
        this.applyLightingTuningTiles,
        lightingTuningTileDelayMs,
      );
    } else {
      this.applyLightingTuningTiles();
    }
  };

  private readonly applyLightingTuningTiles = (): void => {
    this.#lightingTuningTimer = undefined;
    this.sunShadowTiles.setShading(
      terrainShadowShadingFromTuning(
        effectiveTerrainLightingTuning(terrainLightingTuningStore.getState()),
      ),
    );
    if (this.#map !== null) this.reconcileSunShadow(this.#map);
  };

  private readonly publishPendingTerrainQueue = (): void => {
    this.#terrainQueuePublishTimer = null;
    const state = this.#pendingTerrainQueue;
    if (state === null) return;
    this.#pendingTerrainQueue = null;
    mapLayerStore.setState({ terrainComputeQueue: state });
    this.#terrainQueuePublishTimer = setTimeout(
      this.publishPendingTerrainQueue,
      terrainQueuePublishIntervalMs,
    );
  };

  public attach(map: MapLibreMap): void {
    if (this.#map === map) {
      this.reconcileSatelliteBasemapSource();
      this.reconcileMosaicEntries();
      this.reconcileTerrainOverlays();
      this.applyBaseLayerVisibility();
      this.applyMapVisualMode();
      this.reconcileWeatherMap();
      this.reconcileImportedTrack();
      this.reconcileImportedTrackHighlight();
      this.reconcileImportedTrackTrace();
      this.reconcilePlannedLines();
      this.reconcileBorderZones();
      this.reconcileStreetViewCoverage();
      this.reconcileTrackPointSelection();
      this.reconcileSavedMarkers();
      return;
    }
    if (this.#map !== null) this.removeTerrainDemLoadingListeners(this.#map);
    this.#map?.off('styledata', this.handleStyleData);
    this.#map?.off('sourcedata', this.handleSourceData);
    this.#map?.off('dataloading', this.handleWeatherMapDataLoading);
    this.#stopContourLabelWatch?.();
    this.#map?.setMissingStyleImageResolver(null);
    this.#map = map;
    map.setMissingStyleImageResolver(this.resolveBasemapImage);
    map.on('styledata', this.handleStyleData);
    map.on('movestart', this.handleSunShadowPlaybackMove);
    map.on('rotate', this.handleSunShadowSkyChange);
    this.#sunDisk?.dispose();
    this.#sunDisk = new SunDiskOverlay(map);
    map.on('error', this.handleTerrainOverlayError);
    map.on('sourcedata', this.handleSourceData);
    map.on('dataloading', this.handleWeatherMapDataLoading);
    map.on('sourcedataloading', this.handleTerrainDemSourceEvent);
    map.on('sourcedata', this.handleTerrainDemSourceEvent);
    map.on('sourcedataabort', this.handleTerrainDemSourceEvent);
    map.on('terrain', this.handleTerrainDemStateChange);
    map.on('idle', this.handleTerrainDemStateChange);
    this.#stopContourLabelWatch = watchContourLabelTarget(map);
    this.reconcileSatelliteBasemapSource();
    this.reconcileMosaicEntries();
    this.reconcileTerrainOverlays();
    this.syncTerrainMode();
    this.applyBaseLayerVisibility();
    this.applyMapVisualMode();
    this.reconcileWeatherMap();
    this.reconcileImportedTrack();
    this.reconcileImportedTrackHighlight();
    this.reconcileImportedTrackTrace();
    this.reconcilePlannedLines();
    this.reconcileBorderZones();
    this.reconcileStreetViewCoverage();
    this.reconcileTrackPointSelection();
    this.reconcileSavedMarkers();
  }

  public setTerrainInteractionActive(active: boolean): void {
    this.contourTiles.setInteractionActive(active);
    this.sunShadowTiles.setInteractionActive(active);
    // The settled center may have another sunrise, sunset, or time zone, so the instant
    // is clamped again for it, as the panel does for its displayed time.
    if (!active && this.#map !== null) this.reconcileSunShadow(this.#map);
  }

  /**
   * Chooses sun shadows or the hillshade for relief shading and the shadow instant,
   * quantized to whole minutes. Choosing shadows also shows hidden relief shading, unless
   * the weather map hides terrain, and changing the style answers the sun-shadow notice
   * unless `keepNotice` marks a temporary benchmark change. Only the style persists; an
   * unchanged choice and minute
   * leaves the map untouched. Every call stops day playback first, so user changes always
   * win over the animation. While the previous minute still loads, a new one waits and
   * only the latest is drawn, unless `drawEveryStep` asks MapLibre to render every minute
   * in turn.
   */
  public setSunShadow(value: {
    readonly enabled: boolean;
    readonly instantMs: number;
    readonly drawEveryStep?: boolean;
    readonly keepNotice?: boolean;
  }): void {
    this.stopSunShadowPlayback();
    if (!Number.isFinite(value.instantMs)) return;
    this.#sunShadowChoices += 1;
    if (value.enabled && !mapLayerStore.getState().visibility['terrain-relief']) {
      this.setLayerVisibility('terrain-relief', true);
    }
    const instantMs = quantizeSunShadowInstant(value.instantMs);
    const enabledChanged = this.#sunShadowEnabled !== value.enabled;
    if (!enabledChanged && this.#sunShadowInstantMs === instantMs) return;
    this.#sunShadowDrawEveryStep = value.drawEveryStep === true;
    this.#sunShadowEnabled = value.enabled;
    if (enabledChanged && value.keepNotice !== true)
      this.#sunShadowNoticePending = false;
    // A chosen instant replaces the session start time; toggling the switch keeps it.
    // Until a map resolves the session start, the instant is the reload's clock, so a
    // new one (an open track's hike date) only picks the day the start time applies to.
    if (
      instantMs !== this.#sunShadowInstantMs &&
      !this.#sunShadowInstantIsSessionStart
    ) {
      this.#sunShadowInstantChosen = true;
    }
    this.#sunShadowInstantMs = instantMs;
    mapLayerStore.setState({
      sunShadow: {
        ...mapLayerStore.getState().sunShadow,
        enabled: value.enabled,
        instantMs,
        noticePending: this.#sunShadowNoticePending,
      },
    });
    if (this.#map !== null) this.reconcileTerrainOverlays();
    if (enabledChanged) this.persistStableState();
  }

  /** Marks the notice that sun shadows replaced the hillshade as seen, for good. */
  public dismissSunShadowNotice(): void {
    if (!this.#sunShadowNoticePending) return;
    this.#sunShadowNoticePending = false;
    mapLayerStore.setState({
      sunShadow: { ...mapLayerStore.getState().sunShadow, noticePending: false },
    });
    this.persistStableState();
  }

  /**
   * Chooses when each session's shadow instant starts and moves the shown instant there,
   * on its local day at the map center, as the next reload would.
   */
  public setSunShadowStartTime(value: SunShadowStartTime): void {
    this.#sunShadowStartTime = value;
    mapLayerStore.setState({
      sunShadow: { ...mapLayerStore.getState().sunShadow, startTime: value },
    });
    this.persistStableState();
    const map = this.#map;
    if (map === null) return;
    const { place, timeZone } = this.sunShadowPlace(map);
    this.setSunShadow({
      enabled: this.#sunShadowEnabled,
      instantMs: sessionStartInstant(this.#sunShadowInstantMs, place, timeZone, value),
    });
  }

  /**
   * Turns shadows on and moves the instant by whole minutes, kept within the range the
   * panel shows for the current local day at the map center, so a step past either end
   * never changes the date. Like every `setSunShadow`, it stops day playback.
   */
  public stepSunShadow(
    minutes: number,
    options: { readonly drawEveryStep: boolean },
  ): void {
    const map = this.#map;
    let instantMs = this.#sunShadowInstantMs + minutes * 60_000;
    if (map !== null) {
      const { place, timeZone } = this.sunShadowPlace(map);
      const window = daylightWindow(this.#sunShadowInstantMs, place, timeZone);
      const day = localDayBounds(
        instantToZonedWallTime(new Date(this.#sunShadowInstantMs), timeZone),
        timeZone,
      );
      // Without sunrise and sunset the panel spans the whole local day.
      instantMs =
        window === null
          ? Math.min(Math.max(instantMs, day.startMs), day.endMs - 60_000)
          : clampToDaylight(instantMs, window);
    }
    this.setSunShadow({
      enabled: true,
      instantMs,
      drawEveryStep: options.drawEveryStep,
    });
  }

  /**
   * Precomputes shadows for the shown day's frames over the tiles covering the view, in
   * playback order from the current time, then loops through them until stopped. Frames
   * come every 10 minutes on average, sparser when the view's tiles would not fit the
   * worker's mask budget, and the view is refused when even
   * `sunShadowPlaybackMinimumLitFrames` do not fit. The animation starts early once the
   * remaining frames are estimated to be ready before it reaches them. Any camera move,
   * `setSunShadow`, or detach stops it.
   */
  public playSunShadowDay(): void {
    this.stopSunShadowPlayback();
    const map = this.#map;
    // A move already in progress fired its `movestart` before Play was pressed.
    if (map === null || map.isMoving() || !this.sunShadowsDrawn()) {
      return;
    }
    const window = this.sunShadowDaylight(map, this.#sunShadowInstantMs);
    if (window === null) {
      this.publishSunShadowPlayback({ status: 'failed' });
      return;
    }
    const tiles = this.sunShadowReliefTiles(map);
    // Only frames with the Sun near or above the horizon cache a mask; the worker answers
    // darker twilight frames with a shared full-shade mask that costs no memory.
    const isLit = (frame: number) =>
      frame >= window.sunriseMs - sunShadowLitFrameSlackMs &&
      frame <= window.sunsetMs + sunShadowLitFrameSlackMs;
    const litFrameBudget = Math.floor(terrainShadowPlaybackTileLimit / tiles.length);
    if (litFrameBudget < sunShadowPlaybackMinimumLitFrames) {
      this.logger.log({
        level: 'info',
        name: 'map.sun-shadow.playback-refused',
        data: { tiles: tiles.length, litFrameBudget },
      });
      this.publishSunShadowPlayback({ status: 'too-many-tiles' });
      return;
    }
    // Lengthen the average step one minute at a time until the lit frames fit; the step
    // never exceeds the whole range, where only its two ends remain.
    const rangeMinutes = (window.lastMinuteMs - window.firstMinuteMs) / 60_000;
    let averageStepMinutes = sunShadowPlaybackAverageStepMinutes;
    let frames = daylightFrameInstants(window, averageStepMinutes);
    while (
      frames.filter(isLit).length > litFrameBudget &&
      averageStepMinutes < rangeMinutes
    ) {
      averageStepMinutes += 1;
      frames = daylightFrameInstants(window, averageStepMinutes);
    }
    // Playback runs from the current time to the end and wraps; the prefetch follows it.
    const startIndex = Math.max(
      frames.findIndex((frame) => frame >= this.#sunShadowInstantMs),
      0,
    );
    const playbackFrames = [
      ...frames.slice(startIndex),
      ...frames.slice(0, startIndex),
    ];
    const litFrames = playbackFrames.map(isLit);

    const controller = new AbortController();
    this.#sunShadowPlaybackAbort = controller;
    this.#sunShadowPlaybackFrames = playbackFrames;
    this.publishSunShadowPlayback({ status: 'loading', progress: 0 });
    let percent = 0;
    let playing = false;
    let readyFrames = 0;
    // The first block also waited for the DEM downloads, and its frames become ready one
    // by one only as its last tile finishes, so the rate is measured from its end on.
    let rateOrigin: { readonly atMs: number; readonly readyLitFrames: number } | null =
      null;
    const startPlaying = () => {
      if (playing || controller.signal.aborted) return;
      playing = true;
      this.#sunShadowPlaybackIndex = 0;
      this.publishSunShadowPlayback({ status: 'playing' });
      this.showSunShadowPlaybackFrame(map);
      this.#sunShadowPlaybackTimer = setTimeout(
        this.tickSunShadowPlayback,
        sunShadowPlaybackFrameMs,
      );
    };
    this.sunShadowTiles
      .prefetch(tiles, playbackFrames, controller.signal, (progress) => {
        if (playing || controller.signal.aborted) return;
        const nextPercent = Math.floor((100 * progress.completed) / progress.total);
        if (nextPercent !== percent) {
          percent = nextPercent;
          this.publishSunShadowPlayback({
            status: 'loading',
            progress: progress.completed / progress.total,
          });
        }
        if (progress.readyFrames === readyFrames) return;
        readyFrames = progress.readyFrames;
        const nowMs = Date.now();
        const readyLitFrames = litFrames.slice(0, readyFrames).filter(Boolean).length;
        if (
          rateOrigin === null &&
          readyFrames >= Math.min(terrainShadowPrefetchBlockFrames, litFrames.length)
        ) {
          rateOrigin = { atMs: nowMs, readyLitFrames };
        }
        const measuredLitFrames =
          rateOrigin === null ? 0 : readyLitFrames - rateOrigin.readyLitFrames;
        const msPerLitFrame =
          rateOrigin !== null && measuredLitFrames > 0
            ? (nowMs - rateOrigin.atMs) / measuredLitFrames
            : null;
        if (sunShadowPlaybackCanStart(litFrames, readyFrames, msPerLitFrame)) {
          startPlaying();
        }
      })
      .then(
        () => {
          startPlaying();
        },
        () => {
          // An aborted prefetch is a deliberate stop, not a failure.
          if (controller.signal.aborted) return;
          this.logger.log({ level: 'error', name: 'map.sun-shadow.playback-failed' });
          this.stopSunShadowPlayback();
          this.publishSunShadowPlayback({ status: 'failed' });
        },
      );
  }

  /** Cancels the prefetch or animation and returns the playback state to idle. */
  public stopSunShadowPlayback(): void {
    const running = this.#sunShadowPlaybackAbort !== null;
    this.#sunShadowPlaybackAbort?.abort();
    this.#sunShadowPlaybackAbort = null;
    if (this.#sunShadowPlaybackTimer !== null) {
      clearTimeout(this.#sunShadowPlaybackTimer);
      this.#sunShadowPlaybackTimer = null;
    }
    this.#sunShadowPlaybackFrames = [];
    if (running || mapLayerStore.getState().sunShadow.playback.status !== 'idle') {
      this.publishSunShadowPlayback({ status: 'idle' });
    }
  }

  /**
   * Records the shown day as the bytes of an MP4 video of the day playback frames, from
   * the first to the last, each captured once MapLibre has drawn every tile of its
   * minute. It counts as playback, so a camera move, `setSunShadow`, Play, Stop, or detach
   * aborts it and the promise rejects with an `AbortError`. It then returns to the
   * instant it started from unless a stop chose another. Requires sun shadows to be on.
   * An already aborted `signal` rejects with its `AbortError` before anything changes.
   */
  public async recordSunShadowDay(
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
  ): Promise<Uint8Array> {
    signal.throwIfAborted();
    this.stopSunShadowPlayback();
    const map = this.#map;
    if (map === null || map.isMoving() || !this.sunShadowsDrawn()) {
      throw new Error('Sun shadows are not drawn.');
    }
    const window = this.sunShadowDaylight(map, this.#sunShadowInstantMs);
    if (window === null) throw new Error('The shown day has no sunrise and sunset.');
    const frames = daylightFrameInstants(
      window,
      sunShadowPlaybackAverageStepMinutes,
    ).map((sunInstantMs) => ({ sunInstantMs, durationMs: sunShadowPlaybackFrameMs }));
    return this.recordSunShadowFrames(
      map,
      frames,
      signal,
      onProgress,
      () => undefined,
      0,
    );
  }

  /**
   * Records a track time-lapse planned by `planTrackVideo` as the bytes of an MP4 video:
   * per frame, the camera jumps to the hiker, the track trace point marks them, after
   * dark their flashlight lights the map ahead, and sun shadows show the frame's minute.
   * It counts as playback exactly like `recordSunShadowDay`, except that its own camera
   * jumps, tagged with `trackVideoCameraJump`, are not moves that stop it; a user's move
   * still does. The caller restores the camera; the trace point and the flashlight are
   * cleared here. `overlayBottomShare` of the frame height stays clear below the stats.
   */
  public async recordTrackVideo(
    plan: TrackVideoPlan,
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
    overlayBottomShare: number,
  ): Promise<Uint8Array> {
    signal.throwIfAborted();
    this.stopSunShadowPlayback();
    const map = this.#map;
    if (map === null || map.isMoving() || !this.sunShadowsDrawn()) {
      throw new Error('Sun shadows are not drawn.');
    }
    const showTrace = (visible: boolean) => {
      if (map.getLayer(importedTrackLayerIds.trace) === undefined) return;
      map.setLayoutProperty(
        importedTrackLayerIds.trace,
        'visibility',
        visible ? 'visible' : 'none',
      );
    };
    // The hiker is the point of the video, so it shows even with imported tracks hidden.
    showTrace(true);
    const flashlight = new FlashlightLayer();
    try {
      return await this.recordSunShadowFrames(
        map,
        plan.frames,
        signal,
        onProgress,
        (frame) => {
          map.jumpTo(
            {
              center: [...frame.center],
              zoom: plan.zoom,
              bearing: frame.bearing,
              pitch: frame.pitch,
            },
            trackVideoCameraJump,
          );
          this.setImportedTrackTracePoint(frame.position);
          // Again each frame: hiding imported tracks mid-recording must not drop the hiker.
          showTrace(true);
          // Added at the first dark frame, and again after a style change dropped it;
          // below the imported tracks, so it lights the ground, not the drawn lines.
          if (frame.flashlight !== null && map.getLayer(flashlight.id) === undefined) {
            const trackLayerIds: readonly string[] =
              Object.values(importedTrackLayerIds);
            map.addLayer(
              flashlight,
              map.getLayersOrder().find((layerId) => trackLayerIds.includes(layerId)),
            );
          }
          flashlight.setFlashlight(frame.flashlight);
        },
        overlayBottomShare,
      );
    } finally {
      this.setImportedTrackTracePoint(null);
      showTrace(mapLayerStore.getState().visibility['imported-tracks']);
      if (map.getLayer(flashlight.id) !== undefined) map.removeLayer(flashlight.id);
    }
  }

  /**
   * Shared loop of the video recordings: registers as playback (full-quality tiles; any
   * playback stop aborts with an `AbortError`), then per frame applies its sun minute,
   * runs `beforeFrame`, and captures the frame once MapLibre is idle. However it ends,
   * the minute shown before returns unless `setSunShadow` chose one meanwhile.
   */
  private async recordSunShadowFrames<
    Frame extends {
      readonly sunInstantMs: number;
      readonly durationMs: number;
      readonly overlay?: VideoOverlay;
    },
  >(
    map: MapLibreMap,
    frames: readonly Frame[],
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
    beforeFrame: (frame: Frame) => void,
    overlayBottomShare: number,
  ): Promise<Uint8Array> {
    const startInstantMs = this.#sunShadowInstantMs;
    const choicesBefore = this.#sunShadowChoices;
    const controller = new AbortController();
    this.#sunShadowPlaybackAbort = controller;
    const abort = () => {
      controller.abort();
    };
    signal.addEventListener('abort', abort, { once: true });
    const canvas = map.getCanvas();
    // A minimized or covered window would otherwise stall until it shows again.
    let stopBackgroundDrawing: (() => void) | null = null;
    // Each frame is captured only once the map settles, so labels fading in would only
    // delay every capture by the fade, about 300 ms, without changing the frame.
    const fadeDuration = map._fadeDuration;
    let recorder: MapVideoRecorder | null = null;
    let video: Uint8Array;
    // The shadow worker would idle while each frame draws and encodes, so meanwhile it
    // computes the shadows of the tiles in view for the next minutes the video shows.
    const lookahead = new AbortController();
    const requestedMinutes = new Set<number>();
    const computeShadowsAhead = (index: number) => {
      requestedMinutes.add(Math.floor(this.#sunShadowInstantMs / 60_000));
      const minutesAhead = new Set<number>();
      const newMinutes: number[] = [];
      for (
        let next = index + 1;
        next < frames.length && minutesAhead.size < recordingLookaheadMinutes;
        next += 1
      ) {
        const instantMs = frames[next]?.sunInstantMs;
        if (instantMs === undefined) break;
        // The same clamp as `reconcileSunShadow`, so the minutes are the ones shown.
        const minute = Math.floor(
          clampToDaylight(instantMs, this.sunShadowDaylight(map, instantMs)) / 60_000,
        );
        if (minute === Math.floor(this.#sunShadowInstantMs / 60_000)) continue;
        minutesAhead.add(minute);
        if (requestedMinutes.has(minute)) continue;
        requestedMinutes.add(minute);
        newMinutes.push(minute);
      }
      if (newMinutes.length === 0) return;
      this.sunShadowTiles
        .prefetch(
          this.sunShadowReliefTiles(map),
          newMinutes.map((minute) => minute * 60_000),
          lookahead.signal,
          () => undefined,
          'transient',
        )
        // A tile it missed is computed when its frame asks for it, as without lookahead.
        .catch(() => undefined);
    };
    try {
      stopBackgroundDrawing = keepDrawingInBackground(map);
      map._fadeDuration = 0;
      this.#sunShadowRecording = controller;
      const started = await MapVideoRecorder.start(
        canvas.width,
        canvas.height,
        overlayBottomShare,
      );
      recorder = started;
      for (const [index, frame] of frames.entries()) {
        // Starting and encoding are awaited outside the idle wait: a stop during them
        // must not apply another minute over the newer state.
        controller.signal.throwIfAborted();
        this.setSunShadowInstant(frame.sunInstantMs);
        beforeFrame(frame);
        this.reconcileSunShadow(map);
        computeShadowsAhead(index);
        await readWhenMapIdle(map, controller.signal, (drawn) =>
          started.addFrame(drawn, frame.durationMs, frame.overlay),
        );
        onProgress((index + 1) / frames.length);
      }
      video = await started.finish();
    } catch (error) {
      await recorder?.cancel();
      throw error;
    } finally {
      stopBackgroundDrawing?.();
      map._fadeDuration = fadeDuration;
      if (this.#sunShadowRecording === controller) this.#sunShadowRecording = null;
      signal.removeEventListener('abort', abort);
      if (this.#sunShadowPlaybackAbort === controller)
        this.#sunShadowPlaybackAbort = null;
      if (this.#map === map && this.#sunShadowChoices === choicesBefore) {
        this.setSunShadowInstant(startInstantMs);
        this.reconcileSunShadow(map);
      }
      lookahead.abort();
    }
    // A stop while the last frame encoded or the file finalized also discards the video.
    controller.signal.throwIfAborted();
    return video;
  }

  /**
   * Registered for the whole attachment: a move stops playback and also clears a refusal
   * or failure note, which described the previous view.
   */
  private readonly handleSunShadowPlaybackMove = (event: object): void => {
    if (isTrackVideoCameraJump(event)) return;
    this.stopSunShadowPlayback();
  };

  /**
   * Advances one frame only after MapLibre has every visible tile of the current one, so
   * each frame appears complete instead of tearing; the day loops until stopped.
   */
  private readonly tickSunShadowPlayback = (): void => {
    this.#sunShadowPlaybackTimer = null;
    const map = this.#map;
    if (map === null || this.#sunShadowPlaybackAbort === null) return;
    const frameLoading =
      this.#sunShadowTilesDeferred ||
      (map.getSource(mapSourceIds.terrainSunShadow) !== undefined &&
        !map.isSourceLoaded(mapSourceIds.terrainSunShadow));
    if (!frameLoading) {
      this.#sunShadowPlaybackIndex =
        (this.#sunShadowPlaybackIndex + 1) % this.#sunShadowPlaybackFrames.length;
      this.showSunShadowPlaybackFrame(map);
    }
    this.#sunShadowPlaybackTimer = setTimeout(
      this.tickSunShadowPlayback,
      sunShadowPlaybackFrameMs,
    );
  };

  /** Applies the current frame without persisting or reconciling the other overlays. */
  private showSunShadowPlaybackFrame(map: MapLibreMap): void {
    const instantMs = this.#sunShadowPlaybackFrames[this.#sunShadowPlaybackIndex];
    if (instantMs === undefined) return;
    this.setSunShadowInstant(instantMs);
    this.reconcileSunShadow(map);
  }

  private publishSunShadowPlayback(playback: SunShadowPlayback): void {
    mapLayerStore.setState({
      sunShadow: { ...mapLayerStore.getState().sunShadow, playback },
    });
  }

  /** Shadow tile counters for the developer render benchmark. */
  public getSunShadowMetrics(): TerrainShadowMetricsSnapshot {
    return this.sunShadowTiles.getMetrics();
  }

  public resetSunShadowMetrics(): void {
    this.sunShadowTiles.resetMetrics();
  }

  /** Shows the area pattern choice of the mode the native map currently draws. */
  private syncTerrainMode(): void {
    const terrain = this.#map?.getTerrain() ?? null;
    const mode: TerrainMode = terrain === null ? 'flat' : 'terrain';
    if (this.#terrainMode === mode) return;
    this.#terrainMode = mode;
    const visible = this.#naturalFeaturePatternsByMode[mode];
    const state = mapLayerStore.getState();
    if (state.visibility['natural-feature-patterns'] === visible) return;
    mapLayerStore.setState({
      visibility: { ...state.visibility, 'natural-feature-patterns': visible },
    });
    this.applyBaseLayerVisibility();
  }

  /**
   * MapLibre awaits this before laying out a tile that references a missing image, so
   * basemap icons and line patterns are generated on first use without a sprite.
   */
  private readonly resolveBasemapImage = async (imageId: string): Promise<void> => {
    const map = this.#map;
    const pending = createBasemapImage(imageId);
    if (map === null || pending === null) return;
    const { image, pixelRatio } = await pending;
    if (this.#map === map && !map.hasImage(imageId)) {
      map.addImage(imageId, image, { pixelRatio });
    }
  };

  public detach(map: MapLibreMap): void {
    if (this.#map !== map) return;
    this.stopSunShadowPlayback();
    this.contourTiles.setInteractionActive(false);
    this.sunShadowTiles.setInteractionActive(false);
    this.#appliedSunShadowTileUrl = null;
    map.off('styledata', this.handleStyleData);
    map.off('movestart', this.handleSunShadowPlaybackMove);
    map.off('rotate', this.handleSunShadowSkyChange);
    this.#sunDisk?.dispose();
    this.#sunDisk = null;
    map.off('error', this.handleTerrainOverlayError);
    map.off('sourcedata', this.handleSourceData);
    map.off('dataloading', this.handleWeatherMapDataLoading);
    this.#stopContourLabelWatch?.();
    this.#stopContourLabelWatch = null;
    map.setMissingStyleImageResolver(null);
    this.removeTerrainDemLoadingListeners(map);
    this.clearTerrainDemLoading();
    if (this.#importedTrackFocusFrame !== null) {
      cancelAnimationFrame(this.#importedTrackFocusFrame);
      this.#importedTrackFocusFrame = null;
    }
    this.cancelRasterRecovery();
    this.#activeApplyController?.abort();
    this.#mosaicApplyController?.abort();
    this.#weatherMetadataController?.abort();
    this.#weatherMetadataController = null;
    this.#mosaicApplyController = null;
    this.#activeApplyController = null;
    this.#stagingScene = null;
    this.#stagingSourceId = null;
    this.#stagingMosaicEntries.clear();
    this.#pendingMosaicSourceIds.clear();
    this.#mosaicApplicationScenes = null;
    this.#map = null;
    this.#progressiveRasterSourceId = null;
    this.#appliedVisualMode = null;
    this.#visualModeLayerAnchors.clear();
    this.#appliedOpenStreetMapOpacity = null;
    this.#openStreetMapOpacityLayerAnchors.clear();
    this.#importedTrackPaint.clear();
    this.#savedMarkerGeneration += 1;
    this.#savedMarkerImages.clear();
    this.#savedMarkerImageIds.clear();
    this.#currentGeoJsonSources.clear();
    this.#satelliteBasemapSources.clear();
    this.#readySatelliteBasemapSourceIds.clear();
    this.#readyWeatherMapSourceIds.clear();
    this.#applySequence += 1;
    this.#mosaicSequence += 1;
  }

  /** Releases map listeners, persistence work, protocols, and terrain compute resources. */
  public dispose(): void {
    this.#disposed = true;
    this.stopSunShadowPlayback();
    this.#weatherMetadataController?.abort();
    this.#weatherMetadataController = null;
    this.clearMosaic();
    this.restoreTerrainAfterWeatherMap();
    const map = this.#map;
    if (map !== null) this.detach(map);
    this.#releaseTerrainComputeStatus();
    this.#releaseTerrainComputeQueue();
    this.#releaseSunShadowAvailability();
    this.#releaseLightingTuning();
    clearTimeout(this.#lightingTuningTimer);
    if (this.#terrainQueuePublishTimer !== null) {
      clearTimeout(this.#terrainQueuePublishTimer);
      this.#terrainQueuePublishTimer = null;
    }
    this.#pendingTerrainQueue = null;
    this.contourTiles.dispose();
    this.sunShadowTiles.dispose();
    this.satelliteCogTiles.dispose();
    if (this.#weatherProtocolRegistered) {
      releaseWeatherMapProtocol();
      this.#weatherProtocolRegistered = false;
    }
  }
  public async setWeatherEnabled(
    enabled: boolean,
    requestedTime: Date = new Date(),
  ): Promise<WeatherMapCommandResult> {
    if (!enabled) {
      this.#weatherMetadataController?.abort();
      this.#weatherMetadataController = null;
      const current = mapLayerStore.getState().weatherMap;
      mapLayerStore.setState({
        weatherMap: {
          ...current,
          enabled: false,
          status: current.validTimes.length === 0 ? 'idle' : 'ready',
          renderProgress: null,
          problem: null,
        },
      });
      this.removeWeatherMap();
      this.restoreTerrainAfterWeatherMap();
      return { status: 'success' };
    }

    if (this.#map === null) return this.weatherMapFailure('map-not-ready');
    if (this.weatherMap === undefined) {
      return this.weatherMapFailure('provider-unavailable');
    }
    this.disableTerrainForWeatherMap();

    this.#weatherMetadataController?.abort();
    const controller = new AbortController();
    this.#weatherMetadataController = controller;
    const current = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({
      weatherMap: {
        ...current,
        enabled: true,
        status: 'loading',
        renderProgress: null,
        problem: null,
      },
    });
    this.removeWeatherMap();

    try {
      const metadata = await this.weatherMap.loadMetadata(controller.signal);
      controller.signal.throwIfAborted();
      const selectedTimeIndex = selectNearestForecastTimeIndex(
        metadata.validTimes,
        requestedTime,
      );
      if (selectedTimeIndex < 0) {
        return this.weatherMapFailure('no-forecast-time');
      }
      await this.ensureWeatherMapProtocol();
      controller.signal.throwIfAborted();
      this.updateWeatherMapBounds();
      this.replaceWeatherMapFrame(selectedTimeIndex);
      mapLayerStore.setState({
        weatherMap: {
          ...mapLayerStore.getState().weatherMap,
          enabled: true,
          status: 'ready',
          referenceTime: metadata.referenceTime,
          validTimes: [...metadata.validTimes],
          selectedTimeIndex,
          problem: null,
        },
      });
      this.logger.log({
        level: 'info',
        name: 'weather.map.enabled',
        data: { model: this.weatherMap.model, timeStep: selectedTimeIndex },
      });
      return { status: 'success' };
    } catch {
      if (controller.signal.aborted) return { status: 'success' };
      return this.weatherMapFailure('data-unavailable');
    } finally {
      if (this.#weatherMetadataController === controller) {
        this.#weatherMetadataController = null;
      }
    }
  }

  public selectWeatherForecastTime(requestedTime: Date): WeatherMapCommandResult {
    const state = mapLayerStore.getState().weatherMap;
    if (!state.enabled || state.status !== 'ready') {
      return this.weatherMapCommandFailure('not-enabled');
    }
    const selectedTimeIndex = selectNearestForecastTimeIndex(
      state.validTimes,
      requestedTime,
    );
    if (selectedTimeIndex < 0) {
      return this.weatherMapCommandFailure('time-unavailable');
    }
    if (selectedTimeIndex !== state.selectedTimeIndex) {
      try {
        this.replaceWeatherMapFrame(selectedTimeIndex);
      } catch {
        return this.weatherMapFailure('frame-failed');
      }
    }
    mapLayerStore.setState({
      weatherMap: {
        ...mapLayerStore.getState().weatherMap,
        selectedTimeIndex,
        problem: null,
      },
    });
    return { status: 'success' };
  }

  public setWeatherOpacity(
    opacity: number,
    change: OpacityChange = 'commit',
  ): WeatherMapCommandResult {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
      return this.weatherMapCommandFailure('opacity-out-of-range');
    }
    const weatherMap = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({
      weatherMap: { ...weatherMap, opacity, problem: null },
    });
    this.applyWeatherMapOpacity();
    if (change === 'commit') this.persistStableState();
    return { status: 'success' };
  }

  public setLayerVisibility(
    layerId: LogicalMapLayerId,
    visible: boolean,
  ): MapLayerVisibilityResult {
    const map = this.#map;
    if (map === null) {
      return this.visibilityFailure({ code: 'map-not-ready' });
    }
    if (
      visible &&
      mapLayerStore.getState().weatherMap.enabled &&
      (layerId === 'terrain-relief' || layerId === 'elevation-isolines')
    ) {
      return this.visibilityFailure({ code: 'weather-hides-terrain' });
    }

    const state = mapLayerStore.getState();
    if (
      (layerId === 'scene-footprint' && state.appliedImagery.status === 'empty') ||
      (layerId === 'satellite-imagery' &&
        state.appliedImagery.status === 'empty' &&
        this.#mosaicEntries.size === 0)
    ) {
      return this.visibilityFailure({ code: 'scene-required' });
    }

    const nativeLayerIds = this.nativeLayerIds(layerId);
    const missing = nativeLayerIds.filter(
      (nativeId) => map.getLayer(nativeId) === undefined,
    );
    if (missing.length > 0) {
      return this.visibilityFailure({ code: 'layer-unavailable' });
    }

    const visibility = { ...state.visibility, [layerId]: visible };
    if (layerId === 'natural-feature-patterns') {
      this.#naturalFeaturePatternsByMode = {
        ...this.#naturalFeaturePatternsByMode,
        [this.#terrainMode]: visible,
      };
    }
    let appliedImagery = state.appliedImagery;
    const staticBasemapSelected = isStaticSatelliteLayerId(layerId);

    if (staticBasemapSelected && visible) {
      const sentinelLayerIds = this.nativeLayerIds('satellite-imagery');
      for (const sentinelLayerId of sentinelLayerIds) {
        if (map.getLayer(sentinelLayerId) !== undefined) {
          map.setLayoutProperty(sentinelLayerId, 'visibility', 'none');
        }
      }
      for (const staticLayerId of staticSatelliteLayerIds) {
        visibility[staticLayerId] = layerId === staticLayerId;
      }
      visibility['satellite-imagery'] = false;
      appliedImagery = this.withRasterVisibility(state.appliedImagery, false);
      this.#progressiveRasterSourceId = null;
    }
    if (layerId === 'satellite-imagery' && visible) {
      for (const staticLayerId of staticSatelliteLayerIds) {
        visibility[staticLayerId] = false;
      }
    }

    // Scene layers are not fixed style layers; every fixed layer follows the same rule as
    // a style reload, so ski mode keeps lifts visible when Roads is turned off.
    const sceneLayer = layerId === 'satellite-imagery' || layerId === 'scene-footprint';
    for (const nativeId of nativeLayerIds) {
      map.setLayoutProperty(
        nativeId,
        'visibility',
        (sceneLayer ? visible : nativeLayerVisible(nativeId, visibility))
          ? 'visible'
          : 'none',
      );
    }
    for (const subLayer of logicalSubLayers) {
      if (subLayer.parent !== layerId) continue;
      for (const nativeId of logicalNativeLayerGroups[subLayer.id]) {
        if (map.getLayer(nativeId) !== undefined) {
          map.setLayoutProperty(
            nativeId,
            'visibility',
            nativeLayerVisible(nativeId, visibility) ? 'visible' : 'none',
          );
        }
      }
    }
    if (layerId === 'satellite-imagery') {
      appliedImagery = this.withRasterVisibility(state.appliedImagery, visible);
    }
    mapLayerStore.setState({ visibility, appliedImagery, layerProblem: null });
    if (layerId === 'terrain-relief') this.updateTerrainDemLoading();
    let terrainResult: TerrainOverlayCommandResult | null = null;
    if (staticBasemapSelected || layerId === 'satellite-imagery') {
      this.applyBaseLayerVisibility();
      this.applyMapVisualMode();
      terrainResult = this.reconcileTerrainOverlays();
    } else if (layerId === 'terrain-relief') {
      // Sun shadows draw inside relief shading, so they follow its visibility.
      terrainResult = this.reconcileTerrainOverlays();
    } else if (layerId === 'ski-runs') {
      // Ski mode masks and forces native layers of other groups.
      this.applyBaseLayerVisibility();
    }
    this.persistStableState();
    this.logger.log({
      level: 'info',
      name: 'map.layer.visibility-changed',
      data: { category: layerId, status: visible ? 'visible' : 'hidden' },
    });
    return terrainResult?.status === 'failed'
      ? {
          status: 'failed',
          problem: { code: 'terrain-overlay-failed', problem: terrainResult.problem },
        }
      : { status: 'success' };
  }

  public setMapLayerPreset(preset: MapLayerPreset): MapLayerVisibilityResult {
    const map = this.#map;
    if (map === null) {
      return this.visibilityFailure({ code: 'map-not-ready' });
    }
    if (
      preset === 'sentinel-2' &&
      this.getAppliedScene() === null &&
      this.#mosaicEntries.size === 0
    ) {
      return this.visibilityFailure({ code: 'preset-requires-scene' });
    }

    const state = mapLayerStore.getState();
    const visibility = { ...state.visibility };
    const sentinelVisible = preset === 'sentinel-2';
    for (const staticLayerId of staticSatelliteLayerIds) {
      visibility[staticLayerId] = preset === staticLayerId;
    }
    visibility['satellite-imagery'] = sentinelVisible;
    const appliedImagery = this.withRasterVisibility(
      state.appliedImagery,
      sentinelVisible,
    );
    if (!sentinelVisible) this.#progressiveRasterSourceId = null;

    mapLayerStore.setState({
      visibility,
      appliedImagery,
      layerProblem: null,
    });
    this.applyBaseLayerVisibility();
    for (const sentinelLayerId of this.nativeLayerIds('satellite-imagery')) {
      if (map.getLayer(sentinelLayerId) !== undefined) {
        map.setLayoutProperty(
          sentinelLayerId,
          'visibility',
          sentinelVisible ? 'visible' : 'none',
        );
      }
    }
    this.applyMapVisualMode();
    const terrainResult = this.reconcileTerrainOverlays();
    this.persistStableState();
    this.logger.log({
      level: 'info',
      name: 'map.layer-preset.changed',
      data: { preset },
    });
    return terrainResult.status === 'failed'
      ? {
          status: 'failed',
          problem: { code: 'terrain-overlay-failed', problem: terrainResult.problem },
        }
      : terrainResult;
  }

  public setOpenStreetMapOpacity(
    opacity: number,
    change: OpacityChange = 'commit',
  ): MapLayerVisibilityResult {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
      return this.visibilityFailure({ code: 'opacity-out-of-range' });
    }
    if (this.#map === null) return this.visibilityFailure({ code: 'map-not-ready' });
    mapLayerStore.setState({ openStreetMapOpacity: opacity, layerProblem: null });
    this.applyOpenStreetMapOpacity(true);
    if (change === 'live') return { status: 'success' };
    this.persistStableState();
    this.logger.log({
      level: 'info',
      name: 'map.layer-group.opacity-changed',
      data: { category: 'openstreetmap', opacityPercent: Math.round(opacity * 100) },
    });
    return { status: 'success' };
  }

  public setImportedTrackOpacity(
    opacity: number,
    change: OpacityChange = 'commit',
  ): MapLayerVisibilityResult {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
      return this.visibilityFailure({ code: 'opacity-out-of-range' });
    }
    if (this.#map === null) return this.visibilityFailure({ code: 'map-not-ready' });
    mapLayerStore.setState({ importedTrackOpacity: opacity, layerProblem: null });
    this.applyImportedTrackPaint();
    if (change === 'live') return { status: 'success' };
    this.persistStableState();
    this.logger.log({
      level: 'info',
      name: 'map.layer-group.opacity-changed',
      data: { category: 'imported-tracks', opacityPercent: Math.round(opacity * 100) },
    });
    return { status: 'success' };
  }

  /** The Layers default for tracks without their own time-marker choice. */
  public setTrackTimeMarkers(enabled: boolean): void {
    mapLayerStore.setState({ trackTimeMarkers: enabled });
    this.persistStableState();
  }

  public setBorderZonesEnabled(enabled: boolean): void {
    mapLayerStore.setState({ borderZones: enabled });
    this.persistStableState();
  }

  public setAlwaysShowBorderZones(enabled: boolean): void {
    mapLayerStore.setState({ alwaysShowBorderZones: enabled });
    this.persistStableState();
  }

  /**
   * Renders tracks as one line source. Each track is a list of segments; its first and
   * last points receive the start and finish markers.
   */
  public setImportedTrackGeometry(
    tracks: readonly (readonly (readonly (readonly [number, number])[])[])[],
  ): MapLayerVisibilityResult {
    const segments = tracks.flat();
    const valid =
      tracks.every((track) => track.length > 0) &&
      segments.every(
        (segment) =>
          segment.length >= 2 &&
          segment.every(
            ([longitude, latitude]) =>
              Number.isFinite(longitude) &&
              Number.isFinite(latitude) &&
              longitude >= -180 &&
              longitude <= 180 &&
              latitude >= -90 &&
              latitude <= 90,
          ),
      );
    if (!valid || segments.length === 0) {
      return this.visibilityFailure({ code: 'track-geometry-invalid' });
    }
    this.#importedTrackGeometry = {
      type: 'MultiLineString',
      coordinates: segments.map((segment) =>
        segment.map(([longitude, latitude]) => [longitude, latitude]),
      ),
    };
    // Finish precedes start so a loop's shared point keeps the start marker on top.
    this.#importedTrackEndpoints = tracks.flatMap((track): ImportedTrackEndpoint[] => {
      const start = track[0]?.[0];
      const finish = track.at(-1)?.at(-1);
      if (start === undefined || finish === undefined) return [];
      return [
        { kind: 'finish', coordinate: finish },
        { kind: 'start', coordinate: start },
      ];
    });
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrack);
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackEndpoints);
    // A new track must not inherit the previous one's lingering focus overlay.
    this.resetImportedTrackFocus();
    return this.reconcileImportedTrack();
  }

  public clearImportedTrackGeometry(): void {
    this.#importedTrackGeometry = { type: 'MultiLineString', coordinates: [] };
    this.#importedTrackEndpoints = [];
    this.#importedTrackHighlightSegments = [];
    this.resetImportedTrackFocus();
    this.#importedTrackTraceCoordinate = null;
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrack);
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackEndpoints);
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackHighlight);
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackTrace);
    this.reconcileImportedTrack();
    this.reconcileImportedTrackHighlight();
    this.reconcileImportedTrackTrace();
  }

  /** Clock times drawn on the imported tracks; independent of their geometry. */
  public setImportedTrackTimeLabels(labels: readonly ImportedTrackTimeLabel[]): void {
    this.#importedTrackTimeLabels = labels.map((label) => ({
      placement: label.placement,
      coordinate: [label.coordinate[0], label.coordinate[1]],
      time: label.time,
    }));
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackTimeLabels);
    this.reconcileImportedTrack();
  }

  public setImportedTrackHighlight(
    segments: readonly ImportedTrackHighlightSegment[] | null,
  ): void {
    this.#importedTrackHighlightSegments = copyImportedTrackHighlightSegments(segments);
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackHighlight);
    this.reconcileImportedTrackHighlight();
  }

  /**
   * Fades one climb or descent in above the track while the rest of the track dims;
   * another segment cross-fades in, and `null` fades the track back.
   */
  public setImportedTrackFocus(
    segments: readonly ImportedTrackHighlightSegment[] | null,
  ): void {
    const focusSegments = copyImportedTrackHighlightSegments(segments);
    const weights = this.#importedTrackFocusWeights;
    const targets = this.#importedTrackFocusTargets;
    if (focusSegments.length === 0) {
      targets[0] = 0;
      targets[1] = 0;
    } else {
      // The less visible overlay takes the new segment and starts hidden.
      const slot = weights[0] <= weights[1] ? 0 : 1;
      this.#importedTrackFocusSegments[slot] = focusSegments;
      weights[slot] = 0;
      targets[slot] = 1;
      targets[slot === 0 ? 1 : 0] = 0;
      this.#currentGeoJsonSources.delete(importedTrackFocusSlots[slot].source);
      this.reconcileImportedTrackHighlight();
    }
    if (this.#importedTrackFocusFrame !== null) return;
    let previousTime: number | null = null;
    const step = (time: number) => {
      const progress =
        (time - (previousTime ?? time)) / importedTrackFocusFadeMilliseconds;
      previousTime = time;
      for (const slot of [0, 1] as const) {
        weights[slot] =
          weights[slot] < targets[slot]
            ? Math.min(targets[slot], weights[slot] + progress)
            : Math.max(targets[slot], weights[slot] - progress);
      }
      this.applyImportedTrackPaint();
      const settled = weights[0] === targets[0] && weights[1] === targets[1];
      this.#importedTrackFocusFrame = settled ? null : requestAnimationFrame(step);
    };
    this.#importedTrackFocusFrame = requestAnimationFrame(step);
  }

  /** Hides both focus overlays at once and forgets their segments. */
  private resetImportedTrackFocus(): void {
    for (const [slot, { source }] of importedTrackFocusSlots.entries()) {
      this.#importedTrackFocusWeights[slot] = 0;
      this.#importedTrackFocusTargets[slot] = 0;
      if (this.#importedTrackFocusSegments[slot]?.length === 0) continue;
      this.#importedTrackFocusSegments[slot] = [];
      this.#currentGeoJsonSources.delete(source);
    }
  }

  public setImportedTrackTracePoint(
    coordinate: readonly [number, number] | null,
  ): void {
    const current = this.#importedTrackTraceCoordinate;
    if (
      coordinate === current ||
      (coordinate !== null &&
        current !== null &&
        coordinate[0] === current[0] &&
        coordinate[1] === current[1])
    ) {
      return;
    }
    this.#importedTrackTraceCoordinate = coordinate;
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackTrace);
    this.reconcileImportedTrackTrace();
  }
  /** `waypointStyle` picks numbered route-plan waypoints or plain saved-track anchors. */
  public setPlannedLineGeometry(
    overlay: PlannedLineOverlay,
    sections: readonly PlannedLineSection[],
    waypoints: readonly (readonly [number, number])[],
    waypointStyle: PlannedLineWaypointStyle = 'numbered',
  ): MapLayerVisibilityResult {
    if (
      !sections.every(
        (section) =>
          section.coordinates.length >= 2 &&
          section.coordinates.every((coordinate) => isValidMapCoordinate(coordinate)),
      ) ||
      !waypoints.every((coordinate) => isValidMapCoordinate(coordinate))
    ) {
      return this.visibilityFailure({ code: 'planned-line-geometry-invalid' });
    }
    return this.updatePlannedLine(overlay, {
      sections: sections.map((section) => ({
        kind: section.kind,
        coordinates: section.coordinates.map(([longitude, latitude]) => [
          longitude,
          latitude,
        ]),
      })),
      waypoints: waypoints.map(([longitude, latitude]) => [longitude, latitude]),
      waypointStyle,
      preview: this.#plannedLines[overlay].preview,
    });
  }

  public setPlannedLinePreview(
    overlay: PlannedLineOverlay,
    start: readonly [number, number],
    cursor: readonly [number, number],
    distanceLabel: string,
  ): MapLayerVisibilityResult {
    return this.updatePlannedLine(overlay, {
      ...this.#plannedLines[overlay],
      preview: {
        start: [...start] as readonly [number, number],
        cursor: [...cursor] as readonly [number, number],
        distanceLabel,
      },
    });
  }

  public clearPlannedLinePreview(overlay: PlannedLineOverlay): void {
    this.updatePlannedLine(overlay, { ...this.#plannedLines[overlay], preview: null });
  }

  public clearPlannedLineGeometry(overlay: PlannedLineOverlay): void {
    this.updatePlannedLine(overlay, emptyPlannedLine);
  }

  private updatePlannedLine(
    overlay: PlannedLineOverlay,
    state: PlannedLineState,
  ): MapLayerVisibilityResult {
    this.#plannedLines[overlay] = state;
    this.#currentGeoJsonSources.delete(plannedLineStyles[overlay].sourceId);
    return this.reconcilePlannedLine(overlay);
  }

  /** Developer overlay of the arcs the route search explored; `null` removes it. */
  public setRouteSearchTrace(
    trace: TrailRouteSearchTrace | null,
  ): MapLayerVisibilityResult {
    if (
      trace !== null &&
      ![trace.forward, trace.backward].every((arcs) =>
        arcs.every(
          ([from, to]) => isValidMapCoordinate(from) && isValidMapCoordinate(to),
        ),
      )
    ) {
      return this.visibilityFailure({ code: 'planned-line-geometry-invalid' });
    }
    this.#routeSearchTrace = trace;
    this.#currentGeoJsonSources.delete(mapSourceIds.routeSearch);
    return this.reconcileRouteSearchTrace();
  }

  /** Zones near the active track and, separately, the always-on viewport zones; null clears one owner. */
  public setBorderZones(
    owner: 'track' | 'viewport',
    zones: BorderZoneCollection | null,
  ): void {
    this.#borderZones[owner] = zones;
    this.#currentGeoJsonSources.delete(mapSourceIds.borderZones);
    this.reconcileBorderZones();
  }

  /** Session-only Google coverage owned by the Street View mode; never persisted. */
  public setStreetViewCoverageVisible(visible: boolean): void {
    this.#streetViewCoverageVisible = visible;
    this.reconcileStreetViewCoverage();
  }

  /**
   * Highlights the selected track points and the runs between them above every track
   * and route-plan layer; `null` clears it. Drag selection calls this per pointer move,
   * so an identical selection pushes nothing and only this source is rebuilt.
   */
  public setTrackPointSelection(selection: TrackPointSelectionGeometry | null): void {
    if (sameTrackPointSelection(selection, this.#trackPointSelection)) return;
    this.#trackPointSelection =
      selection === null
        ? null
        : {
            lines: selection.lines.map((line) =>
              line.map(([longitude, latitude]) => [longitude, latitude] as const),
            ),
            points: selection.points.map(
              ([longitude, latitude]) => [longitude, latitude] as const,
            ),
          };
    this.#currentGeoJsonSources.delete(mapSourceIds.trackPointSelection);
    this.reconcileTrackPointSelection();
  }

  public setSavedMarkers(markers: readonly SavedMarker[]): void {
    this.#savedMarkers = markers
      .map((marker) => ({
        ...marker,
        coordinate: [...marker.coordinate] as readonly [number, number],
      }))
      .sort((left, right) => left.id.localeCompare(right.id, 'en'));
    this.#savedMarkerGeneration += 1;
    this.#savedMarkerImages.clear();
    this.#currentGeoJsonSources.delete(mapSourceIds.savedMarkers);
    this.reconcileSavedMarkers();
  }

  public setTrackMarkers(markers: readonly TrackMapMarker[]): void {
    this.#trackMarkers = markers
      .map((marker) => ({
        ...marker,
        coordinate: [...marker.coordinate] as readonly [number, number],
      }))
      .sort((left, right) => left.id.localeCompare(right.id, 'en'));
    this.#savedMarkerGeneration += 1;
    this.#savedMarkerImages.clear();
    this.#currentGeoJsonSources.delete(mapSourceIds.savedMarkers);
    this.reconcileSavedMarkers();
  }

  public async applyScene(
    scene: SatelliteScene,
    signal: AbortSignal,
  ): Promise<SatelliteImageryCommandResult> {
    this.clearMosaic();
    this.selectScene(scene);
    return this.runSceneApplication(scene, signal, true, true);
  }

  public beginMosaic(
    selectedDate: string,
    viewport: SatelliteSearchViewport,
  ): SatelliteImageryCommandResult {
    this.#mosaicApplyController?.abort();
    this.#mosaicApplyController = null;
    this.#pendingMosaicSourceIds.clear();
    this.#mosaicApplicationScenes = null;
    this.#mosaicSequence += 1;
    this.clearSingleScene();
    this.#mosaicSelectedDate = selectedDate;
    this.#mosaicViewport = viewport;
    this.pruneMosaicEntries(viewport);
    if (this.#map === null) {
      return this.failMosaic(selectedDate, viewport, { code: 'map-not-ready' });
    }
    this.publishMosaicSnapshot('loading', selectedDate, viewport);
    this.applyMapVisualMode();
    return { status: 'success' };
  }

  public applyMosaic(
    scenes: readonly SatelliteScene[],
    viewport: SatelliteSearchViewport,
    selectedDate: string,
    callerSignal: AbortSignal,
  ): Promise<SatelliteImageryCommandResult> {
    return this.runMosaicApplication(
      scenes,
      viewport,
      selectedDate,
      callerSignal,
      false,
    );
  }

  public failMosaic(
    selectedDate: string,
    viewport: SatelliteSearchViewport,
    problem: SatelliteImageryProblem,
  ): SatelliteImageryCommandResult {
    this.#mosaicSelectedDate = selectedDate;
    this.#mosaicViewport = viewport;
    this.pruneMosaicEntries(viewport);
    this.publishMosaicSnapshot('failed', selectedDate, viewport, problem);
    this.applyMapVisualMode();
    return { status: 'failed', problem };
  }

  public pruneMosaic(viewport: SatelliteSearchViewport): void {
    this.#mosaicViewport = viewport;
    this.pruneMosaicEntries(viewport);
    const snapshot = mapLayerStore.getState().appliedMosaic;
    if (snapshot.status === 'empty') return;
    this.publishMosaicSnapshot(
      snapshot.status,
      snapshot.selectedDate,
      viewport,
      snapshot.status === 'failed' ? snapshot.problem : undefined,
      snapshot.status === 'loading' ? snapshot.renderProgress : null,
    );
  }

  public clearMosaic(): SatelliteImageryCommandResult {
    this.#mosaicApplyController?.abort();
    this.#mosaicApplyController = null;
    this.#mosaicSequence += 1;
    const map = this.#map;
    for (const entry of this.#stagingMosaicEntries.values()) {
      this.cancelRasterRecovery(entry.slot.sourceId);
      if (map !== null) this.removeSlot(map, entry.slot);
    }
    this.#stagingMosaicEntries.clear();
    this.#pendingMosaicSourceIds.clear();
    this.#mosaicApplicationScenes = null;
    for (const entry of this.#mosaicEntries.values()) {
      this.cancelRasterRecovery(entry.slot.sourceId);
      if (map !== null) this.removeSlot(map, entry.slot);
    }
    this.#mosaicEntries.clear();
    this.#mosaicSelectedDate = null;
    this.#mosaicViewport = null;
    mapLayerStore.setState({
      appliedMosaic: { status: 'empty' },
      automaticAlternativeProviderState:
        this.#activeSlot !== null &&
        this.#directFallbackSources.has(this.#activeSlot.sourceId)
          ? 'active'
          : 'inactive',
    });
    this.applyMapVisualMode();
    this.reconcileTerrainOverlays();
    return { status: 'success' };
  }

  public clearScene(): SatelliteImageryCommandResult {
    this.clearMosaic();
    return this.clearSingleScene();
  }

  private clearSingleScene(): SatelliteImageryCommandResult {
    for (const slot of rasterSlots) this.cancelRasterRecovery(slot.sourceId);
    this.#activeApplyController?.abort();
    this.#activeApplyController = null;
    this.#stagingScene = null;
    this.#stagingSourceId = null;
    this.#applySequence += 1;
    const map = this.#map;
    if (map !== null) {
      for (const slot of rasterSlots) this.removeSlot(map, slot);
      this.removeFootprint(map);
      this.reconcileTerrainOverlays();
    }
    this.#activeSlot = null;
    this.#appliedScene = null;
    this.#selectedScene = null;
    mapLayerStore.setState({
      appliedImagery: { status: 'empty' },
      selectedScene: null,
      automaticAlternativeProviderState: 'inactive',
      layerProblem: null,
    });
    this.applyMapVisualMode();
    this.persistStableState();
    this.logger.log({
      level: 'info',
      name: 'satellite.imagery.cleared',
      data: { status: 'empty' },
    });
    return { status: 'success' };
  }

  public getAppliedScene(): SatelliteScene | null {
    return this.#appliedScene;
  }

  public getSelectedScene(): SatelliteScene | null {
    return this.#selectedScene;
  }

  /** Publishes an explicit scene choice before native raster work can begin. */
  public selectScene(scene: SatelliteScene): void {
    this.#selectedScene = scene;
    mapLayerStore.setState({ selectedScene: scene });
  }

  /**
   * Resolves source-less MapLibre transport errors without exporting or logging their URL.
   * Tile errors normally include a source ID, but Chromium can omit it for cross-origin
   * failures. A terminal URL-less failure can be attributed only when exactly one native
   * raster is awaiting readiness; multiple pending Mosaic sources remain deliberately
   * ambiguous and their waiters fail together instead.
   */
  public getRasterSourceId(event: MapLibreErrorEvent): string | null {
    const reportedSourceId = sourceIdFromError(event);
    if (reportedSourceId !== null) return reportedSourceId;

    const requestUrl = requestUrlFromError(event);
    if (requestUrl !== null) {
      for (const [sourceId, template] of this.#rasterTileUrls) {
        if (requestMatchesTileTemplate(requestUrl, template)) return sourceId;
      }
    }

    const details = mapFailureDetails(event);
    if (
      this.#stagingSourceId !== null &&
      (details.reason === 'rate-limit' || details.reason === 'no-response') &&
      this.#map?.getSource(this.#stagingSourceId) !== undefined
    ) {
      // A URL-less terminal failure can only be attributed to the source whose
      // readiness is currently pending.
      return this.#stagingSourceId;
    }
    if (this.#pendingMosaicSourceIds.size === 1) {
      const pendingSourceId = this.#pendingMosaicSourceIds.values().next().value;
      if (
        pendingSourceId !== undefined &&
        (details.reason === 'rate-limit' || details.reason === 'no-response') &&
        this.#map?.getSource(pendingSourceId) !== undefined
      ) {
        return pendingSourceId;
      }
    }
    return null;
  }

  /** Schedules one bounded refresh of failed tiles on the active raster. */
  public handleRasterSourceFailure(event: MapLibreErrorEvent): RasterRecoveryRequest {
    const sourceId = this.getRasterSourceId(event);
    if (
      this.#map === null ||
      sourceId === null ||
      !this.isOwnedRasterSource(sourceId)
    ) {
      return { state: 'not-applicable', retryAttempt: 0, retryDelayMs: 0 };
    }
    const details = mapFailureDetails(event);
    if (!details.retryable) {
      if (this.#directFallbackHandledEvents.has(event)) {
        return { state: 'alternative-provider', retryAttempt: 0, retryDelayMs: 0 };
      }
      if (this.isStaleRendererFailure(sourceId, event, details)) {
        return { state: 'alternative-provider', retryAttempt: 0, retryDelayMs: 0 };
      }
      if (
        this.#satelliteRenderingMode === 'auto' &&
        (details.reason === 'rate-limit' || details.reason === 'no-response') &&
        this.activateDirectFallback(sourceId, event, details)
      ) {
        return { state: 'alternative-provider', retryAttempt: 0, retryDelayMs: 0 };
      }
      return { state: 'not-retryable', retryAttempt: 0, retryDelayMs: 0 };
    }
    const tracker = this.getOrCreateRasterRecovery(sourceId, details);
    tracker.lastDetails = details;
    const tileCoordinate = tileCoordinateFromEvent(event);
    if (tileCoordinate !== null) {
      tracker.pendingTiles.set(this.tileCoordinateKey(tileCoordinate), tileCoordinate);
    } else {
      tracker.hasUnscopedFailure = true;
    }
    if (tracker.timer !== null) {
      return {
        state: 'scheduled',
        retryAttempt: tracker.attempts + 1,
        retryDelayMs: tracker.scheduledDelayMs,
      };
    }
    if (tracker.attempts >= maximumRasterRecoveryAttempts) {
      if (
        this.#satelliteRenderingMode === 'auto' &&
        this.activateDirectFallback(sourceId, event, details)
      ) {
        return { state: 'alternative-provider', retryAttempt: 0, retryDelayMs: 0 };
      }
      return {
        state: 'exhausted',
        retryAttempt: tracker.attempts,
        retryDelayMs: 0,
      };
    }
    return this.scheduleRasterRecovery(sourceId, tracker);
  }

  /** Records successful tile data and returns true only when every failed tile recovered. */
  public handleRasterSourceData(event: MapSourceDataEvent): boolean {
    if (event.sourceDataType === 'content' && this.#map !== null) {
      this.startProgressiveRasterRendering(this.#map, event.sourceId);
    }
    const tracker = this.#rasterRecoveries.get(event.sourceId);
    if (tracker === undefined) return false;
    const coordinate = tileCoordinateFromEvent(event);
    if (
      event.sourceDataType === 'content' &&
      event.isSourceLoaded &&
      this.#directFallbackSources.has(event.sourceId)
    ) {
      // A template switch can replace the renderer's failed tile set with different
      // direct-rendered coordinates. Source readiness proves the replacement set is
      // complete, so obsolete renderer coordinates must not keep the apply pending.
      tracker.pendingTiles.clear();
      tracker.hasUnscopedFailure = false;
    } else {
      if (coordinate !== null) {
        tracker.pendingTiles.delete(this.tileCoordinateKey(coordinate));
      }
      if (event.sourceDataType === 'content' && event.isSourceLoaded) {
        tracker.hasUnscopedFailure = false;
      }
    }
    if (tracker.pendingTiles.size > 0 || tracker.hasUnscopedFailure) return false;
    if (tracker.timer !== null) clearTimeout(tracker.timer);
    tracker.timer = null;
    tracker.scheduledDelayMs = 0;
    return true;
  }

  public isRasterSourceRecoveryComplete(sourceId: string): boolean {
    const tracker = this.#rasterRecoveries.get(sourceId);
    return tracker?.pendingTiles.size === 0 && !tracker.hasUnscopedFailure;
  }

  public handleRasterSourceRecovered(sourceId: string): void {
    if (this.#pendingDirectFallbacks.delete(sourceId)) {
      this.#staleRendererTileUrls.delete(sourceId);
      this.logger.log({
        level: 'info',
        name: 'satellite.imagery.alternative-provider-completed',
        data: { sourceId },
      });
      if (this.#satelliteRenderingMode === 'auto') {
        mapLayerStore.setState({ automaticAlternativeProviderState: 'active' });
      }
    }
    this.cancelRasterRecovery(sourceId);
  }

  public isExpectedRasterCancellation(event: MapLibreErrorEvent): boolean {
    if (Date.now() > this.#expectedRasterCancellationUntil) return false;
    const sourceId = sourceIdFromError(event);
    return (
      sourceId === null ||
      rasterSlots.some((slot) => slot.sourceId === sourceId) ||
      sourceId.startsWith(sentinelMosaicIdPrefixes.source)
    );
  }
  /**
   * Loads stored layer preferences once per controller. Later callers, such as a shared
   * basemap link that must override the stored choice, await the same restoration.
   */
  public restorePersistedState(): Promise<void> {
    this.#persistedStateRestore ??= this.loadPersistedState();
    return this.#persistedStateRestore;
  }

  private async loadPersistedState(): Promise<void> {
    try {
      const persisted = await this.preferences.loadMapLayerPreferences();
      const normalizedVisibility = this.normalizeImageryVisibility(
        persisted.visibility,
      );
      this.#naturalFeaturePatternsByMode = {
        flat: normalizedVisibility['natural-feature-patterns'],
        terrain: persisted.naturalFeaturePatternsIn3d,
      };
      const visibility = {
        ...normalizedVisibility,
        'natural-feature-patterns':
          this.#naturalFeaturePatternsByMode[this.#terrainMode],
      };
      this.#renderingTuning = { ...persisted.renderingTuning };
      this.#satelliteRenderingMode = persisted.satelliteRenderingMode;
      this.#terrainOverlayPreferences = { ...persisted.terrainOverlays };
      this.#sunShadowEnabled = persisted.reliefShadingStyle === 'sun-shadows';
      this.#sunShadowNoticePending = persisted.sunShadowNoticePending;
      this.#sunShadowStartTime = persisted.sunShadowStartTime;
      // The session may have opened on the default start time before this load finished.
      if (!this.#sunShadowInstantChosen) this.#sunShadowInstantIsSessionStart = true;
      mapLayerStore.setState({
        visibility,
        openStreetMapOpacity: persisted.openStreetMapOpacity,
        importedTrackOpacity: persisted.importedTrackOpacity,
        trackTimeMarkers: persisted.trackTimeMarkers,
        borderZones: persisted.borderZones,
        alwaysShowBorderZones: persisted.alwaysShowBorderZones,
        weatherMap: {
          ...mapLayerStore.getState().weatherMap,
          opacity: persisted.weatherMapOpacity,
        },
        satelliteRenderingMode: persisted.satelliteRenderingMode,
        satelliteRenderingTuning: { ...persisted.renderingTuning },
        layerProblem: null,
        sunShadow: {
          ...mapLayerStore.getState().sunShadow,
          enabled: this.#sunShadowEnabled,
          noticePending: this.#sunShadowNoticePending,
          startTime: this.#sunShadowStartTime,
        },
      });
      this.applyBaseLayerVisibility();
      this.reconcileTerrainOverlays();
      this.applyMapVisualMode();
      this.reconcileImportedTrack();
      this.reconcileImportedTrackHighlight();
      this.reconcileImportedTrackTrace();
      if (normalizedVisibility !== persisted.visibility) this.persistStableState();
    } catch {
      this.logger.log({
        level: 'warn',
        name: 'storage.map-layers.load-failed',
      });
    }
  }

  public getRenderingTuning(): SatelliteRenderingTuning {
    return { ...this.#renderingTuning };
  }

  public getRenderingMode(): SatelliteRenderingMode {
    return this.#satelliteRenderingMode;
  }

  /**
   * Raster tiles for showing a scene on a map this controller does not own, such as a
   * comparison pane: `tileUrl` follows the persisted rendering mode and imagery tuning,
   * and `directTileUrl` is the browser-rendered visual COG that `auto` mode switches to
   * on throttling. Registers the scene with the direct COG protocol. Returns null for a
   * scene without a Sentinel-2 L2A visual COG.
   */
  public createSceneRasterTiles(
    scene: SatelliteScene,
  ): SatelliteSceneRasterTiles | null {
    if (scene.visualAsset.kind !== 'sentinel-l2a') return null;
    const sceneKey = satelliteSceneKey(scene);
    this.satelliteCogTiles.registerScene(sceneKey, scene.visualAsset);
    const directTileUrl = this.satelliteCogTiles.createTileUrl(sceneKey);
    const renderingMode = this.#satelliteRenderingMode;
    return {
      tileUrl:
        renderingMode === 'direct'
          ? directTileUrl
          : this.createTileUrl(scene.visualAsset.itemHref),
      directTileUrl,
      renderingMode,
      tileSize: this.renderer.tileSize,
      minzoom: this.renderer.minZoom,
      maxzoom: this.renderer.maxZoom,
      attribution: this.renderer.attribution,
    };
  }

  public async setRenderingMode(
    mode: SatelliteRenderingMode,
    signal: AbortSignal,
  ): Promise<SatelliteImageryCommandResult> {
    if (mode === this.#satelliteRenderingMode) return { status: 'success' };
    this.#satelliteRenderingMode = mode;
    mapLayerStore.setState({
      satelliteRenderingMode: mode,
      ...(mode === 'auto'
        ? {}
        : { automaticAlternativeProviderState: 'inactive' as const }),
      layerProblem: null,
    });
    // Rendering mode is a durable user choice, not a property of one successful scene.
    // Save it before a potentially long local render so reload preserves the selection.
    this.persistStableState();
    const mosaic = this.currentMosaic();
    if (mosaic !== null) {
      return this.runMosaicApplication(
        mosaic.scenes,
        mosaic.viewport,
        mosaic.selectedDate,
        signal,
        true,
      );
    }
    const sceneToRestart = this.#stagingScene ?? this.#appliedScene;
    if (sceneToRestart === null) {
      return { status: 'success' };
    }
    // Provider modes must never share the map. Remove the current raster before the
    // replacement starts; the vector style remains fully visible until new data arrives.
    const result = await this.runSceneApplication(sceneToRestart, signal, true, true);
    if (result.status === 'success') {
      this.logger.log({
        level: 'info',
        name: 'satellite.imagery.rendering-mode-changed',
        data: { status: mode },
      });
    }
    return result;
  }

  /** The mosaic being applied, else the drawn one; null without a mosaic. */
  private currentMosaic(): Extract<
    TrackVideoSentinelImagery,
    { kind: 'mosaic' }
  > | null {
    const scenes =
      this.#mosaicApplicationScenes ??
      [...this.#mosaicEntries.values()].map((entry) => entry.scene);
    if (
      scenes.length === 0 ||
      this.#mosaicViewport === null ||
      this.#mosaicSelectedDate === null
    ) {
      return null;
    }
    return {
      kind: 'mosaic',
      scenes,
      viewport: this.#mosaicViewport,
      selectedDate: this.#mosaicSelectedDate,
    };
  }

  public getTerrainOverlayPreferences(): TerrainOverlayPreferences {
    return { ...this.#terrainOverlayPreferences };
  }

  /**
   * Reads the imported track and the relief and isolines as the main map draws them,
   * once per comparison pane style. Focus, highlight, and trace overlays stay here.
   */
  public createComparisonOverlays(): SatelliteComparisonOverlays {
    const { visibility, importedTrackOpacity } = mapLayerStore.getState();
    const preferences = this.#terrainOverlayPreferences;
    return {
      importedTrack: {
        geometry: this.#importedTrackGeometry,
        endpoints: createImportedTrackEndpointCollection(this.#importedTrackEndpoints),
        opacity: importedTrackOpacity,
        visible: visibility['imported-tracks'],
      },
      terrain: {
        demSource: createTerrainDemSource(this.terrain, preferences.demTileSize),
        contourSource: createTerrainContourSource(
          this.terrain,
          this.contourTiles.createTileUrl(preferences.contourIntervalMeters),
        ),
        contourMinZoom: this.terrain.overlays.contourMinZoom,
        reliefVisible: visibility['terrain-relief'],
        isolinesVisible: visibility['elevation-isolines'],
      },
    };
  }

  /** Reads what the main map draws, for a track video window; see `TrackVideoMapContent`. */
  public createTrackVideoMapContent(): TrackVideoMapContent {
    const { openStreetMapOpacity, importedTrackOpacity } = mapLayerStore.getState();
    const visibility = this.visibilityWithoutWeatherMap();
    // A scene still loading is the one the main map is about to show.
    const scene = this.#stagingScene ?? this.#appliedScene;
    return {
      visibility,
      openStreetMapOpacity,
      importedTrackOpacity,
      importedTrackGeometry: this.#importedTrackGeometry,
      importedTrackEndpoints: this.#importedTrackEndpoints,
      importedTrackTimeLabels: this.#importedTrackTimeLabels,
      importedTrackHighlightSegments: this.#importedTrackHighlightSegments,
      savedMarkers: this.#savedMarkers,
      trackMarkers: this.#trackMarkers,
      borderZones: { ...this.#borderZones },
      sentinel: !visibility['satellite-imagery']
        ? null
        : (this.currentMosaic() ?? (scene === null ? null : { kind: 'scene', scene })),
    };
  }

  /**
   * Shows the main map's `content` in a track video window's controller. Call it after
   * `restorePersistedState` and before `attach`, which draws it; the visibility and
   * opacities replace the stored ones in this window's store.
   */
  public showTrackVideoMapContent(content: TrackVideoMapContent): void {
    mapLayerStore.setState({
      visibility: content.visibility,
      openStreetMapOpacity: content.openStreetMapOpacity,
      importedTrackOpacity: content.importedTrackOpacity,
    });
    this.#importedTrackGeometry = content.importedTrackGeometry;
    this.#importedTrackEndpoints = content.importedTrackEndpoints;
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrack);
    this.#currentGeoJsonSources.delete(mapSourceIds.importedTrackEndpoints);
    this.setImportedTrackTimeLabels(content.importedTrackTimeLabels);
    this.setImportedTrackHighlight(content.importedTrackHighlightSegments);
    this.setSavedMarkers(content.savedMarkers);
    this.setTrackMarkers(content.trackMarkers);
    this.setBorderZones('track', content.borderZones.track);
    this.setBorderZones('viewport', content.borderZones.viewport);
  }

  /** Applies the main map's Sentinel scene or mosaic once the window's map has started. */
  public async applyTrackVideoSentinel(
    sentinel: TrackVideoSentinelImagery | null,
    signal: AbortSignal,
  ): Promise<SatelliteImageryCommandResult> {
    if (sentinel === null) return { status: 'success' };
    if (sentinel.kind === 'scene') return this.applyScene(sentinel.scene, signal);
    const begun = this.beginMosaic(sentinel.selectedDate, sentinel.viewport);
    if (begun.status !== 'success') return begun;
    return this.applyMosaic(
      sentinel.scenes,
      sentinel.viewport,
      sentinel.selectedDate,
      signal,
    );
  }

  public setTerrainOverlayPreferences(
    value: TerrainOverlayPreferences,
  ): TerrainOverlayCommandResult {
    if (!supportedContourIntervals.includes(value.contourIntervalMeters)) {
      return this.terrainOverlayFailure('unsupported-contour-interval');
    }
    const previous = this.#terrainOverlayPreferences;
    this.#terrainOverlayPreferences = { ...value };
    this.#contourFailureReported = false;
    if (this.#map === null) {
      mapLayerStore.setState({
        terrainOverlays: {
          initialized: false,
          preferences: { ...value },
          problem: null,
        },
      });
      this.persistStableState();
      return { status: 'success' };
    }
    const result = this.reconcileTerrainOverlays();
    if (result.status === 'success') {
      this.persistStableState();
    } else {
      this.#terrainOverlayPreferences = previous;
      this.reconcileTerrainOverlays();
    }
    return result;
  }

  public async setRenderingTuning(
    tuning: SatelliteRenderingTuning,
    signal: AbortSignal,
  ): Promise<SatelliteImageryCommandResult> {
    if (
      !Number.isFinite(tuning.reflectanceMax) ||
      tuning.reflectanceMax < 2_000 ||
      tuning.reflectanceMax > 15_000 ||
      !Number.isFinite(tuning.gamma) ||
      tuning.gamma < 0.3 ||
      tuning.gamma > 4 ||
      !Number.isFinite(tuning.saturation) ||
      tuning.saturation < 0 ||
      tuning.saturation > 5
    ) {
      return { status: 'failed', problem: { code: 'tuning-out-of-range' } };
    }
    const previousTuning = this.#renderingTuning;
    this.#renderingTuning = { ...tuning };
    mapLayerStore.setState({
      satelliteRenderingTuning: { ...tuning },
      layerProblem: null,
    });
    if (this.#appliedScene === null) {
      this.persistStableState();
      return { status: 'success' };
    }
    const result = await this.runSceneApplication(
      this.#appliedScene,
      signal,
      false,
      false,
    );
    if (result.status === 'failed') {
      this.#renderingTuning = previousTuning;
      mapLayerStore.setState({ satelliteRenderingTuning: { ...previousTuning } });
    }
    if (result.status === 'success') this.persistStableState();
    return result;
  }

  private async applySceneInternal(
    scene: SatelliteScene,
    signal: AbortSignal,
    persist: boolean,
    replaceCurrentScene: boolean,
  ): Promise<SatelliteImageryCommandResult> {
    this.cancelRasterRecovery();
    const map = this.#map;
    const sceneKey = satelliteSceneKey(scene);
    if (map === null) return this.applyFailure(sceneKey, { code: 'map-not-ready' });
    if (scene.visualAsset.kind !== 'sentinel-l2a') {
      return this.applyFailure(sceneKey, { code: 'unsupported-asset' });
    }

    const previousSceneKey =
      replaceCurrentScene || this.#appliedScene === null
        ? null
        : satelliteSceneKey(this.#appliedScene);
    const sequence = ++this.#applySequence;
    if (replaceCurrentScene) {
      for (const rasterSlot of rasterSlots) {
        this.cancelRasterRecovery(rasterSlot.sourceId);
        this.removeSlot(map, rasterSlot);
      }
      this.removeFootprint(map);
      this.#activeSlot = null;
      this.#appliedScene = null;
      this.reconcileTerrainOverlays();
      this.applyMapVisualMode();
      if (persist) this.persistStableState();
    }
    this.#stagingScene = scene;
    const operation = new SentinelQueryOperation(
      this.idGenerator.generate(),
      this.diagnostics,
    );
    const startedAt = Date.now();
    mapLayerStore.setState({
      appliedImagery: {
        status: 'loading',
        sceneKey,
        previousSceneKey,
        stage: 'preparing',
        startedAt,
      },
      layerProblem: null,
    });

    const slot = this.#activeSlot === rasterSlots[0] ? rasterSlots[1] : rasterSlots[0];
    this.#stagingSourceId = slot.sourceId;
    this.applyMapVisualMode();
    try {
      operation.beginStep('select-visual-asset');
      this.satelliteCogTiles.registerScene(sceneKey, scene.visualAsset);
      const directFallbackUrl = this.satelliteCogTiles.createTileUrl(sceneKey);
      const forceDirectRendering = this.#satelliteRenderingMode === 'direct';
      const tileUrl = forceDirectRendering
        ? directFallbackUrl
        : this.createTileUrl(scene.visualAsset.itemHref);
      const bounds = satelliteSceneBounds(scene);
      operation.completeStep();
      operation.beginStep('decode-reproject');
      this.updateLoadingProgress(
        sceneKey,
        previousSceneKey,
        'requesting-tiles',
        startedAt,
      );
      this.removeSlot(map, slot);
      // A cached or intercepted failure can fire synchronously from addSource. Register
      // recovery state first so even that earliest 429/status-zero event can switch.
      this.#directFallbackUrls.set(slot.sourceId, directFallbackUrl);
      this.#rasterTileUrls.set(slot.sourceId, tileUrl);
      this.#waitingForRasterData.add(slot.sourceId);
      if (forceDirectRendering) this.#directFallbackSources.add(slot.sourceId);
      else this.#directFallbackSources.delete(slot.sourceId);
      map.addSource(slot.sourceId, {
        type: 'raster',
        tiles: [tileUrl],
        tileSize: this.renderer.tileSize,
        minzoom: this.renderer.minZoom,
        maxzoom: this.renderer.maxZoom,
        bounds,
        attribution: this.renderer.attribution,
      });
      map.addLayer(
        {
          id: slot.layerId,
          type: 'raster',
          source: slot.sourceId,
          layout: { visibility: 'visible' },
          paint: { ...sentinelRasterPaint },
        },
        mapInsertionPoints.satelliteBeforeLayerId,
      );
      this.updateLoadingProgress(sceneKey, previousSceneKey, 'rendering', startedAt);
      await this.waitForSource(map, slot.sourceId, signal);
      if (sequence !== this.#applySequence || this.#map !== map) {
        throw new DOMException('Superseded imagery application.', 'AbortError');
      }
      operation.completeStep();
      operation.beginStep('apply-imagery');
      this.updateLoadingProgress(sceneKey, previousSceneKey, 'finalizing', startedAt);
      const state = mapLayerStore.getState();
      map.setPaintProperty(slot.layerId, 'raster-opacity', 1);
      this.updateFootprint(map, scene);
      if (!state.visibility['scene-footprint']) {
        map.setLayoutProperty(sentinelMapLayerIds.footprint, 'visibility', 'none');
      }
      if (this.#activeSlot !== null) {
        this.cancelRasterRecovery(this.#activeSlot.sourceId);
        this.removeSlot(map, this.#activeSlot);
      }
      this.#activeSlot = slot;
      this.startProgressiveRasterRendering(map, slot.sourceId);
      this.#progressiveRasterSourceId = null;
      this.#stagingSourceId = null;
      this.#stagingScene = null;
      this.#appliedScene = scene;
      mapLayerStore.setState({
        appliedImagery: { status: 'ready', sceneKey, sceneId: scene.id, visible: true },
        automaticAlternativeProviderState:
          this.#satelliteRenderingMode === 'auto' &&
          this.#directFallbackSources.has(slot.sourceId)
            ? 'active'
            : 'inactive',
        visibility: {
          ...state.visibility,
          'google-satellite': false,
          'bing-satellite': false,
          'esri-satellite': false,
          'satellite-imagery': true,
          'napr-orthophoto': false,
        },
        layerProblem: null,
      });
      this.applyBaseLayerVisibility();
      this.reconcileTerrainOverlays();
      this.applyMapVisualMode();
      operation.complete();
      if (persist) this.persistStableState();
      this.logger.log({
        level: 'info',
        name: 'satellite.imagery.applied',
        data: { sceneId: scene.id, status: 'ready' },
      });
      return { status: 'success' };
    } catch (error) {
      // A newer request can reuse the same inactive slot before this rejected
      // continuation runs. Only the current request may remove that shared slot.
      if (sequence === this.#applySequence) {
        this.cancelRasterRecovery(slot.sourceId);
        this.#stagingSourceId = null;
        this.#stagingScene = null;
        this.removeSlot(map, slot);
        this.applyMapVisualMode();
      }
      if (signal.aborted || error instanceof DOMException) {
        operation.cancel();
        return { status: 'cancelled' };
      }
      operation.fail();
      return this.applyFailure(
        sceneKey,
        error instanceof SentinelRasterLoadError
          ? error.problem
          : { code: 'scene-render-failed' },
        previousSceneKey,
      );
    }
  }

  private async runSceneApplication(
    scene: SatelliteScene,
    callerSignal: AbortSignal,
    persist: boolean,
    replaceCurrentScene: boolean,
  ): Promise<SatelliteImageryCommandResult> {
    // A new scene is drawn from its first tile, so Sentinel must be the visible imagery
    // before loading starts. Otherwise a Vector OSM preset keeps the vector paints, whose
    // opaque land cover hides the arriving tiles until the whole scene has loaded. A
    // tuning replacement keeps a hidden scene hidden: if it fails, the kept raster is
    // still hidden, and satellite paints would leave the map without land cover.
    const visibility = mapLayerStore.getState().visibility;
    if (
      (replaceCurrentScene && !visibility['satellite-imagery']) ||
      staticSatelliteLayerIds.some((layerId) => visibility[layerId])
    ) {
      mapLayerStore.setState({
        visibility: {
          ...visibility,
          'google-satellite': false,
          'bing-satellite': false,
          'esri-satellite': false,
          'napr-orthophoto': false,
          'satellite-imagery': true,
        },
      });
      this.applyBaseLayerVisibility();
    }
    this.#activeApplyController?.abort();
    const controller = new AbortController();
    this.#activeApplyController = controller;
    const abortFromCaller = () => {
      controller.abort();
    };
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', abortFromCaller, { once: true });
    try {
      return await this.applySceneInternal(
        scene,
        controller.signal,
        persist,
        replaceCurrentScene,
      );
    } finally {
      callerSignal.removeEventListener('abort', abortFromCaller);
      if (this.#activeApplyController === controller) {
        this.#activeApplyController = null;
      }
    }
  }

  public fitFootprint(): SatelliteImageryCommandResult {
    const map = this.#map;
    const scene = this.#appliedScene;
    if (map === null || scene === null) {
      return { status: 'failed', problem: { code: 'no-applied-scene' } };
    }
    const bounds = satelliteSceneBounds(scene);
    map.fitBounds(
      [
        [bounds[0], bounds[1]],
        [bounds[2], bounds[3]],
      ],
      {
        padding: 56,
        duration: 500,
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      },
    );
    this.logger.log({ level: 'info', name: 'satellite.footprint.fit-requested' });
    return { status: 'success' };
  }

  private async runMosaicApplication(
    scenes: readonly SatelliteScene[],
    viewport: SatelliteSearchViewport,
    selectedDate: string,
    callerSignal: AbortSignal,
    forceReplacement: boolean,
  ): Promise<SatelliteImageryCommandResult> {
    this.#pendingMosaicSourceIds.clear();
    this.#mosaicApplyController?.abort();
    const controller = new AbortController();
    this.#mosaicApplyController = controller;
    this.#mosaicApplicationScenes = scenes;
    const abortFromCaller = () => {
      controller.abort();
    };
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', abortFromCaller, { once: true });
    try {
      return await this.applyMosaicInternal(
        scenes,
        viewport,
        selectedDate,
        controller.signal,
        forceReplacement,
      );
    } finally {
      callerSignal.removeEventListener('abort', abortFromCaller);
      if (this.#mosaicApplyController === controller) {
        this.#mosaicApplyController = null;
        this.#mosaicApplicationScenes = null;
      }
    }
  }

  private async applyMosaicInternal(
    scenes: readonly SatelliteScene[],
    viewport: SatelliteSearchViewport,
    selectedDate: string,
    signal: AbortSignal,
    forceReplacement: boolean,
  ): Promise<SatelliteImageryCommandResult> {
    const map = this.#map;
    if (map === null) {
      return this.failMosaic(selectedDate, viewport, { code: 'map-not-ready' });
    }
    this.#mosaicSelectedDate = selectedDate;
    this.#mosaicViewport = viewport;
    const sequence = ++this.#mosaicSequence;
    const desiredByBounds = new Map<string, SatelliteScene>();
    let firstFailure: SatelliteImageryProblem | null = null;

    for (const scene of scenes) {
      try {
        const boundsKey = satelliteSceneBoundsKey(scene);
        if (!desiredByBounds.has(boundsKey)) desiredByBounds.set(boundsKey, scene);
      } catch {
        firstFailure ??= { code: 'unrenderable-geometry' };
      }
    }

    if (desiredByBounds.size > maximumSatelliteMosaicSceneCount) {
      return this.failMosaic(selectedDate, viewport, { code: 'too-many-scenes' });
    }
    const renderedExistingSourceIds = new Set<string>();
    let renderedSceneCount = 0;
    for (const [boundsKey, scene] of desiredByBounds) {
      const existing = this.#mosaicEntries.get(boundsKey);
      if (forceReplacement || existing?.sceneKey !== satelliteSceneKey(scene)) {
        continue;
      }
      try {
        if (
          map.isSourceLoaded(existing.slot.sourceId) &&
          (!this.#rasterRecoveries.has(existing.slot.sourceId) ||
            this.isRasterSourceRecoveryComplete(existing.slot.sourceId))
        ) {
          renderedExistingSourceIds.add(existing.slot.sourceId);
          renderedSceneCount += 1;
        }
      } catch {
        // A concurrent style replacement can temporarily remove the retained source.
      }
    }
    const publishRenderProgress = () => {
      if (sequence !== this.#mosaicSequence) return;
      this.publishMosaicSnapshot('loading', selectedDate, viewport, undefined, {
        renderedSceneCount,
        totalSceneCount: desiredByBounds.size,
      });
    };
    publishRenderProgress();

    const readinessTasks: Promise<void>[] = [];
    const desiredNativeEntries: MosaicRasterEntry[] = [];
    for (const [boundsKey, scene] of desiredByBounds) {
      if (signal.aborted || sequence !== this.#mosaicSequence) break;
      const existing = this.#mosaicEntries.get(boundsKey);
      const sceneKey = satelliteSceneKey(scene);
      if (!forceReplacement && existing?.sceneKey === sceneKey) {
        desiredNativeEntries.push(existing);
        if (!renderedExistingSourceIds.has(existing.slot.sourceId)) {
          this.#pendingMosaicSourceIds.add(existing.slot.sourceId);
          readinessTasks.push(
            this.waitForSource(map, existing.slot.sourceId, signal, 'loaded')
              .then(() => {
                if (sequence !== this.#mosaicSequence || this.#map !== map) {
                  throw new DOMException(
                    'Superseded mosaic application.',
                    'AbortError',
                  );
                }
                renderedExistingSourceIds.add(existing.slot.sourceId);
                renderedSceneCount += 1;
                publishRenderProgress();
              })
              .catch((error: unknown) => {
                if (!isAborted(signal, error)) {
                  firstFailure ??=
                    error instanceof SentinelRasterLoadError
                      ? error.problem
                      : { code: 'mosaic-render-failed' };
                }
                publishRenderProgress();
              })
              .finally(() => {
                if (sequence === this.#mosaicSequence) {
                  this.#pendingMosaicSourceIds.delete(existing.slot.sourceId);
                }
              }),
          );
        }
        continue;
      }

      const suffix = String(++this.#mosaicIdSequence);
      const staged: MosaicRasterEntry = {
        boundsKey,
        scene,
        sceneKey,
        slot: {
          sourceId: `${sentinelMosaicIdPrefixes.source}${suffix}`,
          layerId: `${sentinelMosaicIdPrefixes.layer}${suffix}`,
        },
      };
      this.#stagingMosaicEntries.set(staged.slot.sourceId, staged);
      try {
        this.addMosaicNativeSource(map, staged);
      } catch (error) {
        this.#stagingMosaicEntries.delete(staged.slot.sourceId);
        this.cancelRasterRecovery(staged.slot.sourceId);
        this.removeSlot(map, staged.slot);
        firstFailure ??=
          error instanceof SentinelRasterLoadError
            ? error.problem
            : { code: 'mosaic-render-failed' };
        continue;
      }
      desiredNativeEntries.push(staged);
      this.#pendingMosaicSourceIds.add(staged.slot.sourceId);
      readinessTasks.push(
        this.waitForSource(map, staged.slot.sourceId, signal, 'loaded')
          .then(() => {
            if (sequence !== this.#mosaicSequence || this.#map !== map) {
              throw new DOMException('Superseded mosaic application.', 'AbortError');
            }
            this.#stagingMosaicEntries.delete(staged.slot.sourceId);
            this.#mosaicEntries.set(boundsKey, staged);
            if (existing !== undefined) {
              this.cancelRasterRecovery(existing.slot.sourceId);
              this.removeSlot(map, existing.slot);
            }
            renderedSceneCount += 1;
            publishRenderProgress();
          })
          .catch((error: unknown) => {
            this.#stagingMosaicEntries.delete(staged.slot.sourceId);
            this.cancelRasterRecovery(staged.slot.sourceId);
            this.removeSlot(map, staged.slot);
            if (!isAborted(signal, error)) {
              firstFailure ??=
                error instanceof SentinelRasterLoadError
                  ? error.problem
                  : { code: 'mosaic-render-failed' };
            }
            publishRenderProgress();
          })
          .finally(() => {
            if (sequence === this.#mosaicSequence) {
              this.#pendingMosaicSourceIds.delete(staged.slot.sourceId);
            }
          }),
      );
    }

    for (const entry of desiredNativeEntries.toReversed()) {
      if (map.getLayer(entry.slot.layerId) !== undefined) {
        map.moveLayer(entry.slot.layerId, mapInsertionPoints.satelliteBeforeLayerId);
      }
    }
    await Promise.all(readinessTasks);
    if (signal.aborted || sequence !== this.#mosaicSequence || this.#map !== map) {
      publishRenderProgress();
      return { status: 'cancelled' };
    }

    for (const [boundsKey, entry] of this.#mosaicEntries) {
      if (desiredByBounds.has(boundsKey)) continue;
      this.cancelRasterRecovery(entry.slot.sourceId);
      this.removeSlot(map, entry.slot);
      this.#mosaicEntries.delete(boundsKey);
    }

    const orderedEntries: MosaicRasterEntry[] = [];
    for (const boundsKey of desiredByBounds.keys()) {
      const entry = this.#mosaicEntries.get(boundsKey);
      if (entry !== undefined) orderedEntries.push(entry);
    }
    this.#mosaicEntries.clear();
    for (const entry of orderedEntries) {
      this.#mosaicEntries.set(entry.boundsKey, entry);
    }
    this.orderMosaicLayers(map);

    if (this.#mosaicEntries.size > 0) {
      const state = mapLayerStore.getState();
      mapLayerStore.setState({
        visibility: {
          ...state.visibility,
          'google-satellite': false,
          'bing-satellite': false,
          'esri-satellite': false,
          'napr-orthophoto': false,
          'satellite-imagery': true,
        },
        automaticAlternativeProviderState:
          this.#satelliteRenderingMode === 'auto' &&
          [...this.#mosaicEntries.values()].some((entry) =>
            this.#directFallbackSources.has(entry.slot.sourceId),
          )
            ? 'active'
            : 'inactive',
      });
      for (const entry of this.#mosaicEntries.values()) {
        if (map.getLayer(entry.slot.layerId) !== undefined) {
          map.setLayoutProperty(entry.slot.layerId, 'visibility', 'visible');
        }
      }
    }
    this.applyBaseLayerVisibility();
    this.reconcileTerrainOverlays();
    this.applyMapVisualMode();

    if (firstFailure !== null) {
      this.publishMosaicSnapshot('failed', selectedDate, viewport, firstFailure);
      this.applyMapVisualMode();
      return { status: 'failed', problem: firstFailure };
    }
    this.publishMosaicSnapshot('ready', selectedDate, viewport);
    this.applyMapVisualMode();
    return { status: 'success' };
  }

  private addMosaicNativeSource(map: MapLibreMap, entry: MosaicRasterEntry): void {
    if (entry.scene.visualAsset.kind !== 'sentinel-l2a') {
      throw new SentinelRasterLoadError({ code: 'unsupported-asset' });
    }
    this.satelliteCogTiles.registerScene(entry.sceneKey, entry.scene.visualAsset);
    const directFallbackUrl = this.satelliteCogTiles.createTileUrl(entry.sceneKey);
    const forceDirectRendering = this.#satelliteRenderingMode === 'direct';
    const tileUrl = forceDirectRendering
      ? directFallbackUrl
      : this.createTileUrl(entry.scene.visualAsset.itemHref);
    this.removeSlot(map, entry.slot);
    this.#directFallbackUrls.set(entry.slot.sourceId, directFallbackUrl);
    this.#rasterTileUrls.set(entry.slot.sourceId, tileUrl);
    this.#waitingForRasterData.add(entry.slot.sourceId);
    if (forceDirectRendering) this.#directFallbackSources.add(entry.slot.sourceId);
    else this.#directFallbackSources.delete(entry.slot.sourceId);
    map.addSource(entry.slot.sourceId, {
      type: 'raster',
      tiles: [tileUrl],
      tileSize: this.renderer.tileSize,
      minzoom: this.renderer.minZoom,
      maxzoom: this.renderer.maxZoom,
      bounds: satelliteSceneBounds(entry.scene),
      attribution: this.renderer.attribution,
    });
    map.addLayer(
      {
        id: entry.slot.layerId,
        type: 'raster',
        source: entry.slot.sourceId,
        layout: {
          visibility: mapLayerStore.getState().visibility['satellite-imagery']
            ? 'visible'
            : 'none',
        },
        paint: { ...sentinelRasterPaint },
      },
      mapInsertionPoints.satelliteBeforeLayerId,
    );
  }

  private publishMosaicSnapshot(
    status: 'loading' | 'ready' | 'failed',
    selectedDate: string,
    viewport: SatelliteSearchViewport,
    problem?: SatelliteImageryProblem,
    renderProgress: SatelliteMosaicRenderProgress | null = null,
  ): void {
    const sceneKeys = [...this.#mosaicEntries.values()].map((entry) => entry.sceneKey);
    let oldestAcquisitionDate: string | null = null;
    for (const entry of this.#mosaicEntries.values()) {
      const acquisitionDate = entry.scene.acquiredAt.slice(0, 10);
      if (oldestAcquisitionDate === null || acquisitionDate < oldestAcquisitionDate) {
        oldestAcquisitionDate = acquisitionDate;
      }
    }
    const coveragePercent = calculateSatelliteMosaicCoveragePercent(
      viewport,
      [...this.#mosaicEntries.values()].map((entry) => entry.scene),
    );
    const fields = {
      selectedDate,
      sceneKeys,
      coveragePercent,
      oldestAcquisitionDate,
    };
    if (status === 'loading') {
      mapLayerStore.setState({
        appliedMosaic: { status, ...fields, renderProgress },
      });
      return;
    }
    if (status === 'failed') {
      mapLayerStore.setState({
        appliedMosaic: {
          status,
          ...fields,
          problem: problem ?? { code: 'mosaic-render-failed' },
        },
      });
      return;
    }
    mapLayerStore.setState({
      appliedMosaic: { status, ...fields },
    });
  }

  private pruneMosaicEntries(viewport: SatelliteSearchViewport): void {
    const map = this.#map;
    const { west, south, east, north } = viewport.bounds;
    for (const [boundsKey, entry] of this.#mosaicEntries) {
      const [sceneWest, sceneSouth, sceneEast, sceneNorth] = satelliteSceneBounds(
        entry.scene,
      );
      const intersectsViewport =
        sceneWest < east &&
        sceneEast > west &&
        sceneSouth < north &&
        sceneNorth > south;
      if (intersectsViewport) continue;
      this.cancelRasterRecovery(entry.slot.sourceId);
      if (map !== null) this.removeSlot(map, entry.slot);
      this.#mosaicEntries.delete(boundsKey);
    }
  }

  private orderMosaicLayers(map: MapLibreMap): void {
    const entriesByBounds = new Map<string, MosaicRasterEntry>();
    for (const entry of this.#mosaicEntries.values()) {
      entriesByBounds.set(entry.boundsKey, entry);
    }
    for (const entry of this.#stagingMosaicEntries.values()) {
      entriesByBounds.set(entry.boundsKey, entry);
    }
    const newestFirst = [...entriesByBounds.values()].sort((left, right) => {
      if (left.scene.acquiredAt !== right.scene.acquiredAt) {
        return left.scene.acquiredAt < right.scene.acquiredAt ? 1 : -1;
      }
      return left.sceneKey.localeCompare(right.sceneKey, 'en');
    });
    // MapLibre marks the style changed on every moveLayer, which emits another
    // styledata event; only out-of-place layers may move or the map re-renders forever.
    const layerOrder = map.getLayersOrder();
    let beforeId: string = mapInsertionPoints.satelliteBeforeLayerId;
    for (const entry of newestFirst) {
      const layerId = entry.slot.layerId;
      const index = layerOrder.indexOf(layerId);
      if (index < 0) continue;
      if (layerOrder[index + 1] !== beforeId) {
        map.moveLayer(layerId, beforeId);
        layerOrder.splice(index, 1);
        const beforeIndex = layerOrder.indexOf(beforeId);
        layerOrder.splice(
          beforeIndex < 0 ? layerOrder.length : beforeIndex,
          0,
          layerId,
        );
      }
      beforeId = layerId;
    }
  }

  private reconcileMosaicEntries(): void {
    const map = this.#map;
    if (map === null || this.#mosaicEntries.size === 0) return;
    let firstFailure: SatelliteImageryProblem | null = null;
    let restored = false;
    for (const [boundsKey, entry] of this.#mosaicEntries) {
      const hasSource = map.getSource(entry.slot.sourceId) !== undefined;
      const hasLayer = map.getLayer(entry.slot.layerId) !== undefined;
      if (hasSource && hasLayer) continue;
      restored = true;
      try {
        this.removeSlot(map, entry.slot);
        this.addMosaicNativeSource(map, entry);
      } catch {
        this.removeSlot(map, entry.slot);
        this.#mosaicEntries.delete(boundsKey);
        firstFailure ??= { code: 'mosaic-restore-failed' };
      }
    }
    if (restored) this.orderMosaicLayers(map);
    if (
      firstFailure !== null &&
      this.#mosaicSelectedDate !== null &&
      this.#mosaicViewport !== null
    ) {
      this.publishMosaicSnapshot(
        'failed',
        this.#mosaicSelectedDate,
        this.#mosaicViewport,
        firstFailure,
      );
    }
  }

  private createTileUrl(itemUrl: string): string {
    const rendererUrl = this.renderer.tileUrlTemplate
      .replace('{itemUrl}', encodeURIComponent(itemUrl))
      .replaceAll(
        '{reflectanceMax}',
        String(Math.round(this.#renderingTuning.reflectanceMax)),
      )
      .replace('{gamma}', this.#renderingTuning.gamma.toFixed(2))
      .replace('{saturation}', this.#renderingTuning.saturation.toFixed(2));
    const separator = rendererUrl.includes('?') ? '&' : '?';
    // TiTiler's CloudFront distribution caches a reflected CORS header without varying
    // by Origin. Partitioning otherwise identical tiles prevents one site from serving
    // another site's Access-Control-Allow-Origin value.
    return this.renderer.cachePartition === 'application-origin'
      ? `${rendererUrl}${separator}application_origin=${applicationOriginCacheKey()}`
      : rendererUrl;
  }

  private updateLoadingProgress(
    sceneKey: string,
    previousSceneKey: string | null,
    stage: Extract<
      ReturnType<typeof mapLayerStore.getState>['appliedImagery'],
      { readonly status: 'loading' }
    >['stage'],
    startedAt: number,
  ): void {
    mapLayerStore.setState({
      appliedImagery: {
        status: 'loading',
        sceneKey,
        previousSceneKey,
        stage,
        startedAt,
      },
    });
  }

  /** The layer visibility as chosen, with the relief the weather map hides shown again. */
  private visibilityWithoutWeatherMap(): Readonly<Record<LogicalMapLayerId, boolean>> {
    const { visibility } = mapLayerStore.getState();
    return this.#weatherSuppressedTerrainVisibility === null
      ? visibility
      : { ...visibility, ...this.#weatherSuppressedTerrainVisibility };
  }

  private persistStableState(): void {
    const state = mapLayerStore.getState();
    const visibility = this.visibilityWithoutWeatherMap();
    const {
      openStreetMapOpacity,
      importedTrackOpacity,
      trackTimeMarkers,
      borderZones,
      alwaysShowBorderZones,
      weatherMap,
    } = state;
    const renderingTuning = { ...this.#renderingTuning };
    void this.preferences
      .saveMapLayerPreferences({
        visibility: {
          ...visibility,
          'natural-feature-patterns': this.#naturalFeaturePatternsByMode.flat,
        },
        naturalFeaturePatternsIn3d: this.#naturalFeaturePatternsByMode.terrain,
        trackTimeMarkers,
        borderZones,
        alwaysShowBorderZones,
        openStreetMapOpacity,
        importedTrackOpacity,
        weatherMapOpacity: weatherMap.opacity,
        satelliteRenderingMode: this.#satelliteRenderingMode,
        renderingTuning,
        terrainOverlays: { ...this.#terrainOverlayPreferences },
        reliefShadingStyle: this.#sunShadowEnabled ? 'sun-shadows' : 'hillshade',
        sunShadowNoticePending: this.#sunShadowNoticePending,
        sunShadowStartTime: this.#sunShadowStartTime,
      })
      .catch(() => {
        this.logger.log({
          level: 'warn',
          name: 'storage.map-layers.save-failed',
        });
      });
  }
  private readonly handleStyleData = (): void => {
    this.reconcileSatelliteBasemapSource();
    this.reconcileMosaicEntries();
    this.reconcileTerrainOverlays();
    this.applyBaseLayerVisibility();
    this.applyMapVisualMode();
    this.reconcileWeatherMap();
    this.reconcileImportedTrack();
    this.reconcileImportedTrackHighlight();
    this.reconcileImportedTrackTrace();
    this.reconcilePlannedLines();
    this.reconcileBorderZones();
    this.reconcileStreetViewCoverage();
    this.reconcileTrackPointSelection();
    this.reconcileSavedMarkers();
  };

  private readonly handleTerrainDemSourceEvent = (event: MapSourceDataEvent): void => {
    if (event.sourceId === mapSourceIds.terrainDem) this.updateTerrainDemLoading();
  };

  /**
   * Also on `idle`, after late DEM tiles change the center elevation the sky and Sun color
   * were set for at the last settle.
   */
  private readonly handleTerrainDemStateChange = (): void => {
    this.syncTerrainMode();
    this.updateTerrainDemLoading();
    if (this.#sunShadowEnabled) this.handleSunShadowSkyChange();
  };

  private removeTerrainDemLoadingListeners(map: MapLibreMap): void {
    map.off('sourcedataloading', this.handleTerrainDemSourceEvent);
    map.off('sourcedata', this.handleTerrainDemSourceEvent);
    map.off('sourcedataabort', this.handleTerrainDemSourceEvent);
    map.off('terrain', this.handleTerrainDemStateChange);
    map.off('idle', this.handleTerrainDemStateChange);
  }

  /** True while the visible relief layer or 3D terrain still waits for provider DEM tiles. */
  private isTerrainDemLoading(): boolean {
    const map = this.#map;
    if (map?.getSource(mapSourceIds.terrainDem) === undefined) return false;
    const reliefVisible =
      mapLayerStore.getState().visibility['terrain-relief'] &&
      map.getLayer(terrainOverlayLayerIds.reliefShade) !== undefined;
    const inUse = reliefVisible || map.getTerrain() !== null;
    return inUse && !map.isSourceLoaded(mapSourceIds.terrainDem);
  }

  /**
   * Publishes `terrainDemLoading` only after loading persists for a short delay, so cached
   * pans do not flicker the status, and clears it as soon as the DEM is loaded or unused.
   */
  private updateTerrainDemLoading(): void {
    if (!this.isTerrainDemLoading()) {
      this.clearTerrainDemLoading();
      return;
    }
    if (
      this.#terrainDemLoadingTimer !== null ||
      mapLayerStore.getState().terrainDemLoading
    ) {
      return;
    }
    this.#terrainDemLoadingTimer = setTimeout(() => {
      this.#terrainDemLoadingTimer = null;
      if (this.isTerrainDemLoading()) {
        mapLayerStore.setState({ terrainDemLoading: true });
      }
    }, terrainDemLoadingIndicatorDelayMs);
  }

  private clearTerrainDemLoading(): void {
    if (this.#terrainDemLoadingTimer !== null) {
      clearTimeout(this.#terrainDemLoadingTimer);
      this.#terrainDemLoadingTimer = null;
    }
    if (mapLayerStore.getState().terrainDemLoading) {
      mapLayerStore.setState({ terrainDemLoading: false });
    }
  }

  private readonly handleSourceData = (event: MapSourceDataEvent): void => {
    if (event.sourceId === mapSourceIds.terrainSunShadow) {
      const map = this.#map;
      // Metadata/content events omit coord, despite MapLibre declaring it as required.
      const tile = (event as Partial<MapSourceDataEvent>).coord?.canonical;
      if (
        map !== null &&
        tile !== undefined &&
        this.#appliedSunShadowTileUrl !== null &&
        this.sunShadowTiles.takeDraftTile(this.#appliedSunShadowTileUrl, tile)
      ) {
        const tileUrl = this.#appliedSunShadowTileUrl;
        // refreshTiles only reloads renderable tiles. Wait until MapLibre has drawn the
        // new draft; it then retains that image while the gated full render runs.
        map.once('render', () => {
          if (this.#map === map && this.#appliedSunShadowTileUrl === tileUrl) {
            map.refreshTiles(mapSourceIds.terrainSunShadow, [tile]);
          }
        });
        return;
      }
      if (
        this.#sunShadowTilesDeferred &&
        map?.isSourceLoaded(mapSourceIds.terrainSunShadow) === true
      ) {
        this.reconcileSunShadow(map);
      }
      return;
    }
    if (isSatelliteBasemapSourceId(event.sourceId)) {
      if (event.sourceDataType !== 'content') return;
      const map = this.#map;
      const source = map?.getSource(event.sourceId);
      if (map === null || source === undefined) return;
      if (this.#satelliteBasemapSources.get(event.sourceId) !== source) {
        this.#satelliteBasemapSources.set(event.sourceId, source);
        this.#readySatelliteBasemapSourceIds.delete(event.sourceId);
      }
      if (this.#readySatelliteBasemapSourceIds.has(event.sourceId)) return;
      this.#readySatelliteBasemapSourceIds.add(event.sourceId);
      this.applyMapVisualMode();
      this.reconcileTerrainOverlays();
      return;
    }
    if (!isWeatherMapSourceId(event.sourceId)) return;
    const map = this.#map;
    const weatherMap = mapLayerStore.getState().weatherMap;
    if (
      map === null ||
      !weatherMap.enabled ||
      weatherMap.status !== 'ready' ||
      weatherMap.renderProgress === null ||
      map.getSource(event.sourceId) === undefined ||
      !map.isSourceLoaded(event.sourceId)
    ) {
      return;
    }
    this.#readyWeatherMapSourceIds.add(event.sourceId);
    this.publishWeatherRenderProgress();
  };

  private reconcileSatelliteBasemapSource(): void {
    const map = this.#map;
    if (map === null) {
      this.#satelliteBasemapSources.clear();
      this.#readySatelliteBasemapSourceIds.clear();
      return;
    }
    for (const sourceId of satelliteBasemapSourceIds) {
      const source = map.getSource(sourceId);
      if (source === undefined) {
        this.#satelliteBasemapSources.delete(sourceId);
        this.#readySatelliteBasemapSourceIds.delete(sourceId);
        continue;
      }
      if (this.#satelliteBasemapSources.get(sourceId) !== source) {
        this.#satelliteBasemapSources.set(sourceId, source);
        this.#readySatelliteBasemapSourceIds.delete(sourceId);
      }
    }
  }

  private readonly handleTerrainOverlayError = (event: MapLibreErrorEvent): void => {
    if (
      isCanceledMapRequest(event) ||
      sourceIdFromError(event) !== mapSourceIds.terrainContours ||
      this.#contourFailureReported
    ) {
      return;
    }
    this.#contourFailureReported = true;
    this.terrainOverlayFailure('contours-failed');
  };

  private reconcileTerrainOverlays(): TerrainOverlayCommandResult {
    const map = this.#map;
    if (map === null) {
      return this.terrainOverlayFailure('map-not-ready');
    }
    if (map.getLayer(mapLayerIds.background) === undefined) {
      mapLayerStore.setState({
        terrainOverlays: {
          initialized: false,
          preferences: { ...this.#terrainOverlayPreferences },
          problem: null,
        },
      });
      return { status: 'success' };
    }
    try {
      const demTileSize = this.#terrainOverlayPreferences.demTileSize;
      const demSource = map.getSource(mapSourceIds.terrainDem);
      if (demSource === undefined) {
        map.addSource(
          mapSourceIds.terrainDem,
          createTerrainDemSource(this.terrain, demTileSize),
        );
      } else if (demSource.tileSize !== demTileSize) {
        this.replaceTerrainDemSource(map, demTileSize);
      }
      if (map.getLayer(terrainOverlayLayerIds.reliefShade) === undefined) {
        map.addLayer(
          createReliefShadeLayer(mapLayerStore.getState().visibility['terrain-relief']),
          mapInsertionPoints.terrainOverlaysBeforeLayerId,
        );
        this.logger.log({ level: 'info', name: 'map.relief.initialized' });
      }
      const contourTileUrl = this.contourTiles.createTileUrl(
        this.#terrainOverlayPreferences.contourIntervalMeters,
      );
      const existingContourSource = map.getSource(mapSourceIds.terrainContours);
      if (existingContourSource === undefined) {
        map.addSource(
          mapSourceIds.terrainContours,
          createTerrainContourSource(this.terrain, contourTileUrl),
        );
        this.#appliedContourTileUrl = contourTileUrl;
      } else if (this.#appliedContourTileUrl !== contourTileUrl) {
        const source = existingContourSource as {
          setTiles?: (tiles: string[]) => void;
        };
        if (source.setTiles === undefined) {
          throw new Error('The contour source cannot update its tiles.');
        }
        source.setTiles([contourTileUrl]);
        this.#appliedContourTileUrl = contourTileUrl;
      }
      this.ensureContourLayers(map);
      this.ensureContourOrder(map);
      this.reconcileSunShadow(map);
      const activeRasterLayerId = this.currentVisibleRasterLayerId();
      const bottomRasterLayerId = this.currentVisibleRasterBottomLayerId();
      const satelliteVisible = activeRasterLayerId !== null;
      // Relief sits directly below the contours; relief below satellite keeps its own anchor.
      const overlayAboveReliefId =
        map.getLayer(terrainOverlayLayerIds.contourMinor) === undefined
          ? mapInsertionPoints.terrainOverlaysBeforeLayerId
          : terrainOverlayLayerIds.contourMinor;
      const beforeId =
        !this.#terrainOverlayPreferences.shadeAboveSatellite &&
        bottomRasterLayerId !== null
          ? bottomRasterLayerId
          : overlayAboveReliefId;
      const layerIds = map.getLayersOrder();
      const reliefIndex = layerIds.indexOf(terrainOverlayLayerIds.reliefShade);
      const beforeIndex = layerIds.indexOf(beforeId);
      const activeRasterIndex =
        activeRasterLayerId === null ? -1 : layerIds.indexOf(activeRasterLayerId);
      const orderIsCorrect = this.#terrainOverlayPreferences.shadeAboveSatellite
        ? activeRasterIndex < 0 ||
          (reliefIndex > activeRasterIndex && reliefIndex < beforeIndex)
        : satelliteVisible
          ? reliefIndex >= 0 && reliefIndex < beforeIndex
          : reliefIndex === beforeIndex - 1;
      if (!orderIsCorrect) map.moveLayer(terrainOverlayLayerIds.reliefShade, beforeId);
      // Preferences are replaced, never mutated, so reference equality detects changes and
      // styledata does not publish an identical snapshot to every store subscriber.
      const published = mapLayerStore.getState().terrainOverlays;
      if (
        !published.initialized ||
        published.problem !== null ||
        published.preferences !== this.#terrainOverlayPreferences
      ) {
        mapLayerStore.setState({
          terrainOverlays: {
            initialized: true,
            preferences: this.#terrainOverlayPreferences,
            problem: null,
          },
        });
      }
      if (!orderIsCorrect) {
        this.logger.log({
          level: 'info',
          name: 'map.relief.order-reconciled',
          data: {
            position: this.#terrainOverlayPreferences.shadeAboveSatellite
              ? 'above-satellite'
              : 'below-satellite',
          },
        });
      }
      return { status: 'success' };
    } catch {
      return this.terrainOverlayFailure('relief-render-failed');
    }
  }

  /** Sun shadows replace the hillshade only while relief shading itself is visible. */
  private sunShadowsDrawn(): boolean {
    return (
      this.#sunShadowEnabled &&
      mapLayerStore.getState().visibility['terrain-relief'] &&
      this.sunShadowTiles.getAvailability() !== 'unavailable'
    );
  }

  /**
   * Keeps the sun-shadow raster directly above the water polygons, so lakes and contours
   * are shaded too, while relief shading is visible with the sun-shadow style and the
   * browser can render them, and removes it otherwise. Once it draws, the fixed-light
   * relief hillshade is excluded through its zoom range because the shadow layer already
   * shades relief for the real sun, and the 3D sky follows the same instant. A failure
   * only logs: the relief and contours keep working without shadows.
   */
  private reconcileSunShadow(map: MapLibreMap): void {
    const wanted = this.sunShadowsDrawn();
    const setReliefHidden = (hidden: boolean) => {
      const relief = map.getLayer(terrainOverlayLayerIds.reliefShade);
      if (
        relief === undefined ||
        (relief.minzoom === sunHiddenReliefMinZoom) === hidden
      ) {
        return;
      }
      map.setLayerZoomRange(
        terrainOverlayLayerIds.reliefShade,
        hidden ? sunHiddenReliefMinZoom : 0,
        24,
      );
    };
    try {
      // The session opens at the chosen start time of today at the map center.
      if (this.#sunShadowInstantIsSessionStart) {
        this.#sunShadowInstantIsSessionStart = false;
        const { place, timeZone } = this.sunShadowPlace(map);
        this.setSunShadowInstant(
          quantizeSunShadowInstant(
            sessionStartInstant(
              this.#sunShadowInstantMs,
              place,
              timeZone,
              this.#sunShadowStartTime,
            ),
          ),
        );
      }
      if (!wanted) {
        // Hidden relief or weather ends playback and recording, which need drawn shadows;
        // a finished playback keeps its note.
        if (this.#sunShadowPlaybackAbort !== null) this.stopSunShadowPlayback();
        setReliefHidden(false);
        if (map.getLayer(terrainOverlayLayerIds.sunShadow) !== undefined) {
          map.removeLayer(terrainOverlayLayerIds.sunShadow);
        }
        if (map.getSource(mapSourceIds.terrainSunShadow) !== undefined) {
          map.removeSource(mapSourceIds.terrainSunShadow);
        }
        this.#appliedSunShadowTileUrl = null;
        this.reconcileSunShadowSky(map, false);
        this.#sunShadowTilesDeferred = false;
        return;
      }
      // Every path that enables shadows or moves the instant passes here, including a
      // persisted switch restored at night, so shadows only draw within two hours of daylight.
      const instantMs = clampToDaylight(
        this.#sunShadowInstantMs,
        this.sunShadowDaylight(map, this.#sunShadowInstantMs),
      );
      this.setSunShadowInstant(instantMs);
      const tileUrl = this.sunShadowTiles.createTileUrl(
        this.#sunShadowInstantMs,
        this.#sunShadowRecording !== null &&
          this.#sunShadowRecording === this.#sunShadowPlaybackAbort
          ? 'recording'
          : this.#sunShadowPlaybackAbort !== null
            ? 'full'
            : 'interactive',
      );
      const source = map.getSource(mapSourceIds.terrainSunShadow);
      if (source === undefined) {
        map.addSource(
          mapSourceIds.terrainSunShadow,
          createSunShadowSource(this.terrain, tileUrl),
        );
        this.#appliedSunShadowTileUrl = tileUrl;
        this.#sunShadowTilesDeferred = false;
      } else if (this.#appliedSunShadowTileUrl === tileUrl) {
        this.#sunShadowTilesDeferred = false;
      } else {
        // MapLibre renders every replaced minute in full, so held time keys or a fast
        // slider would queue one complete render per minute. While the applied minute
        // still loads, the newest one waits and `handleSourceData` applies it once loaded.
        this.#sunShadowTilesDeferred =
          !this.#sunShadowDrawEveryStep &&
          !map.isSourceLoaded(mapSourceIds.terrainSunShadow);
        if (!this.#sunShadowTilesDeferred) {
          const raster = source as { setTiles?: (tiles: string[]) => void };
          if (raster.setTiles === undefined) {
            throw new Error('The sun-shadow source cannot update its tiles.');
          }
          raster.setTiles([tileUrl]);
          this.#appliedSunShadowTileUrl = tileUrl;
        }
      }
      if (map.getLayer(terrainOverlayLayerIds.sunShadow) === undefined) {
        map.addLayer(
          createSunShadowLayer(
            effectiveTerrainLightingTuning(terrainLightingTuningStore.getState())
              .sunShadowOpacity,
          ),
          mapInsertionPoints.sunShadowBeforeLayerId,
        );
      } else {
        // moveLayer emits styledata, so the layer only moves when it is out of place.
        const layerIds = map.getLayersOrder();
        const shadowIndex = layerIds.indexOf(terrainOverlayLayerIds.sunShadow);
        if (layerIds[shadowIndex + 1] !== mapInsertionPoints.sunShadowBeforeLayerId) {
          map.moveLayer(
            terrainOverlayLayerIds.sunShadow,
            mapInsertionPoints.sunShadowBeforeLayerId,
          );
        }
      }
      // Last, so a failed shadow setup never leaves the map without any relief shading.
      setReliefHidden(true);
      this.reconcileSunShadowSky(map, true);
    } catch {
      this.logger.log({ level: 'error', name: 'map.sun-shadow.render-failed' });
    }
  }

  /** The map center rounded like the sun panel (0.01°), and its IANA time zone. */
  private sunShadowPlace(map: MapLibreMap): {
    readonly place: { readonly latitude: number; readonly longitude: number };
    readonly timeZone: string;
  } {
    const center = map.getCenter();
    const latitude = Math.round(center.lat * 100) / 100;
    const longitude = Math.round(center.lng * 100) / 100;
    return {
      place: { latitude, longitude },
      timeZone: lookupTimeZone(latitude, longitude),
    };
  }

  /**
   * Tints the sky and distant haze for the Sun at the map center and the shadow instant,
   * seen from the center's terrain height and the camera bearing, while shadows draw.
   * Turning shadows off sets the transparent `sunShadowSkyOff`, which draws like a style
   * without sky; a map that never drew shadows keeps its style untouched. Only a pitched
   * 3D camera shows the horizon, and MapLibre draws fog only over 3D terrain from 60°
   * pitch, so 2D needs no separate rule. The style's zero `transition` also applies to
   * the sky, so day playback never fades between frames. `setSky` repaints on every call,
   * so an unchanged sky is skipped. The Sun disk follows the same Sun; it shows itself
   * only over 3D terrain.
   */
  private reconcileSunShadowSky(map: MapLibreMap, wanted: boolean): void {
    // MapLibre types omit it, but a style without `sky` returns undefined.
    const applied = map.getSky() as SkySpecification | undefined;
    let sky: SkySpecification;
    if (wanted) {
      const center = map.getCenter();
      const terrain = map.getTerrain();
      const sun = solarPosition(
        new Date(this.#sunShadowInstantMs),
        center.lat,
        center.lng,
      );
      const centerElevationMeters =
        terrain === null ? 0 : map.getCenterElevation() / (terrain.exaggeration ?? 1);
      this.#sunDisk?.setSun({
        azimuthDegrees: sun.azimuthDegrees,
        apparentElevationDegrees: sun.apparentElevationDegrees,
        color: directSunlightColor(
          relativeOpticalAirMass(sun.apparentElevationDegrees, centerElevationMeters),
        ),
      });
      sky = createSunShadowSky(
        sun.apparentElevationDegrees,
        centerElevationMeters,
        Math.cos(((map.getBearing() - sun.azimuthDegrees) * Math.PI) / 180),
        sunShadowAtmosphereFromTuning(
          effectiveTerrainLightingTuning(terrainLightingTuningStore.getState()),
        ),
      );
    } else {
      this.#sunDisk?.setSun(null);
      if (applied === undefined) return;
      sky = sunShadowSkyOff;
    }
    if (JSON.stringify(applied) === JSON.stringify(sky)) return;
    map.setSky(sky);
  }

  /**
   * The sky follows the camera bearing while it rotates, not only once it settles, and the
   * center elevation once its DEM tiles load.
   */
  private readonly handleSunShadowSkyChange = (): void => {
    const map = this.#map;
    if (map === null) return;
    try {
      this.reconcileSunShadowSky(map, this.sunShadowsDrawn());
    } catch {
      this.logger.log({ level: 'error', name: 'map.sun-shadow.render-failed' });
    }
  };

  /**
   * Tiles in view whose shadows the worker computes and keeps: public coverage ignores
   * terrain-aware culling, so tiles it misses load on demand, and coarser tiles shade
   * flat ground without a cached mask.
   */
  private sunShadowReliefTiles(map: MapLibreMap): TerrainShadowTileAddress[] {
    const tiles = new Map<string, TerrainShadowTileAddress>();
    for (const tile of map.coveringTiles({
      tileSize: 512,

      maxzoom: this.terrain.maxZoom,
      roundZoom: true,
    })) {
      const { z, x, y } = tile.canonical;
      if (z < terrainShadowReliefMinZoom) continue;
      tiles.set(`${String(z)}/${String(x)}/${String(y)}`, { z, x, y });
    }
    return [...tiles.values()];
  }

  /**
   * Daylight of the local day containing `instantMs` at the map center, so the panel and
   * the controller agree on the zone and the sunrise and sunset minutes.
   */
  private sunShadowDaylight(
    map: MapLibreMap,
    instantMs: number,
  ): DaylightWindow | null {
    const { place, timeZone } = this.sunShadowPlace(map);
    return daylightWindow(instantMs, place, timeZone);
  }

  /** Applies an instant chosen by the controller itself and publishes it; never persisted. */
  private setSunShadowInstant(instantMs: number): void {
    if (instantMs === this.#sunShadowInstantMs) return;
    this.#sunShadowInstantMs = instantMs;
    mapLayerStore.setState({
      sunShadow: { ...mapLayerStore.getState().sunShadow, instantMs },
    });
  }

  /**
   * MapLibre cannot change a source's tile size in place. 3D terrain and the relief layer
   * both read the DEM source, so terrain is detached and restored with the same options
   * around the rebuild; the caller re-adds the relief layer in its usual position.
   */
  private replaceTerrainDemSource(
    map: MapLibreMap,
    tileSize: TerrainDemTileSize,
  ): void {
    const terrain = map.getTerrain();
    if (terrain !== null) map.setTerrain(null);
    if (map.getLayer(terrainOverlayLayerIds.reliefShade) !== undefined) {
      map.removeLayer(terrainOverlayLayerIds.reliefShade);
    }
    map.removeSource(mapSourceIds.terrainDem);
    map.addSource(
      mapSourceIds.terrainDem,
      createTerrainDemSource(this.terrain, tileSize),
    );
    if (terrain !== null) map.setTerrain(terrain);
    this.logger.log({
      level: 'info',
      name: 'map.terrain.dem-tile-size-changed',
      data: { tileSize },
    });
  }

  private ensureContourLayers(map: MapLibreMap): void {
    const minzoom = this.terrain.overlays.contourMinZoom;
    const visible = mapLayerStore.getState().visibility['elevation-isolines'];
    if (map.getLayer(terrainOverlayLayerIds.contourMinor) === undefined) {
      map.addLayer(
        createContourLineLayer('minor', minzoom, visible),
        mapInsertionPoints.contoursBeforeLayerId,
      );
    }
    if (map.getLayer(terrainOverlayLayerIds.contourIndex) === undefined) {
      map.addLayer(
        createContourLineLayer('index', minzoom, visible),
        mapInsertionPoints.contoursBeforeLayerId,
      );
    }
    if (map.getLayer(terrainOverlayLayerIds.contourLabels) === undefined) {
      map.addLayer(
        createContourLabelLayer(minzoom, visible),
        mapInsertionPoints.contourLabelsBeforeLayerId,
      );
    }
  }

  private ensureContourOrder(map: MapLibreMap): void {
    const activeRasterLayerId = this.currentVisibleRasterLayerId();
    if (activeRasterLayerId === null) return;
    const layerIds = map.getLayersOrder();
    const rasterIndex = layerIds.indexOf(activeRasterLayerId);
    const minorIndex = layerIds.indexOf(terrainOverlayLayerIds.contourMinor);
    const indexIndex = layerIds.indexOf(terrainOverlayLayerIds.contourIndex);
    const labelIndex = layerIds.indexOf(terrainOverlayLayerIds.contourLabels);
    const waterIndex = layerIds.indexOf(mapInsertionPoints.contoursBeforeLayerId);
    const labelAnchorIndex = layerIds.indexOf(
      mapInsertionPoints.contourLabelsBeforeLayerId,
    );
    const orderIsCorrect =
      rasterIndex >= 0 &&
      minorIndex > rasterIndex &&
      indexIndex > minorIndex &&
      indexIndex < waterIndex &&
      labelIndex > indexIndex &&
      labelIndex < labelAnchorIndex;
    if (orderIsCorrect) return;
    map.moveLayer(
      terrainOverlayLayerIds.contourMinor,
      mapInsertionPoints.contoursBeforeLayerId,
    );
    map.moveLayer(
      terrainOverlayLayerIds.contourIndex,
      mapInsertionPoints.contoursBeforeLayerId,
    );
    map.moveLayer(
      terrainOverlayLayerIds.contourLabels,
      mapInsertionPoints.contourLabelsBeforeLayerId,
    );
  }

  private terrainOverlayFailure(
    problem: TerrainOverlayProblem,
  ): TerrainOverlayCommandResult {
    mapLayerStore.setState({
      terrainOverlays: {
        initialized: false,
        preferences: { ...this.#terrainOverlayPreferences },
        problem,
      },
    });
    return { status: 'failed', problem };
  }

  private normalizeImageryVisibility(
    visibility: Readonly<Record<LogicalMapLayerId, boolean>>,
  ): Readonly<Record<LogicalMapLayerId, boolean>> {
    const selectedStaticLayer = staticSatelliteLayerIds.find(
      (layerId) => visibility[layerId],
    );
    if (selectedStaticLayer === undefined) return visibility;
    const staticSelectionCount = staticSatelliteLayerIds.filter(
      (layerId) => visibility[layerId],
    ).length;
    if (staticSelectionCount === 1 && !visibility['satellite-imagery']) {
      return visibility;
    }

    const normalized = { ...visibility, 'satellite-imagery': false };
    for (const layerId of staticSatelliteLayerIds) {
      normalized[layerId] = layerId === selectedStaticLayer;
    }
    return normalized;
  }

  private currentVisibleRasterLayerId(): string | null {
    const map = this.#map;
    if (map === null) return null;
    const { visibility } = mapLayerStore.getState();
    if (
      this.#activeSlot !== null &&
      visibility['satellite-imagery'] &&
      map.getLayer(this.#activeSlot.layerId) !== undefined
    ) {
      return this.#activeSlot.layerId;
    }
    if (visibility['satellite-imagery']) {
      const oldestMosaicEntry = [...this.#mosaicEntries.values()].at(-1);
      if (
        oldestMosaicEntry !== undefined &&
        map.getLayer(oldestMosaicEntry.slot.layerId) !== undefined
      ) {
        return oldestMosaicEntry.slot.layerId;
      }
    }
    if (
      visibility['google-satellite'] &&
      map.getLayer(satelliteBasemapLayerIds.imagery) !== undefined
    ) {
      return satelliteBasemapLayerIds.imagery;
    }
    if (
      visibility['bing-satellite'] &&
      map.getLayer(satelliteBasemapLayerIds.bing) !== undefined
    ) {
      return satelliteBasemapLayerIds.bing;
    }
    if (
      visibility['esri-satellite'] &&
      map.getLayer(satelliteBasemapLayerIds.esri) !== undefined
    ) {
      return satelliteBasemapLayerIds.esri;
    }
    if (
      visibility['napr-orthophoto'] &&
      map.getLayer(naprOrthophotoLayerIds.racha2025) !== undefined
    ) {
      return naprOrthophotoLayerIds.racha2025;
    }
    if (
      visibility['soviet-topographic'] &&
      map.getLayer(sovietTopographicLayerIds.detailed10k) !== undefined
    ) {
      return sovietTopographicLayerIds.detailed10k;
    }
    return null;
  }

  private currentVisibleRasterBottomLayerId(): string | null {
    const map = this.#map;
    if (
      map !== null &&
      mapLayerStore.getState().visibility['soviet-topographic'] &&
      map.getLayer(sovietTopographicLayerIds.nationwide25k) !== undefined
    ) {
      return sovietTopographicLayerIds.nationwide25k;
    }
    return this.currentVisibleRasterLayerId();
  }

  private nativeLayerIds(layerId: LogicalMapLayerId): readonly string[] {
    if (layerId === 'satellite-imagery') {
      const nativeIds = [...this.#mosaicEntries.values()].map(
        (entry) => entry.slot.layerId,
      );
      if (this.#activeSlot !== null) nativeIds.push(this.#activeSlot.layerId);
      return nativeIds;
    }
    if (layerId === 'scene-footprint') return [sentinelMapLayerIds.footprint];
    return logicalNativeLayerGroups[layerId];
  }

  private applyBaseLayerVisibility(): void {
    const map = this.#map;
    if (map === null) return;
    const { visibility } = mapLayerStore.getState();
    for (const [nativeId, visible] of baseNativeLayerVisibility(visibility)) {
      if (map.getLayer(nativeId) !== undefined) {
        map.setLayoutProperty(nativeId, 'visibility', visible ? 'visible' : 'none');
      }
    }
  }

  private reconcileSavedMarkers(): void {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) return;

    const source = map.getSource(mapSourceIds.savedMarkers);
    if (source === undefined) {
      this.#savedMarkerGeneration += 1;
      this.#savedMarkerImages.clear();
      this.#savedMarkerImageIds.clear();
    } else if (!isGeoJsonSource(source)) {
      this.logger.log({
        level: 'warn',
        name: 'map.saved-marker-source.invalid',
      });
      return;
    }

    const markers: readonly RenderedMarker[] = [
      ...this.#savedMarkers.map((marker) => ({ ...marker, kind: 'saved' as const })),
      ...this.#trackMarkers.map((marker) => ({
        ...marker,
        iconKey: 'place' as const,
        colorKey: 'blue' as const,
        kind: 'track' as const,
      })),
    ].sort(
      (left, right) =>
        left.kind.localeCompare(right.kind, 'en') ||
        left.id.localeCompare(right.id, 'en'),
    );

    const generation = this.#savedMarkerGeneration;
    const combinations = new Map<string, Pick<SavedMarker, 'iconKey' | 'colorKey'>>();
    for (const marker of markers) {
      const imageId = savedMarkerImageId(marker.iconKey, marker.colorKey);
      combinations.set(imageId, {
        iconKey: marker.iconKey,
        colorKey: marker.colorKey,
      });
    }
    for (const imageId of this.#savedMarkerImageIds) {
      if (combinations.has(imageId)) continue;
      if (map.hasImage(imageId)) map.removeImage(imageId);
      this.#savedMarkerImageIds.delete(imageId);
      this.#savedMarkerImages.delete(imageId);
    }

    const missingImages: MissingSavedMarkerImage[] = [];
    for (const [imageId, combination] of combinations) {
      if (map.hasImage(imageId)) {
        this.#savedMarkerImageIds.add(imageId);
        if (this.#savedMarkerImages.get(imageId)?.status !== 'ready') {
          this.#currentGeoJsonSources.delete(mapSourceIds.savedMarkers);
        }
        this.#savedMarkerImages.set(imageId, { status: 'ready', generation });
        continue;
      }
      const imageState = this.#savedMarkerImages.get(imageId);
      if (imageState?.generation === generation) continue;
      this.#savedMarkerImages.set(imageId, { status: 'pending', generation });
      missingImages.push({ imageId, ...combination });
    }
    if (missingImages.length > 0) {
      void this.loadSavedMarkerImages(map, generation, missingImages);
    }

    this.syncGeoJsonSource(map, mapSourceIds.savedMarkers, () => ({
      type: 'FeatureCollection',
      features: markers
        .filter((marker) => {
          const imageId = savedMarkerImageId(marker.iconKey, marker.colorKey);
          return this.#savedMarkerImages.get(imageId)?.status === 'ready';
        })
        .map((marker): Feature<Point, SavedMarkerFeatureProperties> => ({
          type: 'Feature',
          id: `${marker.kind}:${marker.id}`,
          properties: {
            id: marker.id,
            name:
              marker.passageTime === undefined
                ? marker.name
                : `${marker.name} · ${marker.passageTime}`,
            iconKey: marker.iconKey,
            colorKey: marker.colorKey,
            kind: marker.kind,
          },
          geometry: {
            type: 'Point',
            coordinates: [...marker.coordinate],
          },
        })),
    }));
    if (map.getLayer(savedMarkerLayerIds.symbols) === undefined) {
      map.addLayer({
        id: savedMarkerLayerIds.symbols,
        type: 'symbol',
        source: mapSourceIds.savedMarkers,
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
          'text-color': mapVisualPalette.text.primary,
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2,
          'text-halo-blur': 0.5,
        },
      });
    }
    this.ensureTopLayerOrder(map);
  }

  /**
   * Point overlays above every other layer, bottom to top: track hourly times, endpoint
   * times, and endpoint icons, so basemap labels yield to them instead of covering them;
   * selected track points, the elevation hover point, then saved markers.
   */
  private ensureTopLayerOrder(map: MapLibreMap): void {
    const topLayerIds = [
      importedTrackLayerIds.hourTimes,
      importedTrackLayerIds.endpointTimes,
      importedTrackLayerIds.endpoints,
      trackPointSelectionLayerIds.points,
      importedTrackLayerIds.trace,
      savedMarkerLayerIds.symbols,
    ].filter((layerId) => map.getLayer(layerId) !== undefined);
    const tail = map.getLayersOrder().slice(-topLayerIds.length);
    if (topLayerIds.every((layerId, index) => tail[index] === layerId)) return;
    for (const layerId of topLayerIds) map.moveLayer(layerId);
  }

  /** Loads missing icons as one batch so they cost one data push instead of one each. */
  private async loadSavedMarkerImages(
    map: MapLibreMap,
    generation: number,
    images: readonly MissingSavedMarkerImage[],
  ): Promise<void> {
    const loaded = await Promise.all(
      images.map(async (missing) => {
        try {
          return {
            missing,
            image: await createMarkerIconImage(missing.iconKey, missing.colorKey),
          };
        } catch {
          return { missing, image: null };
        }
      }),
    );
    if (this.#map !== map || this.#savedMarkerGeneration !== generation) return;
    for (const { missing, image } of loaded) {
      let added = image !== null;
      if (image !== null && !map.hasImage(missing.imageId)) {
        try {
          map.addImage(missing.imageId, image);
        } catch {
          added = false;
        }
      }
      if (!added) {
        this.#savedMarkerImages.set(missing.imageId, { status: 'failed', generation });
        this.logger.log({
          level: 'warn',
          name: 'map.saved-marker-icon.failed',
          data: { iconKey: missing.iconKey, colorKey: missing.colorKey },
        });
        continue;
      }
      this.#savedMarkerImageIds.add(missing.imageId);
      this.#savedMarkerImages.set(missing.imageId, { status: 'ready', generation });
    }
    this.#currentGeoJsonSources.delete(mapSourceIds.savedMarkers);
    this.reconcileSavedMarkers();
  }

  /**
   * Adds the source or pushes data only when the controller data changed since the last
   * push or the style recreated the source. Returns false for a non-GeoJSON source.
   */
  private syncGeoJsonSource(
    map: MapLibreMap,
    sourceId: string,
    createData: () => GeoJSON,
  ): boolean {
    const source = map.getSource(sourceId);
    if (source === undefined) {
      map.addSource(sourceId, { type: 'geojson', data: createData() });
    } else if (!isGeoJsonSource(source)) {
      return false;
    } else if (this.#currentGeoJsonSources.get(sourceId) === source) {
      return true;
    } else {
      void source.setData(createData());
    }
    const current = map.getSource(sourceId);
    if (current !== undefined) this.#currentGeoJsonSources.set(sourceId, current);
    return true;
  }

  private reconcilePlannedLines(): void {
    for (const overlay of plannedLineOverlays) this.reconcilePlannedLine(overlay);
    this.reconcileRouteSearchTrace();
  }

  private reconcilePlannedLine(overlay: PlannedLineOverlay): MapLayerVisibilityResult {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) {
      return { status: 'success' };
    }
    const { sourceId, layerIds } = plannedLineStyles[overlay];
    const color = mapVisualPalette.userGeometry.gpxTrack;
    const { sections, waypoints, waypointStyle, preview } = this.#plannedLines[overlay];
    const beforeLayerId =
      map.getLayer(mapInsertionPoints.importedTracksBeforeLayerId) === undefined
        ? undefined
        : mapInsertionPoints.importedTracksBeforeLayerId;
    try {
      const createLineData = (): FeatureCollection<
        LineString | Point | MultiPoint,
        PlannedLineFeatureProperties
      > => ({
        type: 'FeatureCollection',
        features: [
          ...sections.map(
            (section): Feature<LineString, PlannedLineFeatureProperties> => ({
              type: 'Feature',
              properties: { kind: section.kind },
              geometry: {
                type: 'LineString',
                coordinates: section.coordinates.map((coordinate) => [...coordinate]),
              },
            }),
          ),
          ...plannedWaypointFeatures(waypoints, waypointStyle),
          ...(preview === null
            ? []
            : [
                {
                  type: 'Feature' as const,
                  properties: { kind: 'preview' as const },
                  geometry: {
                    type: 'LineString' as const,
                    coordinates: [[...preview.start], [...preview.cursor]],
                  },
                },
                {
                  type: 'Feature' as const,
                  properties: {
                    kind: 'preview-label' as const,
                    distanceLabel: preview.distanceLabel,
                  },
                  geometry: {
                    type: 'Point' as const,
                    coordinates: [...preview.cursor],
                  },
                },
              ]),
        ],
      });
      if (!this.syncGeoJsonSource(map, sourceId, createLineData)) {
        throw new Error('The planned line source cannot update its data.');
      }
      if (map.getLayer(layerIds.routed) === undefined) {
        map.addLayer(
          {
            id: layerIds.routed,
            type: 'line',
            source: sourceId,
            filter: ['==', ['get', 'kind'], 'routed'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': color,
              'line-width': importedTrackLineWidth,
            },
          },
          beforeLayerId,
        );
      }
      if (map.getLayer(layerIds.direct) === undefined) {
        map.addLayer(
          {
            id: layerIds.direct,
            type: 'line',
            source: sourceId,
            filter: ['==', ['get', 'kind'], 'direct'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': color,
              'line-width': importedTrackLineWidth,
              'line-dasharray': [2, 2],
            },
          },
          beforeLayerId,
        );
      }
      if (map.getLayer(layerIds.preview) === undefined) {
        map.addLayer(
          {
            id: layerIds.preview,
            type: 'line',
            source: sourceId,
            filter: ['==', ['get', 'kind'], 'preview'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': color,
              'line-width': 2,
              'line-dasharray': [2, 2],
              'line-opacity': 0.75,
            },
          },
          beforeLayerId,
        );
      }
      if (map.getLayer(layerIds.previewLabel) === undefined) {
        map.addLayer({
          id: layerIds.previewLabel,
          type: 'symbol',
          source: sourceId,
          filter: ['==', ['get', 'kind'], 'preview-label'],
          layout: {
            'text-field': ['get', 'distanceLabel'],
            'text-font': ['Noto Sans Regular'],
            'text-size': 15,
            'text-line-height': 1.3,
            // Always below the cursor, clear of the crosshair, so the pointer never covers it.
            'text-anchor': 'top',
            'text-offset': [0, 1.6],
            'text-allow-overlap': true,
            'text-ignore-placement': true,
          },
          paint: {
            'text-color': color,
            'text-halo-color': '#FFFFFF',
            'text-halo-width': 2,
          },
        });
      }
      const createdLayers = map.getLayer(layerIds.waypoints) === undefined;
      if (createdLayers) {
        // Numbered waypoints are large labelled circles; saved-track anchors are one
        // MultiPoint of small dots.
        map.addLayer({
          id: layerIds.waypoints,
          type: 'circle',
          source: sourceId,
          filter: ['match', ['get', 'kind'], ['waypoint', 'anchor'], true, false],
          paint: {
            'circle-color': color,
            'circle-radius': ['match', ['get', 'kind'], 'anchor', 4.5, 10],
            'circle-stroke-color': '#FFFFFF',
            'circle-stroke-width': ['match', ['get', 'kind'], 'anchor', 1.5, 2],
          },
        });
      }
      if (map.getLayer(layerIds.waypointLabels) === undefined) {
        map.addLayer({
          id: layerIds.waypointLabels,
          type: 'symbol',
          source: sourceId,
          filter: ['==', ['get', 'kind'], 'waypoint'],
          layout: {
            'text-field': ['get', 'number'],
            'text-size': 11,
            'text-allow-overlap': true,
          },
          paint: { 'text-color': '#FFFFFF' },
        });
      }
      // New planned-line layers land on top or before the first icons; keep the track
      // point selection, hover trace, and saved markers above them.
      if (createdLayers) this.ensureImportedTrackLayerOrder(map);
      return { status: 'success' };
    } catch {
      return this.visibilityFailure({ code: 'planned-line-render-failed' });
    }
  }

  private reconcileRouteSearchTrace(): MapLayerVisibilityResult {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) {
      return { status: 'success' };
    }
    const trace = this.#routeSearchTrace;
    try {
      if (trace === null) {
        for (const layerId of [routeSearchLayerIds.arcs, routeSearchLayerIds.casing]) {
          if (map.getLayer(layerId) !== undefined) map.removeLayer(layerId);
        }
        if (map.getSource(mapSourceIds.routeSearch) !== undefined) {
          map.removeSource(mapSourceIds.routeSearch);
        }
        this.#currentGeoJsonSources.delete(mapSourceIds.routeSearch);
        return { status: 'success' };
      }
      if (
        !this.syncGeoJsonSource(
          map,
          mapSourceIds.routeSearch,
          (): FeatureCollection<MultiLineString, { readonly side: string }> => ({
            type: 'FeatureCollection',
            features: (['forward', 'backward'] as const).map((side) => ({
              type: 'Feature',
              properties: { side },
              geometry: {
                type: 'MultiLineString',
                coordinates: trace[side].map(([from, to]) => [[...from], [...to]]),
              },
            })),
          }),
        )
      ) {
        throw new Error('The route search source cannot update its data.');
      }
      // Below the route-plan lines so the chosen route stays on top of the search.
      let beforeLayerId: string | undefined;
      if (map.getLayer(routePlanLayerIds.routed) !== undefined) {
        beforeLayerId = routePlanLayerIds.routed;
      } else if (
        map.getLayer(mapInsertionPoints.importedTracksBeforeLayerId) !== undefined
      ) {
        beforeLayerId = mapInsertionPoints.importedTracksBeforeLayerId;
      }
      // A white halo keeps the dark arcs readable over orange roads and relief.
      if (map.getLayer(routeSearchLayerIds.casing) === undefined) {
        map.addLayer(
          {
            id: routeSearchLayerIds.casing,
            type: 'line',
            source: mapSourceIds.routeSearch,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': '#FFFFFF', 'line-width': 4, 'line-opacity': 0.85 },
          },
          beforeLayerId,
        );
      }
      if (map.getLayer(routeSearchLayerIds.arcs) === undefined) {
        map.addLayer(
          {
            id: routeSearchLayerIds.arcs,
            type: 'line',
            source: mapSourceIds.routeSearch,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': [
                'match',
                ['get', 'side'],
                'forward',
                mapVisualPalette.userGeometry.routeSearchForward,
                mapVisualPalette.userGeometry.routeSearchBackward,
              ],
              'line-width': 2,
            },
          },
          beforeLayerId,
        );
      }
      return { status: 'success' };
    } catch {
      return this.visibilityFailure({ code: 'planned-line-render-failed' });
    }
  }

  private reconcileBorderZones(): void {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) return;
    const features = [
      ...(this.#borderZones.track?.features ?? []),
      ...(this.#borderZones.viewport?.features ?? []),
    ];
    try {
      if (features.length === 0) {
        for (const layerId of Object.values(borderZoneLayerIds)) {
          if (map.getLayer(layerId) !== undefined) map.removeLayer(layerId);
        }
        if (map.getSource(mapSourceIds.borderZones) !== undefined) {
          map.removeSource(mapSourceIds.borderZones);
        }
        this.#currentGeoJsonSources.delete(mapSourceIds.borderZones);
        return;
      }
      if (
        !this.syncGeoJsonSource(map, mapSourceIds.borderZones, () => ({
          type: 'FeatureCollection',
          features,
        }))
      ) {
        throw new Error('The border zone source cannot update its data.');
      }
      const beforeLayerId =
        map.getLayer(mapInsertionPoints.borderZonesBeforeLayerId) === undefined
          ? undefined
          : mapInsertionPoints.borderZonesBeforeLayerId;
      // Layer opacity applies once per layer, so overlapping zone pieces and duplicate
      // edges from both owners do not darken, and shared piece edges stay invisible.
      if (map.getLayer(borderZoneLayerIds.fill) === undefined) {
        map.addLayer(
          {
            id: borderZoneLayerIds.fill,
            type: 'fill',
            source: mapSourceIds.borderZones,
            filter: ['==', ['geometry-type'], 'Polygon'],
            paint: {
              'fill-color': mapVisualPalette.borderZone.color,
              'fill-layer-opacity': 0.04,
            },
          },
          beforeLayerId,
        );
      }
      if (map.getLayer(borderZoneLayerIds.edgeHalo) === undefined) {
        map.addLayer(
          {
            id: borderZoneLayerIds.edgeHalo,
            type: 'line',
            source: mapSourceIds.borderZones,
            filter: ['==', ['geometry-type'], 'LineString'],
            paint: {
              'line-color': mapVisualPalette.borderZone.halo,
              'line-width': 4,
              'line-layer-opacity': 0.6,
            },
          },
          beforeLayerId,
        );
      }
      if (map.getLayer(borderZoneLayerIds.edge) === undefined) {
        map.addLayer(
          {
            id: borderZoneLayerIds.edge,
            type: 'line',
            source: mapSourceIds.borderZones,
            filter: ['==', ['geometry-type'], 'LineString'],
            paint: {
              'line-color': mapVisualPalette.borderZone.color,
              'line-width': 2,
              'line-dasharray': [3, 2],
              'line-layer-opacity': 0.9,
            },
          },
          beforeLayerId,
        );
      }
      // Entry triangles draw above tracks and labels so the warning stays visible.
      if (map.getLayer(borderZoneLayerIds.entries) === undefined) {
        map.addLayer({
          id: borderZoneLayerIds.entries,
          type: 'symbol',
          source: mapSourceIds.borderZones,
          filter: ['==', ['geometry-type'], 'Point'],
          layout: {
            'icon-image': basemapImageIds.borderZoneEntry,
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          },
        });
      }
    } catch {
      this.logger.log({ level: 'warn', name: 'map.border-zones.render-failed' });
    }
  }

  private reconcileStreetViewCoverage(): void {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) return;
    try {
      if (!this.#streetViewCoverageVisible) {
        if (map.getLayer(streetViewLayerIds.coverage) !== undefined) {
          map.removeLayer(streetViewLayerIds.coverage);
        }
        if (map.getSource(mapSourceIds.streetViewCoverage) !== undefined) {
          map.removeSource(mapSourceIds.streetViewCoverage);
        }
        return;
      }
      if (map.getSource(mapSourceIds.streetViewCoverage) === undefined) {
        map.addSource(mapSourceIds.streetViewCoverage, {
          type: 'raster',
          tiles: [streetViewCoverageTileUrl],
          tileSize: 256,
          maxzoom: googleStreetViewCoverageMaxZoom,
          attribution: googleStreetViewAttribution,
        });
      }
      if (map.getLayer(streetViewLayerIds.coverage) === undefined) {
        // Coverage follows roads and paths, so it draws above them but below every user
        // route, measurement, and track line; those all sit directly under the fords.
        const userLineLayerIds: readonly string[] = [
          ...Object.values(routeSearchLayerIds),
          ...Object.values(routePlanLayerIds),
          ...Object.values(measurementLayerIds),
          ...Object.values(importedTrackLayerIds),
          ...Object.values(trackPointSelectionLayerIds),
        ];
        const beforeLayerId =
          map.getLayersOrder().find((layerId) => userLineLayerIds.includes(layerId)) ??
          (map.getLayer(mapLayerIds.fords) === undefined
            ? undefined
            : mapLayerIds.fords);
        map.addLayer(
          {
            id: streetViewLayerIds.coverage,
            type: 'raster',
            source: mapSourceIds.streetViewCoverage,
          },
          beforeLayerId,
        );
      }
    } catch {
      this.logger.log({
        level: 'warn',
        name: 'map.street-view-coverage.render-failed',
      });
    }
  }

  private reconcileImportedTrack(): MapLayerVisibilityResult {
    const map = this.#map;
    if (map === null) return { status: 'success' };
    if (map.getLayer(mapLayerIds.background) === undefined) {
      return { status: 'success' };
    }
    try {
      const sourcesAreGeoJson =
        this.syncGeoJsonSource(
          map,
          mapSourceIds.importedTrack,
          (): Feature<MultiLineString> => ({
            type: 'Feature',
            properties: {},
            geometry: this.#importedTrackGeometry,
          }),
        ) &&
        this.syncGeoJsonSource(map, mapSourceIds.importedTrackEndpoints, () =>
          createImportedTrackEndpointCollection(this.#importedTrackEndpoints),
        ) &&
        this.syncGeoJsonSource(map, mapSourceIds.importedTrackTimeLabels, () =>
          createImportedTrackTimeLabelCollection(this.#importedTrackTimeLabels),
        );
      if (!sourcesAreGeoJson) {
        throw new Error('The imported track source cannot update its data.');
      }
      const { visibility, importedTrackOpacity } = mapLayerStore.getState();
      const visible = visibility['imported-tracks'];
      if (map.getLayer(importedTrackLayerIds.casing) === undefined) {
        map.addLayer(
          createImportedTrackLineLayer('casing', visible, importedTrackOpacity),
        );
      }
      if (map.getLayer(importedTrackLayerIds.line) === undefined) {
        map.addLayer(
          createImportedTrackLineLayer('line', visible, importedTrackOpacity),
        );
      }
      for (const kind of ['start', 'finish'] as const) {
        const imageId = importedTrackEndpointImageIds[kind];
        if (!map.hasImage(imageId)) {
          map.addImage(imageId, createTrackEndpointIcon(kind), {
            pixelRatio: trackEndpointIconPixelRatio,
          });
        }
      }
      if (!map.hasImage(importedTrackTimeLabelImageId)) {
        const { image, ...options } = createTrackTimeLabelImage();
        map.addImage(importedTrackTimeLabelImageId, image, options);
      }
      // Endpoint times follow hourly times so they are placed first and always win.
      for (const labels of ['hour', 'endpoint'] as const) {
        const layerId =
          labels === 'hour'
            ? importedTrackLayerIds.hourTimes
            : importedTrackLayerIds.endpointTimes;
        if (map.getLayer(layerId) === undefined) {
          map.addLayer(
            createImportedTrackTimeLayer(labels, visible, importedTrackOpacity),
          );
        }
      }
      if (map.getLayer(importedTrackLayerIds.endpoints) === undefined) {
        map.addLayer(createImportedTrackEndpointLayer(visible, importedTrackOpacity));
      }
      this.applyImportedTrackPaint();
      this.ensureImportedTrackLayerOrder(map);
      return { status: 'success' };
    } catch {
      return this.visibilityFailure({ code: 'track-render-failed' });
    }
  }

  /** Owns the grade highlight and the focused-segment overlay drawn above it. */
  private reconcileImportedTrackHighlight(): void {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) return;
    const lineFeatures = (
      segments: readonly ImportedTrackHighlightSegment[],
    ): FeatureCollection<LineString, { readonly color: string }> => ({
      type: 'FeatureCollection',
      features: segments.map((segment) => ({
        type: 'Feature',
        properties: { color: segment.color },
        geometry: {
          type: 'LineString',
          coordinates: segment.coordinates.map(([longitude, latitude]) => [
            longitude,
            latitude,
          ]),
        },
      })),
    });
    this.syncGeoJsonSource(map, mapSourceIds.importedTrackHighlight, () =>
      lineFeatures(this.#importedTrackHighlightSegments),
    );
    for (const [slot, { source }] of importedTrackFocusSlots.entries()) {
      this.syncGeoJsonSource(map, source, () =>
        lineFeatures(this.#importedTrackFocusSegments[slot] ?? []),
      );
    }
    const { visibility } = mapLayerStore.getState();
    const trackVisibility: 'visible' | 'none' = visibility['imported-tracks']
      ? 'visible'
      : 'none';
    const highlightVisibility: 'visible' | 'none' = logicalLayerVisible(
      'track-elevation-gradient',
      visibility,
    )
      ? 'visible'
      : 'none';
    // A `null` color paints each feature with its own grade color.
    const lineLayers: readonly {
      readonly id: string;
      readonly source: string;
      readonly visibility: 'visible' | 'none';
      readonly color: string | null;
      readonly width: number;
    }[] = [
      {
        id: importedTrackLayerIds.highlight,
        source: mapSourceIds.importedTrackHighlight,
        visibility: highlightVisibility,
        color: null,
        width: importedTrackLineWidth,
      },
      ...importedTrackFocusSlots.flatMap(
        ({ source, layerIds: [casing, line, highlight] }) => [
          {
            id: casing,
            source,
            visibility: trackVisibility,
            color: mapVisualPalette.userGeometry.gpxTrackCasing,
            width: importedTrackCasingWidth,
          },
          {
            id: line,
            source,
            visibility: trackVisibility,
            color: mapVisualPalette.userGeometry.gpxTrack,
            width: importedTrackLineWidth,
          },
          {
            id: highlight,
            source,
            visibility: highlightVisibility,
            color: null,
            width: importedTrackLineWidth,
          },
        ],
      ),
    ];
    for (const layer of lineLayers) {
      if (map.getLayer(layer.id) !== undefined) continue;
      map.addLayer({
        id: layer.id,
        type: 'line',
        source: layer.source,
        layout: {
          visibility: layer.visibility,
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': layer.color ?? ['get', 'color'],
          'line-width': layer.width,
          // applyImportedTrackPaint sets the real opacity right after creation.
          'line-opacity': 0,
        },
      });
    }
    this.ensureImportedTrackLayerOrder(map);
    this.applyImportedTrackPaint();
  }

  private reconcileTrackPointSelection(): void {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) return;
    const selection = this.#trackPointSelection;
    this.syncGeoJsonSource(
      map,
      mapSourceIds.trackPointSelection,
      (): FeatureCollection<
        MultiLineString | MultiPoint,
        { readonly kind: 'line' | 'points' }
      > => ({
        type: 'FeatureCollection',
        features:
          selection === null
            ? []
            : [
                {
                  type: 'Feature',
                  properties: { kind: 'line' },
                  geometry: {
                    type: 'MultiLineString',
                    coordinates: selection.lines
                      .filter((line) => line.length >= 2)
                      .map((line) => line.map((coordinate) => [...coordinate])),
                  },
                },
                {
                  type: 'Feature',
                  properties: { kind: 'points' },
                  geometry: {
                    type: 'MultiPoint',
                    coordinates: selection.points.map((coordinate) => [...coordinate]),
                  },
                },
              ],
      }),
    );
    const color = mapVisualPalette.userGeometry.gpxTrackHighlight;
    let created = false;
    if (map.getLayer(trackPointSelectionLayerIds.line) === undefined) {
      map.addLayer({
        id: trackPointSelectionLayerIds.line,
        type: 'line',
        source: mapSourceIds.trackPointSelection,
        filter: ['==', ['get', 'kind'], 'line'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': color,
          'line-width': importedTrackCasingWidth + 3,
          'line-opacity': 0.8,
        },
      });
      created = true;
    }
    if (map.getLayer(trackPointSelectionLayerIds.points) === undefined) {
      map.addLayer({
        id: trackPointSelectionLayerIds.points,
        type: 'circle',
        source: mapSourceIds.trackPointSelection,
        filter: ['==', ['get', 'kind'], 'points'],
        paint: {
          'circle-color': color,
          'circle-radius': 6,
          'circle-stroke-color': mapVisualPalette.userGeometry.gpxTrack,
          'circle-stroke-width': 2,
        },
      });
      created = true;
    }
    // Drag selection updates only the source; new layers need ordering once, and
    // styledata re-checks order through reconcileImportedTrack.
    if (created) this.ensureImportedTrackLayerOrder(map);
  }

  private reconcileImportedTrackTrace(): void {
    const map = this.#map;
    if (map?.getLayer(mapLayerIds.background) === undefined) return;
    this.syncGeoJsonSource(
      map,
      mapSourceIds.importedTrackTrace,
      (): FeatureCollection<Point> => ({
        type: 'FeatureCollection',
        features:
          this.#importedTrackTraceCoordinate === null
            ? []
            : [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: {
                    type: 'Point',
                    coordinates: [...this.#importedTrackTraceCoordinate],
                  },
                },
              ],
      }),
    );
    if (map.getLayer(importedTrackLayerIds.trace) === undefined) {
      map.addLayer({
        id: importedTrackLayerIds.trace,
        type: 'circle',
        source: mapSourceIds.importedTrackTrace,
        layout: {
          visibility: mapLayerStore.getState().visibility['imported-tracks']
            ? 'visible'
            : 'none',
        },
        // The hovered point is orange with a white ring; selected points ring in blue.
        paint: {
          'circle-color': mapVisualPalette.userGeometry.gpxTrackHighlight,
          'circle-radius': 6,
          'circle-stroke-color': '#FFFFFF',
          'circle-stroke-width': 2,
        },
      });
      // Hover moves the trace point every frame; only a new layer needs ordering, and
      // styledata re-checks order through reconcileImportedTrack.
      this.ensureImportedTrackLayerOrder(map);
    }
  }

  /**
   * Keeps the imported-track lines, then the track-point selection line, as the last
   * lines before the first basemap icons, so they draw above route-plan and ruler lines;
   * then restores the point overlays drawn above everything.
   */
  private ensureImportedTrackLayerOrder(map: MapLibreMap): void {
    const orderedTrackLayerIds = [
      importedTrackLayerIds.casing,
      importedTrackLayerIds.line,
      importedTrackLayerIds.highlight,
      ...importedTrackFocusSlots.flatMap(({ layerIds }) => layerIds),
      trackPointSelectionLayerIds.line,
    ].filter((layerId) => map.getLayer(layerId) !== undefined);
    const layerIds = map.getLayersOrder();
    const labelIndex = layerIds.indexOf(mapInsertionPoints.importedTracksBeforeLayerId);
    const trackOrderIsCorrect =
      labelIndex >= orderedTrackLayerIds.length &&
      orderedTrackLayerIds.every(
        (layerId, index) =>
          layerIds[labelIndex - orderedTrackLayerIds.length + index] === layerId,
      );
    if (!trackOrderIsCorrect) {
      for (const layerId of orderedTrackLayerIds) {
        map.moveLayer(layerId, mapInsertionPoints.importedTracksBeforeLayerId);
      }
    }
    this.ensureTopLayerOrder(map);
  }

  /**
   * Writes the shared track opacity, dimming the track by how visible the focus overlays
   * are; only changed values reach MapLibre.
   */
  private applyImportedTrackPaint(): void {
    const map = this.#map;
    if (map === null) return;
    const { importedTrackOpacity: opacity } = mapLayerStore.getState();
    // Smoothstep eases each overlay; the track dims by their combined visibility, which
    // stays constant through a cross-fade.
    const [first, second] = this.#importedTrackFocusWeights.map(
      (weight) => weight * weight * (3 - 2 * weight),
    );
    const focusVisibility = [first ?? 0, second ?? 0] as const;
    const dimming =
      Math.min(1, focusVisibility[0] + focusVisibility[1]) *
      (1 - importedTrackDimmedOpacityFactor);
    const trackOpacity = opacity * (1 - dimming);
    const opacityByLayer: readonly (readonly [
      string,
      'line-opacity' | 'icon-opacity' | 'text-opacity',
      number,
    ])[] = [
      [importedTrackLayerIds.casing, 'line-opacity', trackOpacity],
      [importedTrackLayerIds.line, 'line-opacity', trackOpacity],
      [importedTrackLayerIds.highlight, 'line-opacity', trackOpacity],
      ...importedTrackFocusSlots.flatMap(({ layerIds }, slot) =>
        layerIds.map(
          (layerId) =>
            [
              layerId,
              'line-opacity',
              opacity * focusVisibility[slot === 0 ? 0 : 1],
            ] as const,
        ),
      ),
      [importedTrackLayerIds.endpoints, 'icon-opacity', opacity],
      ...[importedTrackLayerIds.hourTimes, importedTrackLayerIds.endpointTimes].flatMap(
        (layerId) =>
          [
            [layerId, 'icon-opacity', opacity],
            [layerId, 'text-opacity', opacity],
          ] as const,
      ),
    ];
    for (const [layerId, property, value] of opacityByLayer) {
      const layer = map.getLayer(layerId);
      const key = `${layerId}/${property}`;
      const applied = this.#importedTrackPaint.get(key);
      if (
        layer === undefined ||
        (applied?.layer === layer && applied.value === value)
      ) {
        continue;
      }
      map.setPaintProperty(layerId, property, value);
      this.#importedTrackPaint.set(key, { layer, value });
    }
  }

  private currentMapVisualMode(): MapVisualMode {
    const state = mapLayerStore.getState();
    const sentinelLoadingOrReadyAndVisible =
      state.visibility['satellite-imagery'] &&
      (this.#stagingSourceId !== null ||
        state.appliedMosaic.status === 'loading' ||
        this.#progressiveRasterSourceId !== null ||
        [...this.#mosaicEntries.values()].some(
          (entry) => !this.#waitingForRasterData.has(entry.slot.sourceId),
        ) ||
        (this.#activeSlot !== null &&
          !this.#waitingForRasterData.has(this.#activeSlot.sourceId) &&
          state.appliedImagery.status !== 'hidden'));
    const staticBasemapReadyAndVisible = staticSatelliteLayerIds.some(
      (layerId) =>
        state.visibility[layerId] &&
        staticSatelliteReadinessSourceIdsByLayer[layerId].some((sourceId) =>
          this.#readySatelliteBasemapSourceIds.has(sourceId),
        ),
    );
    return sentinelLoadingOrReadyAndVisible || staticBasemapReadyAndVisible
      ? 'satellite'
      : 'vector';
  }

  private applyMapVisualMode(): void {
    const map = this.#map;
    if (map === null) return;
    const mode = this.currentMapVisualMode();
    const modePaint: MapVisualModePaint = mapVisualModePaint[mode];
    const layers = Object.entries(modePaint);
    const modeChanged = this.#appliedVisualMode !== mode;
    const layerChanged = layers.some(
      ([layerId]) =>
        map.getLayer(layerId) !== this.#visualModeLayerAnchors.get(layerId),
    );
    if (!modeChanged && !layerChanged) {
      this.applyOpenStreetMapOpacity();
      return;
    }
    this.#appliedVisualMode = mode;
    this.#visualModeLayerAnchors.clear();
    for (const [layerId, properties] of layers) {
      const layer = map.getLayer(layerId);
      if (layer === undefined) continue;
      this.#visualModeLayerAnchors.set(layerId, layer);
      for (const property of mapVisualModePaintPropertyNames) {
        const value = properties[property];
        if (value !== undefined) {
          map.setPaintProperty(layerId, property, value);
        }
      }
    }
    this.applyOpenStreetMapOpacity(true);
  }

  private applyOpenStreetMapOpacity(force = false): void {
    const map = this.#map;
    if (map === null) return;
    const opacity = mapLayerStore.getState().openStreetMapOpacity;
    const layerChanged = Object.keys(openStreetMapOpacityProperties).some(
      (layerId) =>
        map.getLayer(layerId) !== this.#openStreetMapOpacityLayerAnchors.get(layerId),
    );
    if (!force && !layerChanged && this.#appliedOpenStreetMapOpacity === opacity)
      return;
    this.#appliedOpenStreetMapOpacity = opacity;
    this.#openStreetMapOpacityLayerAnchors.clear();
    const paint = openStreetMapOpacityPaint(this.currentMapVisualMode(), opacity);
    for (const [layerId, properties] of Object.entries(paint)) {
      const layer = map.getLayer(layerId);
      if (layer === undefined) continue;
      this.#openStreetMapOpacityLayerAnchors.set(layerId, layer);
      for (const property of mapVisualModePaintPropertyNames) {
        const value = properties[property];
        if (value !== undefined) map.setPaintProperty(layerId, property, value);
      }
    }
  }

  private updateFootprint(map: MapLibreMap, scene: SatelliteScene): void {
    const data = {
      type: 'Feature' as const,
      properties: {},
      geometry: scene.footprint,
    };
    if (map.getLayer(sentinelMapLayerIds.footprint) !== undefined) {
      map.removeLayer(sentinelMapLayerIds.footprint);
    }
    if (map.getSource(mapSourceIds.sentinelFootprint) !== undefined) {
      map.removeSource(mapSourceIds.sentinelFootprint);
    }
    map.addSource(mapSourceIds.sentinelFootprint, { type: 'geojson', data });
    map.addLayer(
      {
        id: sentinelMapLayerIds.footprint,
        type: 'line',
        source: mapSourceIds.sentinelFootprint,
        paint: { ...satelliteFootprintPaint },
      },
      mapInsertionPoints.satelliteFootprintBeforeLayerId,
    );
  }

  private removeFootprint(map: MapLibreMap): void {
    if (map.getLayer(sentinelMapLayerIds.footprint) !== undefined) {
      map.removeLayer(sentinelMapLayerIds.footprint);
    }
    if (map.getSource(mapSourceIds.sentinelFootprint) !== undefined) {
      map.removeSource(mapSourceIds.sentinelFootprint);
    }
  }

  private waitForSource(
    map: MapLibreMap,
    sourceId: string,
    signal: AbortSignal,
    readiness: RasterSourceReadiness = 'stable',
  ): Promise<void> {
    if (signal.aborted)
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    return new Promise((resolve, reject) => {
      let stabilityTimer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (stabilityTimer !== null) clearTimeout(stabilityTimer);
        signal.removeEventListener('abort', handleAbort);
        map.off('sourcedata', handleSourceData);
        map.off('error', handleError);
      };
      const succeed = () => {
        cleanup();
        resolve();
      };
      const fail = (error: Error) => {
        cleanup();
        reject(error);
      };
      const handleAbort = () => {
        fail(new DOMException('Aborted', 'AbortError'));
      };
      const scheduleStableSuccess = (allowPartial: boolean) => {
        if (stabilityTimer !== null) return;
        stabilityTimer = setTimeout(() => {
          stabilityTimer = null;
          try {
            if (
              map.isSourceLoaded(sourceId) &&
              (allowPartial ||
                !this.#rasterRecoveries.has(sourceId) ||
                this.isRasterSourceRecoveryComplete(sourceId))
            ) {
              succeed();
            }
          } catch {
            // A superseding request can remove the staging source before its timer fires.
          }
        }, rasterSourceStabilityMs);
      };
      const handleSourceData = (event: MapSourceDataEvent) => {
        if (event.sourceId !== sourceId) return;
        if (event.sourceDataType === 'content') {
          this.startProgressiveRasterRendering(map, sourceId);
        }
        const recoveredFailedTiles = this.handleRasterSourceData(event);
        const loaded = event.isSourceLoaded || map.isSourceLoaded(sourceId);
        if (loaded && (!this.#rasterRecoveries.has(sourceId) || recoveredFailedTiles)) {
          if (readiness === 'loaded') succeed();
          else scheduleStableSuccess(false);
        }
      };
      const handleError = (event: MapLibreErrorEvent) => {
        const attributedSourceId = this.getRasterSourceId(event);
        if (attributedSourceId !== sourceId) {
          const details = mapFailureDetails(event);
          const isAmbiguousTerminalMosaicFailure =
            attributedSourceId === null &&
            sourceIdFromError(event) === null &&
            requestUrlFromError(event) === null &&
            this.#pendingMosaicSourceIds.size > 1 &&
            this.#pendingMosaicSourceIds.has(sourceId) &&
            (details.reason === 'rate-limit' || details.reason === 'no-response');
          if (!isAmbiguousTerminalMosaicFailure) return;
          fail(
            new SentinelRasterLoadError({
              code: 'tile-failed',
              reason: details.reason,
              httpStatus: details.httpStatus,
            }),
          );
          return;
        }
        clearTimeout(stabilityTimer ?? undefined);
        stabilityTimer = null;
        const recovery = this.handleRasterSourceFailure(event);
        if (recovery.state === 'not-retryable') {
          const { reason, httpStatus } = mapFailureDetails(event);
          fail(
            new SentinelRasterLoadError({ code: 'tile-failed', reason, httpStatus }),
          );
          return;
        }
        if (recovery.state === 'exhausted') {
          scheduleStableSuccess(true);
          return;
        }
        if (recovery.state === 'alternative-provider') return;
      };
      signal.addEventListener('abort', handleAbort, { once: true });
      map.on('sourcedata', handleSourceData);
      map.on('error', handleError);
      try {
        if (
          map.isSourceLoaded(sourceId) &&
          (!this.#rasterRecoveries.has(sourceId) ||
            this.isRasterSourceRecoveryComplete(sourceId))
        ) {
          this.startProgressiveRasterRendering(map, sourceId);
          succeed();
        }
      } catch {
        // A superseding style replacement can remove the source after registration.
      }
    });
  }

  private rasterSlotForSource(sourceId: string): RasterLayerSlot | null {
    const fixedSlot = rasterSlots.find((candidate) => candidate.sourceId === sourceId);
    if (fixedSlot !== undefined) return fixedSlot;
    const stagingEntry = this.#stagingMosaicEntries.get(sourceId);
    if (stagingEntry !== undefined) return stagingEntry.slot;
    for (const entry of this.#mosaicEntries.values()) {
      if (entry.slot.sourceId === sourceId) return entry.slot;
    }
    return null;
  }

  private sceneForRasterSource(sourceId: string): SatelliteScene | null {
    if (this.#stagingSourceId === sourceId) return this.#stagingScene;
    if (this.#activeSlot?.sourceId === sourceId) return this.#appliedScene;
    const stagingEntry = this.#stagingMosaicEntries.get(sourceId);
    if (stagingEntry !== undefined) return stagingEntry.scene;
    for (const entry of this.#mosaicEntries.values()) {
      if (entry.slot.sourceId === sourceId) return entry.scene;
    }
    return null;
  }

  private isOwnedRasterSource(sourceId: string): boolean {
    return this.rasterSlotForSource(sourceId) !== null;
  }

  private removeSlot(map: MapLibreMap, slot: RasterLayerSlot): void {
    if (this.#directFallbackSources.has(slot.sourceId)) {
      // MapLibre can wrap an aborted custom-protocol request as an unscoped error after
      // source removal. Keep a short, satellite-only grace window for that late event.
      this.#expectedRasterCancellationUntil =
        Date.now() + canceledDirectSourceErrorWindowMs;
    }
    const removedProgressiveSource = this.#progressiveRasterSourceId === slot.sourceId;
    if (removedProgressiveSource) this.#progressiveRasterSourceId = null;
    this.#directFallbackUrls.delete(slot.sourceId);
    this.#rasterTileUrls.delete(slot.sourceId);
    this.#staleRendererTileUrls.delete(slot.sourceId);
    this.#directFallbackSources.delete(slot.sourceId);
    this.#pendingDirectFallbacks.delete(slot.sourceId);
    this.#waitingForRasterData.delete(slot.sourceId);
    if (map.getLayer(slot.layerId) !== undefined) map.removeLayer(slot.layerId);
    if (map.getSource(slot.sourceId) !== undefined) map.removeSource(slot.sourceId);
    if (removedProgressiveSource) this.applyMapVisualMode();
  }

  private startProgressiveRasterRendering(map: MapLibreMap, sourceId: string): void {
    const slot = this.rasterSlotForSource(sourceId);
    if (slot === null || map.getLayer(slot.layerId) === undefined) return;
    this.#waitingForRasterData.delete(sourceId);
    map.setPaintProperty(slot.layerId, 'raster-opacity', 1);
    this.#progressiveRasterSourceId = sourceId;
    this.applyMapVisualMode();
  }

  private getOrCreateRasterRecovery(
    sourceId: string,
    details: ReturnType<typeof mapFailureDetails>,
  ): RasterRecoveryTracker {
    const existing = this.#rasterRecoveries.get(sourceId);
    if (existing !== undefined) return existing;
    const tracker: RasterRecoveryTracker = {
      attempts: 0,
      timer: null,
      pendingTiles: new Map<string, RasterTileCoordinate>(),
      hasUnscopedFailure: false,
      lastDetails: details,
      scheduledDelayMs: 0,
    };
    this.#rasterRecoveries.set(sourceId, tracker);
    return tracker;
  }

  private activateDirectFallback(
    sourceId: string,
    event: MapLibreErrorEvent,
    details: ReturnType<typeof mapFailureDetails>,
  ): boolean {
    if (this.#directFallbackSources.has(sourceId)) return false;
    const map = this.#map;
    const fallbackUrl = this.#directFallbackUrls.get(sourceId);
    const slot = this.rasterSlotForSource(sourceId);
    const scene = this.sceneForRasterSource(sourceId);
    if (map === null || fallbackUrl === undefined || slot === null || scene === null) {
      return false;
    }

    const tracker = this.getOrCreateRasterRecovery(sourceId, details);
    tracker.lastDetails = details;
    const coordinate = tileCoordinateFromEvent(event);
    if (coordinate === null) tracker.hasUnscopedFailure = true;
    else tracker.pendingTiles.set(this.tileCoordinateKey(coordinate), coordinate);

    this.#directFallbackSources.add(sourceId);
    this.#pendingDirectFallbacks.add(sourceId);
    const wasProgressive = this.#progressiveRasterSourceId === sourceId;
    this.#waitingForRasterData.add(sourceId);
    if (wasProgressive) {
      this.#progressiveRasterSourceId = null;
      this.applyMapVisualMode();
    }
    try {
      const previousTileUrl = this.#rasterTileUrls.get(sourceId);
      if (previousTileUrl !== undefined) {
        this.#staleRendererTileUrls.set(sourceId, previousTileUrl);
      }
      // Replacing a raster template in place can leave MapLibre's fading tile set
      // referencing textures released by the source reload. Recreate the native
      // source and layer so the direct provider starts with a clean tile lifecycle.
      map.removeLayer(slot.layerId);
      map.removeSource(slot.sourceId);
      map.addSource(slot.sourceId, {
        type: 'raster',
        tiles: [fallbackUrl],
        tileSize: this.renderer.tileSize,
        minzoom: this.renderer.minZoom,
        maxzoom: this.renderer.maxZoom,
        bounds: satelliteSceneBounds(scene),
        attribution: this.renderer.attribution,
      });
      map.addLayer(
        {
          id: slot.layerId,
          type: 'raster',
          source: slot.sourceId,
          layout: { visibility: 'visible' },
          paint: { ...sentinelRasterPaint },
        },
        mapInsertionPoints.satelliteBeforeLayerId,
      );
      this.orderMosaicLayers(map);
      this.#rasterTileUrls.set(sourceId, fallbackUrl);
      // MapLibre sends one ErrorEvent to the global map listener and the temporary
      // source-readiness listener. Both must observe the same successful transition.
      this.#directFallbackHandledEvents.add(event);
      mapLayerStore.setState({ automaticAlternativeProviderState: 'switching' });
    } catch {
      this.#directFallbackSources.delete(sourceId);
      this.#pendingDirectFallbacks.delete(sourceId);
      this.#waitingForRasterData.delete(sourceId);
      if (wasProgressive) {
        this.startProgressiveRasterRendering(map, sourceId);
      }
      this.cancelRasterRecovery(sourceId);
      return false;
    }
    this.logger.log({
      level: 'warn',
      name: 'satellite.imagery.alternative-provider-started',
      data: {
        reason: details.reason,
        sourceId,
        ...(details.httpStatus === null ? {} : { status: details.httpStatus }),
      },
    });
    return true;
  }

  private isStaleRendererFailure(
    sourceId: string,
    event: MapLibreErrorEvent,
    details: ReturnType<typeof mapFailureDetails>,
  ): boolean {
    if (
      !this.#directFallbackSources.has(sourceId) ||
      !this.#pendingDirectFallbacks.has(sourceId)
    ) {
      return false;
    }
    const requestUrl = requestUrlFromError(event);
    const fallbackUrl = this.#directFallbackUrls.get(sourceId);
    if (
      requestUrl !== null &&
      fallbackUrl !== undefined &&
      requestMatchesTileTemplate(requestUrl, fallbackUrl)
    ) {
      return false;
    }
    const previousUrl = this.#staleRendererTileUrls.get(sourceId);
    if (requestUrl !== null && previousUrl !== undefined) {
      return requestMatchesTileTemplate(requestUrl, previousUrl);
    }
    // The direct protocol does not issue hosted-renderer HTTP responses. A source-less
    // 429 received during the transition is therefore another already-started server tile.
    return details.reason === 'rate-limit';
  }

  private scheduleRasterRecovery(
    sourceId: string,
    tracker: RasterRecoveryTracker,
  ): RasterRecoveryRequest {
    const retryAttempt = tracker.attempts + 1;
    const delayMs = rasterRecoveryBaseDelayMs * 2 ** tracker.attempts;
    tracker.scheduledDelayMs = delayMs;
    tracker.timer = setTimeout(() => {
      tracker.timer = null;
      tracker.scheduledDelayMs = 0;
      const map = this.#map;
      if (map?.getSource(sourceId) === undefined) {
        this.cancelRasterRecovery(sourceId);
        return;
      }
      tracker.attempts = retryAttempt;
      const tileIds = [...tracker.pendingTiles.values()];
      try {
        map.refreshTiles(sourceId, tileIds.length === 0 ? undefined : tileIds);
        this.logger.log({
          level: 'info',
          name: 'satellite.imagery.retry-requested',
          data: {
            attempt: retryAttempt,
            count: tileIds.length,
            reason: tracker.lastDetails.reason,
            sourceId,
            ...(tracker.lastDetails.httpStatus === null
              ? {}
              : { status: tracker.lastDetails.httpStatus }),
          },
        });
      } catch {
        this.logger.log({
          level: 'warn',
          name: 'satellite.imagery.retry-failed',
          data: { attempt: retryAttempt, sourceId },
        });
      }
    }, delayMs);
    return { state: 'scheduled', retryAttempt, retryDelayMs: delayMs };
  }

  private tileCoordinateKey(coordinate: RasterTileCoordinate): string {
    return `${String(coordinate.z)}/${String(coordinate.x)}/${String(coordinate.y)}`;
  }

  private cancelRasterRecovery(sourceId?: string): void {
    if (sourceId !== undefined) {
      const tracker = this.#rasterRecoveries.get(sourceId);
      if (tracker?.timer !== null && tracker?.timer !== undefined) {
        clearTimeout(tracker.timer);
      }
      this.#rasterRecoveries.delete(sourceId);
      return;
    }
    for (const tracker of this.#rasterRecoveries.values()) {
      if (tracker.timer !== null) clearTimeout(tracker.timer);
    }
    this.#rasterRecoveries.clear();
  }

  private async ensureWeatherMapProtocol(): Promise<void> {
    if (this.#weatherProtocolRegistered) return;
    this.#weatherProtocolRegistration ??= this.registerWeatherMapProtocol();
    await this.#weatherProtocolRegistration;
    if (this.#disposed) {
      throw new Error('The weather map protocol is unavailable.');
    }
  }

  private async registerWeatherMapProtocol(): Promise<void> {
    try {
      await acquireWeatherMapProtocol();
      if (this.#disposed) {
        releaseWeatherMapProtocol();
        return;
      }
      this.#weatherProtocolRegistered = true;
    } finally {
      this.#weatherProtocolRegistration = null;
    }
  }

  private readonly handleWeatherMapDataLoading = (): void => {
    if (!mapLayerStore.getState().weatherMap.enabled) return;
    this.updateWeatherMapBounds();
  };

  private updateWeatherMapBounds(): void {
    const map = this.#map;
    if (map === null || weatherMapProtocolModule === null) return;
    const bounds = map.getBounds();
    weatherMapProtocolModule.updateCurrentBounds([
      bounds.getWest(),
      bounds.getSouth(),
      bounds.getEast(),
      bounds.getNorth(),
    ]);
  }

  private disableTerrainForWeatherMap(): void {
    const map = this.#map;
    if (map === null) return;
    const state = mapLayerStore.getState();
    this.#weatherSuppressedTerrainVisibility ??= {
      'terrain-relief': state.visibility['terrain-relief'],
      'elevation-isolines': state.visibility['elevation-isolines'],
    };
    if (
      !state.visibility['terrain-relief'] &&
      !state.visibility['elevation-isolines']
    ) {
      return;
    }
    const visibility = {
      ...state.visibility,
      'terrain-relief': false,
      'elevation-isolines': false,
    };
    for (const layerId of ['terrain-relief', 'elevation-isolines'] as const) {
      for (const nativeLayerId of this.nativeLayerIds(layerId)) {
        if (map.getLayer(nativeLayerId) !== undefined) {
          map.setLayoutProperty(nativeLayerId, 'visibility', 'none');
        }
      }
    }
    mapLayerStore.setState({ visibility });
    this.reconcileTerrainOverlays();
    this.logger.log({
      level: 'info',
      name: 'weather.map.terrain-overlays-hidden',
    });
  }

  private restoreTerrainAfterWeatherMap(): void {
    const previousVisibility = this.#weatherSuppressedTerrainVisibility;
    if (previousVisibility === null) return;
    this.#weatherSuppressedTerrainVisibility = null;
    const map = this.#map;
    const visibility = {
      ...mapLayerStore.getState().visibility,
      ...previousVisibility,
    };
    if (map !== null) {
      for (const layerId of ['terrain-relief', 'elevation-isolines'] as const) {
        for (const nativeLayerId of this.nativeLayerIds(layerId)) {
          if (map.getLayer(nativeLayerId) !== undefined) {
            map.setLayoutProperty(
              nativeLayerId,
              'visibility',
              previousVisibility[layerId] ? 'visible' : 'none',
            );
          }
        }
      }
    }
    mapLayerStore.setState({ visibility });
    if (map !== null) this.reconcileTerrainOverlays();
    this.persistStableState();
    this.logger.log({
      level: 'info',
      name: 'weather.map.terrain-overlays-restored',
    });
  }

  private weatherMapUrl(
    selectedTimeIndex: number,
    variable: 'cloud_cover' | 'precipitation' | 'wind_u_component_10m',
    arrows = false,
  ): string {
    if (this.weatherMap === undefined) throw new Error('Weather map is unavailable.');
    const url = new URL(this.weatherMap.metadataUrl);
    url.searchParams.set('time_step', `valid_times_${String(selectedTimeIndex)}`);
    url.searchParams.set('tile_size', '256');
    url.searchParams.set('variable', variable);
    if (arrows) url.searchParams.set('arrows', 'true');
    if (variable !== 'wind_u_component_10m') {
      url.searchParams.set('color_blend', 'true');
    }
    return `${weatherMapProtocolId}://${url.toString()}`;
  }

  private reconcileWeatherMap(): void {
    const map = this.#map;
    const weatherMap = mapLayerStore.getState().weatherMap;
    if (
      map === null ||
      !weatherMap.enabled ||
      weatherMap.status !== 'ready' ||
      weatherMap.selectedTimeIndex === null
    ) {
      return;
    }
    if (map.getLayer(mapInsertionPoints.weatherBeforeLayerId) === undefined) return;
    const complete = orderedWeatherMapLayerIds.every(
      (layerId) => map.getLayer(layerId) !== undefined,
    );
    if (!complete) {
      this.replaceWeatherMapFrame(weatherMap.selectedTimeIndex);
      return;
    }
    this.applyWeatherMapOpacity();
    this.ensureWeatherMapLayerOrder(map);
  }

  private ensureWeatherMapLayerOrder(map: MapLibreMap): void {
    const layerIds = map.getLayersOrder();
    const beforeIndex = layerIds.indexOf(mapInsertionPoints.weatherBeforeLayerId);
    const orderIsCorrect =
      beforeIndex >= orderedWeatherMapLayerIds.length &&
      orderedWeatherMapLayerIds.every(
        (layerId, index) =>
          layerIds[beforeIndex - orderedWeatherMapLayerIds.length + index] === layerId,
      );
    if (orderIsCorrect) return;
    for (const layerId of orderedWeatherMapLayerIds) {
      map.moveLayer(layerId, mapInsertionPoints.weatherBeforeLayerId);
    }
  }

  private replaceWeatherMapFrame(selectedTimeIndex: number): void {
    const map = this.#map;
    if (map?.getLayer(mapInsertionPoints.weatherBeforeLayerId) === undefined) {
      throw new Error('The map style is not ready for weather layers.');
    }
    this.removeWeatherMap();
    const opacity = mapLayerStore.getState().weatherMap.opacity;
    map.addSource(mapSourceIds.weatherClouds, {
      type: 'raster',
      url: this.weatherMapUrl(selectedTimeIndex, 'cloud_cover'),
      maxzoom: 12,
      attribution: 'Weather data © Open-Meteo · ECMWF',
    });
    map.addLayer(
      {
        id: weatherMapLayerIds.clouds,
        type: 'raster',
        source: mapSourceIds.weatherClouds,
        paint: {
          'raster-opacity': weatherCloudOpacity * opacity,
          'raster-fade-duration': 0,
        },
      },
      mapInsertionPoints.weatherBeforeLayerId,
    );
    map.addSource(mapSourceIds.weatherPrecipitation, {
      type: 'raster',
      url: this.weatherMapUrl(selectedTimeIndex, 'precipitation'),
      maxzoom: 12,
      attribution: 'Weather data © Open-Meteo · ECMWF',
    });
    map.addLayer(
      {
        id: weatherMapLayerIds.precipitation,
        type: 'raster',
        source: mapSourceIds.weatherPrecipitation,
        paint: {
          'raster-opacity': weatherPrecipitationOpacity * opacity,
          'raster-fade-duration': 0,
        },
      },
      mapInsertionPoints.weatherBeforeLayerId,
    );
    map.addSource(mapSourceIds.weatherWind, {
      type: 'vector',
      url: this.weatherMapUrl(selectedTimeIndex, 'wind_u_component_10m', true),
      attribution: 'Weather data © Open-Meteo · ECMWF',
    });
    map.addLayer(
      {
        id: weatherMapLayerIds.wind,
        type: 'line',
        source: mapSourceIds.weatherWind,
        'source-layer': 'wind-arrows',
        minzoom: 4,
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': '#173941',
          'line-opacity': [
            'interpolate',
            ['linear'],
            ['to-number', ['get', 'value']],
            0,
            0,
            5,
            weatherWindOpacity * opacity * 0.04,
            8,
            weatherWindOpacity * opacity * 0.55,
            15,
            weatherWindOpacity * opacity,
          ],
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
        },
      },
      mapInsertionPoints.weatherBeforeLayerId,
    );
    this.#readyWeatherMapSourceIds.clear();
    const current = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({
      weatherMap: {
        ...current,
        renderProgress: { loadedSourceCount: 0, totalSourceCount: 3 },
      },
    });
    for (const layerId of orderedWeatherMapLayerIds) {
      this.#weatherMapLayerAnchors.set(layerId, map.getLayer(layerId));
    }
    this.#appliedWeatherMapOpacity = opacity;
  }

  private applyWeatherMapOpacity(): void {
    const map = this.#map;
    if (map === null) return;
    const opacity = mapLayerStore.getState().weatherMap.opacity;
    const layerChanged = orderedWeatherMapLayerIds.some(
      (layerId) => map.getLayer(layerId) !== this.#weatherMapLayerAnchors.get(layerId),
    );
    if (opacity === this.#appliedWeatherMapOpacity && !layerChanged) return;
    if (map.getLayer(weatherMapLayerIds.clouds) !== undefined) {
      map.setPaintProperty(
        weatherMapLayerIds.clouds,
        'raster-opacity',
        weatherCloudOpacity * opacity,
      );
    }
    if (map.getLayer(weatherMapLayerIds.precipitation) !== undefined) {
      map.setPaintProperty(
        weatherMapLayerIds.precipitation,
        'raster-opacity',
        weatherPrecipitationOpacity * opacity,
      );
    }
    if (map.getLayer(weatherMapLayerIds.wind) !== undefined) {
      map.setPaintProperty(weatherMapLayerIds.wind, 'line-opacity', [
        'interpolate',
        ['linear'],
        ['to-number', ['get', 'value']],
        0,
        0,
        5,
        weatherWindOpacity * opacity * 0.04,
        8,
        weatherWindOpacity * opacity * 0.55,
        15,
        weatherWindOpacity * opacity,
      ]);
    }
    for (const layerId of orderedWeatherMapLayerIds) {
      this.#weatherMapLayerAnchors.set(layerId, map.getLayer(layerId));
    }
    this.#appliedWeatherMapOpacity = opacity;
  }
  private publishWeatherRenderProgress(): void {
    const weatherMap = mapLayerStore.getState().weatherMap;
    if (!weatherMap.enabled || weatherMap.renderProgress === null) return;
    const loadedSourceCount = this.#readyWeatherMapSourceIds.size;
    mapLayerStore.setState({
      weatherMap: {
        ...weatherMap,
        renderProgress:
          loadedSourceCount >= weatherMap.renderProgress.totalSourceCount
            ? null
            : {
                loadedSourceCount,
                totalSourceCount: weatherMap.renderProgress.totalSourceCount,
              },
      },
    });
  }

  private removeWeatherMap(): void {
    this.#readyWeatherMapSourceIds.clear();
    this.#weatherMapLayerAnchors.clear();
    this.#appliedWeatherMapOpacity = null;
    const map = this.#map;
    if (map === null) return;
    for (const layerId of [
      weatherMapLayerIds.wind,
      weatherMapLayerIds.precipitation,
      weatherMapLayerIds.clouds,
    ]) {
      if (map.getLayer(layerId) !== undefined) map.removeLayer(layerId);
    }
    for (const sourceId of weatherMapSourceIds) {
      if (map.getSource(sourceId) !== undefined) map.removeSource(sourceId);
    }
  }

  private weatherMapCommandFailure(
    problem: WeatherMapProblem,
  ): WeatherMapCommandResult {
    const current = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({
      weatherMap: {
        ...current,
        problem,
      },
    });
    this.logger.log({ level: 'warn', name: 'weather.map.command-failed' });
    return { status: 'failed', problem };
  }

  private weatherMapFailure(problem: WeatherMapProblem): WeatherMapCommandResult {
    const current = mapLayerStore.getState().weatherMap;
    mapLayerStore.setState({
      weatherMap: {
        ...current,
        enabled: false,
        status: 'error',
        renderProgress: null,
        problem,
      },
    });
    this.removeWeatherMap();
    this.restoreTerrainAfterWeatherMap();
    this.logger.log({ level: 'warn', name: 'weather.map.failed' });
    return { status: 'failed', problem };
  }

  private withRasterVisibility(
    snapshot: ReturnType<typeof mapLayerStore.getState>['appliedImagery'],
    visible: boolean,
  ): ReturnType<typeof mapLayerStore.getState>['appliedImagery'] {
    if (
      snapshot.status !== 'ready' &&
      snapshot.status !== 'preview' &&
      snapshot.status !== 'hidden'
    ) {
      return snapshot;
    }
    return visible
      ? {
          status: snapshot.status === 'preview' ? 'preview' : 'ready',
          sceneKey: snapshot.sceneKey,
          sceneId: snapshot.sceneId,
          visible: true,
        }
      : {
          status: 'hidden',
          sceneKey: snapshot.sceneKey,
          sceneId: snapshot.sceneId,
          visible: false,
        };
  }

  private visibilityFailure(problem: MapLayerProblem): MapLayerVisibilityResult {
    mapLayerStore.setState({ layerProblem: problem });
    this.logger.log({ level: 'warn', name: 'map.layer.visibility-failed' });
    return { status: 'failed', problem };
  }

  private applyFailure(
    sceneKey: string,
    problem: SceneApplyProblem,
    previousSceneKey: string | null = null,
  ): SatelliteImageryCommandResult {
    const message = describeSceneApplyProblem(problem);
    mapLayerStore.setState({
      appliedImagery: { status: 'failed', sceneKey, previousSceneKey, problem },
      layerProblem: { code: 'satellite-imagery-failed', problem },
    });
    this.logger.log({
      level: 'warn',
      name: 'satellite.imagery.apply-failed',
      message,
    });
    return { status: 'failed', problem };
  }
}
