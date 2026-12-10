import Dexie, { type EntityTable } from 'dexie';
import { z } from 'zod';

import {
  defaultMapSharePreferences,
  type MapSharePreferences,
} from '@/application/map/MapSharePreferences';
import {
  defaultWeatherIntervalPreferences,
  type WeatherIntervalPreferences,
  type MarkerWeatherWeekday,
} from '@/application/weather/MarkerWeatherForecast';
import {
  TRACK_WEATHER_LATEST_START_HOUR,
  TRACK_WEATHER_MAXIMUM_PACE_FACTOR,
  TRACK_WEATHER_MAXIMUM_STOP_FACTOR,
  TRACK_WEATHER_MINIMUM_PACE_FACTOR,
  TRACK_WEATHER_MINIMUM_STOP_FACTOR,
  TRACK_WEATHER_PACE_FACTOR_STEP,
  TRACK_WEATHER_START_HOUR_STEP,
  TRACK_WEATHER_STOP_FACTOR_STEP,
  adjustedTrackRouteTiming,
  defaultTrackWeatherPreferences,
  recordedRouteStart,
  type TrackWeatherPreferences,
} from '@/application/weather/TrackWeatherForecast';
import {
  builtInBorderZoneSettings,
  maximumBorderZoneKilometers,
  type BorderZoneSettings,
} from '@/domain/borders/borderZones';
import {
  MAXIMUM_CUSTOM_HIKING_TIME_PRESETS,
  MAXIMUM_HIKING_ALTITUDE_BANDS,
  MAXIMUM_HIKING_PACE_KNOTS,
  MAXIMUM_HIKING_TIME_PRESET_NAME_LENGTH,
  defaultHikingTimePresetSettings,
  hikingTimePresets,
  isBuiltInHikingTimePreset,
  sameHikingTimePresetSettings,
  validHikingTimeParameters,
  type HikingTimeParameters,
  type HikingTimePresetSettings,
} from '@/domain/tracks/hikingTime';
import { APP_LOCALES, type AppLocale } from '@/domain/localization/appLocale';

import type { DiagnosticLogger } from '@/application/ports/DiagnosticLogger';
import {
  SavedMarkerStorageError,
  type SavedMarkerRepository,
} from '@/application/ports/SavedMarkerRepository';
import {
  LocalTrackStorageError,
  type LocalTrackRepository,
} from '@/application/ports/LocalTrackRepository';
import {
  normalizeMapCamera,
  type MapCamera,
  type MapCameraRepository,
  type MapViewMode,
  type MapViewState,
} from '@/application/ports/MapCameraRepository';
import {
  TrackFolderStorageError,
  type NewTrackFolder,
  type TrackFolderRepository,
} from '@/application/ports/TrackFolderRepository';
import type {
  MapLayerPreferencesRepository,
  PersistedMapLayerPreferences,
} from '@/application/ports/MapLayerPreferencesRepository';
import {
  defaultSatelliteRenderingMode,
  defaultSatelliteRenderingTuning,
  defaultSunShadowStartTime,
  defaultWeatherMapOpacity,
  sunShadowStartOffsetRanges,
} from '@/application/ports/MapLayerPreferencesRepository';
import { defaultTerrainOverlayPreferences } from '@/application/ports/MapLayerPreferencesRepository';
import type {
  GpxLink,
  GpxMetadataProjection,
  GpxValidationWarning,
  TrackPoint,
} from '@/domain/tracks/gpx';
import {
  SAVED_MARKER_SCHEMA_VERSION,
  markerColorKeys,
  markerIconKeys,
  markerSorts,
  normalizeMarkerName,
  type MarkerIconKey,
  type MarkerSort,
  type SavedMarker,
} from '@/domain/markers/savedMarker';
import {
  LOCAL_TRACK_SCHEMA_VERSION,
  MAXIMUM_TRACK_MARKERS,
  komootElevationPreferences,
  localTrackSegments,
  normalizeLocalTrackName,
  trackSorts,
  type KomootElevationPreference,
  type LocalTrackContent,
  type LocalTrackSummary,
  type TrackMarker,
  type TrackRouteTiming,
  type TrackSort,
} from '@/domain/tracks/localTrack';
import {
  IMPORTS_FOLDER_ID,
  TRACK_FOLDER_SCHEMA_VERSION,
  createDefaultImportsFolder,
  normalizeTrackFolderName,
  trackFolderUpdatedAt,
  type TrackFolder,
} from '@/domain/tracks/trackFolder';
import type { TrackMetrics } from '@/domain/tracks/trackCalculations';
import type { PoiCandidate } from '@/domain/tracks/trackNaming';
import {
  TRACK_LIGHTING_ALGORITHM_VERSION,
  type TrackLightingRecord,
} from '@/domain/tracks/trackLighting';
import {
  TRACK_THUMBNAIL_ALGORITHM_VERSION,
  createTrackThumbnail,
  type TrackThumbnail,
} from '@/domain/tracks/trackThumbnail';

interface SettingRecord {
  readonly key: string;
  readonly value: unknown;
  readonly updatedAt: string;
}

interface PersistedDiagnosticRecord {
  readonly id?: number;
  readonly timestamp: string;
  readonly name: string;
  readonly level: string;
}

export interface TrackSyncState {
  readonly trackId: string;
  readonly contentHash: string;
  readonly lineageHash: string;
  readonly geometryVersion: 1 | 2;
  readonly remoteRevision: number | null;
  readonly pendingKind: 'upsert' | 'metadata' | 'delete' | null;
  /**
   * Account records this geometry replaced in place, newest first. Uploads carry them as
   * metadata `replacesContentHashes`, so other browsers move their copy onto this record.
   */
  readonly replacesContentHashes?: readonly string[];
  /**
   * Earlier geometries saved after the last acknowledged one, newest first. An
   * interrupted run may have uploaded them; the next upload replaces any it finds.
   */
  readonly unconfirmedContentHashes?: readonly string[];
}

/**
 * Bound on each predecessor list in a track sync state and in uploaded metadata. A
 * browser offline through more geometry edits than this would see the record vanish,
 * so the bound is far above realistic edit counts; 256 hashes take about 17 KiB of the
 * 128 KiB metadata limit.
 */
export const MAXIMUM_REPLACED_CONTENT_HASHES = 256;

export function equalTrackSyncStates(
  left: TrackSyncState,
  right: TrackSyncState,
): boolean {
  return (
    left.trackId === right.trackId &&
    left.contentHash === right.contentHash &&
    left.lineageHash === right.lineageHash &&
    left.geometryVersion === right.geometryVersion &&
    left.remoteRevision === right.remoteRevision &&
    left.pendingKind === right.pendingKind &&
    JSON.stringify(left.replacesContentHashes ?? []) ===
      JSON.stringify(right.replacesContentHashes ?? []) &&
    JSON.stringify(left.unconfirmedContentHashes ?? []) ===
      JSON.stringify(right.unconfirmedContentHashes ?? [])
  );
}

function boundedContentHashes(
  hashes: readonly string[],
  excluded: ReadonlySet<string>,
): string[] {
  const result: string[] = [];
  for (const hash of hashes) {
    if (result.length === MAXIMUM_REPLACED_CONTENT_HASHES) break;
    if (!excluded.has(hash) && !result.includes(hash)) result.push(hash);
  }
  return result;
}

/**
 * Returns `state` with the given predecessor lists deduplicated, without its own content
 * hash, capped, and omitted when empty; a hash in both lists stays only in the replaces list.
 */
export function withReplacedContentHashes(
  state: TrackSyncState,
  replaces: readonly string[],
  unconfirmed: readonly string[],
): TrackSyncState {
  const {
    replacesContentHashes: _replaces,
    unconfirmedContentHashes: _unconfirmed,
    ...identity
  } = state;
  const replacesContentHashes = boundedContentHashes(
    replaces,
    new Set([state.contentHash]),
  );
  const unconfirmedContentHashes = boundedContentHashes(
    unconfirmed,
    new Set([state.contentHash, ...replacesContentHashes]),
  );
  return {
    ...identity,
    ...(replacesContentHashes.length === 0 ? {} : { replacesContentHashes }),
    ...(unconfirmedContentHashes.length === 0 ? {} : { unconfirmedContentHashes }),
  };
}

export interface MarkerSyncState {
  readonly markerId: string;
  readonly remoteRevision: number | null;
  readonly pendingKind: 'upsert' | 'delete' | null;
  readonly localVersion: number;
}

const markerSyncStateSchema: z.ZodType<MarkerSyncState> = z
  .object({
    markerId: z.string().min(1).max(200),
    remoteRevision: z.number().int().positive().refine(Number.isSafeInteger).nullable(),
    pendingKind: z.enum(['upsert', 'delete']).nullable(),
    localVersion: z.number().int().positive().refine(Number.isSafeInteger),
  })
  .strict()
  .refine(
    (state) => state.pendingKind !== null || state.remoteRevision !== null,
    'Clean marker state requires a remote revision.',
  );

function equalMarkerSyncStates(
  left: MarkerSyncState | null,
  right: MarkerSyncState | null,
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.markerId === right.markerId &&
      left.remoteRevision === right.remoteRevision &&
      left.pendingKind === right.pendingKind &&
      left.localVersion === right.localVersion)
  );
}

function nextMarkerLocalVersion(state: MarkerSyncState | null): number {
  if (state === null) return 1;
  if (
    !Number.isSafeInteger(state.localVersion) ||
    state.localVersion >= Number.MAX_SAFE_INTEGER
  ) {
    throw new SavedMarkerStorageError(
      'record-invalid',
      'The saved marker version is invalid.',
    );
  }
  return state.localVersion + 1;
}

export interface MarkerSyncEntry {
  readonly marker: SavedMarker | null;
  readonly state: MarkerSyncState;
}

export interface MarkerMergeExpectation {
  readonly markerId: string;
  readonly state: MarkerSyncState | null;
}
export interface RemoteMarkerMergeBatch {
  readonly put: readonly SavedMarker[];
  readonly deleteMarkerIds: readonly string[];
  readonly states: readonly MarkerSyncState[];
  readonly deleteStateIds: readonly string[];
  readonly expected: readonly MarkerMergeExpectation[];
  readonly expectedUserId: string;
  readonly signal?: AbortSignal;
}

export interface RemoteMarkerMergeResult {
  readonly changed: boolean;
}

export interface FolderSyncState {
  readonly folderId: string;
  readonly remoteRevision: number | null;
  readonly pendingKind: 'upsert' | 'delete' | null;
  readonly localVersion: number;
}

export interface FolderSyncEntry {
  readonly folder: TrackFolder | null;
  readonly state: FolderSyncState;
}

export interface FolderMergeExpectation {
  readonly folderId: string;
  readonly state: FolderSyncState | null;
}

export interface RemoteFolderMergeBatch {
  readonly put: readonly TrackFolder[];
  readonly deleteFolderIds: readonly string[];
  readonly states: readonly FolderSyncState[];
  readonly deleteStateIds: readonly string[];
  readonly expected: readonly FolderMergeExpectation[];
  readonly expectedUserId: string;
  /** Local order version this run uploaded, or null when it uploaded no order. */
  readonly acknowledgedOrderVersion: number | null;
  readonly signal?: AbortSignal;
}

export interface RemoteFolderMergeResult {
  readonly changed: boolean;
  readonly tracksChanged: boolean;
}

/** A local folder order waiting for synchronization. */
export interface PendingFolderOrder {
  readonly version: number;
  readonly folderIds: readonly string[];
}

// Settings key holding the version of the latest local folder reorder that has
// not been synchronized yet; absent when the local order is clean.
const folderOrderVersionKey = 'sync.folder-order-version';

const trackFolderIdSchema = z.string().min(1).max(200);

// Browser-local view state: which folders the Tracks list shows collapsed. It lives
// outside the `sync.*` keys and is never uploaded.
const collapsedTrackFoldersKey = 'track-folders.collapsed';
const collapsedTrackFolderIdsSchema = z
  .array(trackFolderIdSchema)
  .max(1_000)
  .refine((ids) => new Set(ids).size === ids.length, 'Folder IDs must be unique.');
const trackFolderIconKeys = ['folder', ...markerIconKeys] as const;
const trackFolderSchema: z.ZodType<TrackFolder> = z
  .object({
    schemaVersion: z.literal(TRACK_FOLDER_SCHEMA_VERSION),
    id: trackFolderIdSchema,
    name: z.string().trim().min(1).max(200),
    normalizedName: z.string().min(1).max(200),
    iconKey: z.enum(trackFolderIconKeys),
    position: z.number().int().nonnegative().refine(Number.isSafeInteger),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict()
  .superRefine((folder, context) => {
    try {
      const normalized = normalizeTrackFolderName(folder.name);
      if (
        folder.name !== normalized.name ||
        folder.normalizedName !== normalized.normalizedName
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Folder names must be normalized.',
        });
      }
    } catch {
      context.addIssue({ code: 'custom', message: 'Folder name is invalid.' });
    }
  });

const folderSyncStateSchema: z.ZodType<FolderSyncState> = z
  .object({
    folderId: trackFolderIdSchema,
    remoteRevision: z.number().int().positive().refine(Number.isSafeInteger).nullable(),
    pendingKind: z.enum(['upsert', 'delete']).nullable(),
    localVersion: z.number().int().positive().refine(Number.isSafeInteger),
  })
  .strict()
  .refine(
    (state) => state.pendingKind !== null || state.remoteRevision !== null,
    'Clean folder state requires a remote revision.',
  );

function parseTrackFolder(value: unknown): TrackFolder | null {
  const parsed = trackFolderSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function validateTrackFolderRecord(value: unknown): TrackFolder {
  const folder = parseTrackFolder(value);
  if (folder === null) {
    throw new TrackFolderStorageError(
      'record-invalid',
      'The track folder record is invalid.',
    );
  }
  return folder;
}

function parseFolderSyncState(value: unknown): FolderSyncState | null {
  const parsed = folderSyncStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function equalFolderSyncStates(
  left: FolderSyncState | null,
  right: FolderSyncState | null,
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.folderId === right.folderId &&
      left.remoteRevision === right.remoteRevision &&
      left.pendingKind === right.pendingKind &&
      left.localVersion === right.localVersion)
  );
}

function nextFolderLocalVersion(state: FolderSyncState | null): number {
  if (state === null) return 1;
  if (
    !Number.isSafeInteger(state.localVersion) ||
    state.localVersion >= Number.MAX_SAFE_INTEGER
  ) {
    throw new TrackFolderStorageError(
      'record-invalid',
      'The track folder version is invalid.',
    );
  }
  return state.localVersion + 1;
}
export interface LocalTrackSyncPair {
  readonly summary: LocalTrackSummary;
  readonly content: LocalTrackContent;
}

/** User-owned records a data archive carries; synchronization bookkeeping stays local. */
export interface UserDataBackup {
  readonly tracks: readonly LocalTrackSyncPair[];
  readonly folders: readonly TrackFolder[];
  readonly markers: readonly SavedMarker[];
  /** Archived preference values by settings key. */
  readonly settings: Readonly<Record<string, unknown>>;
}

/** Records read from an untrusted archive; restoring validates each one before writing. */
export interface UserDataBackupCandidate {
  /** `{ summary, content }` pairs shaped like `LocalTrackSyncPair`. */
  readonly tracks: readonly unknown[];
  readonly folders: readonly unknown[];
  readonly markers: readonly unknown[];
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface RemoteTrackMergeBatch {
  readonly put: readonly LocalTrackSyncPair[];
  readonly deleteTrackIds: readonly string[];
  readonly states: readonly TrackSyncState[];
  readonly expectedStates?: readonly TrackSyncState[];
  readonly expectedUserId?: string;
  readonly signal?: AbortSignal;
  readonly usage: TrackSyncUsage;
}

export interface LocalTrackSyncHash {
  readonly trackId: string;
  readonly contentHash: string;
  readonly legacyContentHash: string;
}

export interface TrackSyncUsage {
  readonly usedBytes: number;
  readonly reservedBytes: number;
  readonly limitBytes: number;
}

const defaultTrackSyncUsage: TrackSyncUsage = {
  usedBytes: 0,
  reservedBytes: 0,
  limitBytes: 8_388_608,
};

const trackSyncEnabledSchema = z.boolean();
const trackSyncUsageSchema: z.ZodType<TrackSyncUsage> = z
  .object({
    usedBytes: z.number().int().nonnegative().max(8_388_608),
    reservedBytes: z.number().int().nonnegative().max(8_388_608),
    limitBytes: z.literal(8_388_608),
  })
  .strict();

const uiPreferencesSchema = z
  .object({
    developerMode: z.boolean(),
    locale: z.enum(APP_LOCALES).nullable().default(null),
    navigationCollapsed: z.boolean().default(false),
    elevationGradeLegendDismissed: z.boolean().default(false),
    markerSort: z.enum(markerSorts).default('created'),
    trackSort: z.enum(trackSorts).default('created'),
    onboardingCompleted: z.boolean().default(false),
    trackSectionExpanded: z.record(z.string(), z.boolean()).default({}),
    komootElevation: z.enum(komootElevationPreferences).default('ask'),
  })
  .strict();

const recentMarkerIconKeysSchema: z.ZodType<readonly MarkerIconKey[]> = z
  .array(z.enum(markerIconKeys))
  .max(21)
  .refine((keys) => new Set(keys).size === keys.length, {
    message: 'Recently used marker icons must be unique.',
  });

interface UiPreferences {
  readonly developerMode: boolean;
  readonly locale: AppLocale | null;
  readonly navigationCollapsed: boolean;
  readonly elevationGradeLegendDismissed: boolean;
  readonly markerSort: MarkerSort;
  readonly trackSort: TrackSort;
  readonly onboardingCompleted: boolean;
  readonly trackSectionExpanded: Readonly<Record<string, boolean>>;
  readonly komootElevation: KomootElevationPreference;
}

const defaultUiPreferences: UiPreferences = {
  developerMode: false,
  locale: null,
  navigationCollapsed: false,
  elevationGradeLegendDismissed: false,
  markerSort: 'created',
  trackSort: 'created',
  onboardingCompleted: false,
  trackSectionExpanded: {},
  komootElevation: 'ask',
};
const markerWeatherWeekdaySchema: z.ZodType<MarkerWeatherWeekday> = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
]);

const markerWeatherPreferencesSchema: z.ZodType<WeatherIntervalPreferences> = z
  .object({
    weekdays: z
      .array(markerWeatherWeekdaySchema)
      .max(2)
      .superRefine((weekdays, context) => {
        if (new Set(weekdays).size !== weekdays.length) {
          context.addIssue({
            code: 'custom',
            message: 'Marker weather weekdays must be unique.',
          });
        }
      }),
    period: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('day') }).strict(),
      z.object({ kind: z.literal('night') }).strict(),
      z
        .object({
          kind: z.literal('custom'),
          startHour: z.number().int().min(0).max(23),
          endHour: z.number().int().min(0).max(23),
        })
        .strict()
        .refine((period) => period.startHour !== period.endHour, {
          message: 'Custom marker weather hours must define a non-empty interval.',
        }),
    ]),
    showOnMap: z.boolean(),
  })
  .strict();

const trackRouteTimingShape = {
  startHour: z
    .number()
    .min(0)
    .max(TRACK_WEATHER_LATEST_START_HOUR)
    .multipleOf(TRACK_WEATHER_START_HOUR_STEP),
  paceFactor: z
    .number()
    .min(TRACK_WEATHER_MINIMUM_PACE_FACTOR)
    .max(TRACK_WEATHER_MAXIMUM_PACE_FACTOR)
    .multipleOf(TRACK_WEATHER_PACE_FACTOR_STEP),
  // Entries saved before these options load with their defaults.
  stopFactor: z
    .number()
    .min(TRACK_WEATHER_MINIMUM_STOP_FACTOR)
    .max(TRACK_WEATHER_MAXIMUM_STOP_FACTOR)
    .multipleOf(TRACK_WEATHER_STOP_FACTOR_STEP)
    .default(1),
  presetId: z.string().min(1).max(200).nullable().default(null),
  ignoreRecordedTime: z.boolean().default(false),
  timeMarkers: z.boolean().nullable().default(null),
  relativeTimeMarkers: z.boolean().default(false),
  hikeDate: z.iso.date().nullable().default(null),
};

const trackRouteTimingSchema: z.ZodType<TrackRouteTiming> = z
  .object(trackRouteTimingShape)
  .strict();

const trackWeatherPreferencesKey = 'weather.track-preferences';
const trackWeatherPreferencesSchema: z.ZodType<TrackWeatherPreferences> = z
  .object({
    expanded: z.boolean(),
    weekday: markerWeatherWeekdaySchema,
  })
  .strict();

/**
 * Records and archives written before route timing moved into the track summaries also
 * keep it per saved track ID, absent before per-track timelines existed. Their light
 * coloring is session view state now and is dropped.
 */
const legacyTrackWeatherPreferencesSchema = z
  .object({
    expanded: z.boolean(),
    weekday: markerWeatherWeekdaySchema,
    timelines: z
      .record(
        z.string().min(1).max(200),
        z
          .object({ ...trackRouteTimingShape, lightOnMap: z.boolean().default(false) })
          .strict()
          .transform(
            ({ lightOnMap: _lightOnMap, ...routeTiming }): TrackRouteTiming =>
              routeTiming,
          ),
      )
      .optional(),
  })
  .strict();

/**
 * The route timing a legacy entry gives the track, or null when, without its light
 * coloring, the entry only restates the track's defaults.
 */
function legacyRouteTiming(
  summary: LocalTrackSummary,
  timelines: Readonly<Record<string, TrackRouteTiming>>,
): TrackRouteTiming | null {
  if (!Object.hasOwn(timelines, summary.id)) return null;
  const entry = timelines[summary.id];
  return entry === undefined
    ? null
    : adjustedTrackRouteTiming(entry, recordedRouteStart(summary.metrics));
}

const hikingTimePresetsKey = 'tracks.hiking-time-presets';
const hikingTimeParametersSchema: z.ZodType<HikingTimeParameters> = z
  .object({
    movement: z.discriminatedUnion('kind', [
      z
        .object({
          kind: z.literal('din'),
          horizontalKmh: z.number(),
          ascentMetersPerHour: z.number(),
          descentMetersPerHour: z.number(),
        })
        .strict(),
      z
        .object({
          kind: z.literal('grade-curve'),
          knots: z
            .array(
              z.object({ gradePercent: z.number(), speedKmh: z.number() }).strict(),
            )
            .max(MAXIMUM_HIKING_PACE_KNOTS),
        })
        .strict(),
    ]),
    altitudeBands: z
      .array(z.object({ fromMeters: z.number(), speedFactor: z.number() }).strict())
      .max(MAXIMUM_HIKING_ALTITUDE_BANDS),
    breakMinutesPerMovingHour: z.number(),
    lunchMinutes: z.number(),
    lunchMinimumMovingHours: z.number(),
    movingHoursPerDay: z.number(),
  })
  .strict()
  .refine(validHikingTimeParameters, { message: 'Invalid hiking time parameters.' });

// The shape a synchronized document carries: its default may name a preset this
// version does not know yet, and resolution falls back until the merge repairs it.
const hikingTimePresetDocumentSchema = z
  .object({
    defaultPresetId: z.string().min(1).max(200),
    custom: z
      .array(
        z
          .object({
            id: z.string().min(1).max(200),
            name: z.string().trim().min(1).max(MAXIMUM_HIKING_TIME_PRESET_NAME_LENGTH),
            parameters: hikingTimeParametersSchema,
          })
          .strict(),
      )
      .max(MAXIMUM_CUSTOM_HIKING_TIME_PRESETS),
  })
  .strict()
  .refine(
    (settings) => {
      const ids = settings.custom.map((preset) => preset.id);
      return new Set(ids).size === ids.length && !ids.some(isBuiltInHikingTimePreset);
    },
    { message: 'Hiking time presets must have unique custom IDs.' },
  );

const hikingTimePresetSettingsSchema: z.ZodType<HikingTimePresetSettings> =
  hikingTimePresetDocumentSchema.refine(
    (settings) =>
      hikingTimePresets(settings).some(
        (preset) => preset.id === settings.defaultPresetId,
      ),
    { message: 'Hiking time presets must have an existing default.' },
  );

/**
 * Validates a synchronized preset document's settings; its default may be a preset
 * this version does not know.
 */
export function validateHikingTimePresetDocument(
  value: unknown,
): HikingTimePresetSettings {
  return hikingTimePresetDocumentSchema.parse(value);
}

/** Synchronization progress of the hiking time presets, one document per account. */
export interface HikingTimePresetSyncState {
  /** Revision of the account document this browser last merged, or null. */
  readonly remoteRevision: number | null;
  /** Settings of that merge, the common ancestor of the next three-way merge. */
  readonly base: HikingTimePresetSettings | null;
  /** Version of the latest local change not yet synchronized, or null when clean. */
  readonly pendingVersion: number | null;
}

export interface HikingTimePresetSyncSnapshot {
  readonly settings: HikingTimePresetSettings;
  readonly state: HikingTimePresetSyncState;
}

export interface RemoteHikingTimePresetsUpdate {
  readonly settings: HikingTimePresetSettings;
  readonly remoteRevision: number;
  readonly base: HikingTimePresetSettings;
  /** Pending version the run read; a different current version keeps local intent. */
  readonly expectedPendingVersion: number | null;
  readonly expectedUserId: string;
}

const hikingTimePresetSyncKey = 'sync.hiking-time-presets';
const hikingTimePresetSyncStateSchema: z.ZodType<HikingTimePresetSyncState> = z
  .object({
    remoteRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
    base: hikingTimePresetDocumentSchema.nullable(),
    pendingVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  })
  .strict();
const initialHikingTimePresetSyncState: HikingTimePresetSyncState = {
  remoteRevision: null,
  base: null,
  pendingVersion: 1,
};

const mapSharePreferencesKey = 'map.share-preferences';
const mapSharePreferencesSchema: z.ZodType<MapSharePreferences> = z
  .object({
    includeSatelliteLayer: z.boolean(),
    includeSentinelImage: z.boolean(),
    include3dCamera: z.boolean(),
  })
  .strict();

const borderZoneSettingsKey = 'map.border-zones';
const borderZoneSettingsSchema: z.ZodType<BorderZoneSettings> = z
  .object({
    defaultKilometers: z.number().min(0).max(maximumBorderZoneKilometers),
    countryKilometers: z.record(
      z.string().regex(/^[A-Z]{3}$/),
      z.number().min(0).max(maximumBorderZoneKilometers),
    ),
  })
  .strict();

const mapCameraKey = 'map.camera';

interface PersistedMapView {
  readonly schemaVersion: 4;
  readonly terrainMode: MapViewMode;
  /** Bearing and pitch are always zero for a flat view. */
  readonly camera: MapCamera;
}

function readPersistedView(value: unknown): MapViewState | null {
  if (typeof value !== 'object' || value === null) return null;

  const candidate = value as Record<string, unknown>;
  // Versions 1-3 predate durable 3D restoration and always restart flat.
  const terrainMode =
    candidate.schemaVersion === 4
      ? candidate.terrainMode
      : [1, 2, 3].includes(candidate.schemaVersion as number)
        ? 'flat'
        : null;
  if (terrainMode !== 'flat' && terrainMode !== 'terrain') return null;
  if (typeof candidate.camera !== 'object' || candidate.camera === null) return null;

  const storedCamera = candidate.camera as Record<string, unknown>;
  const camera = normalizeMapCamera(
    terrainMode === 'terrain'
      ? storedCamera
      : { ...storedCamera, bearing: 0, pitch: 0 },
  );
  return camera === null ? null : { camera, terrainMode };
}

const maximumCloudCoverPercentSchema = z.number().min(0).max(100);
const comparisonLayoutKey = 'satellite.comparison-layout';
/** Panes of the satellite comparison grid: 2 side by side or 4 in a 2×2 grid. */
const comparisonLayoutSchema = z.union([z.literal(2), z.literal(4)]);
const defaultMaximumCloudCoverPercent = 50;
const mapLayerPreferencesSchema = z
  .object({
    visibility: z
      .object({
        'google-satellite': z.boolean().default(false),
        'bing-satellite': z.boolean().default(false),
        'esri-satellite': z.boolean().default(false),
        'napr-orthophoto': z.boolean().default(false),
        'soviet-topographic': z.boolean().default(false),
        'satellite-imagery': z.boolean(),
        'scene-footprint': z.boolean(),
        'terrain-relief': z.boolean().default(true),
        'elevation-isolines': z.boolean().default(true),
        'natural-features': z.boolean().default(true),
        'natural-feature-patterns': z.boolean().default(true),
        'restricted-areas': z.boolean().default(true),
        'protected-areas': z.boolean().default(true),
        'detail-context': z.boolean().default(true),
        'hiking-paths': z.boolean(),
        roads: z.boolean(),
        'places-and-pois': z.boolean(),
        'imported-tracks': z.boolean().default(true),
        'track-elevation-gradient': z.boolean().default(true),
        'ski-runs': z.boolean().default(false),
      })
      .strict(),
    naturalFeaturePatternsIn3d: z.boolean().default(false),
    trackTimeMarkers: z.boolean().default(true),
    borderZones: z.boolean().default(true),
    alwaysShowBorderZones: z.boolean().default(false),
    openStreetMapOpacity: z.number().min(0).max(1).default(1),
    importedTrackOpacity: z.number().min(0).max(1).default(1),
    weatherMapOpacity: z.number().min(0).max(1).default(defaultWeatherMapOpacity),
    satelliteRenderingMode: z
      .enum(['auto', 'server', 'direct'])
      .default(defaultSatelliteRenderingMode),
    renderingTuning: z
      .object({
        reflectanceMax: z.number().min(2_000).max(15_000),
        gamma: z.number().min(0.3).max(4),
        saturation: z.number().min(0).max(5),
      })
      .default(defaultSatelliteRenderingTuning),
    terrainOverlays: z
      .object({
        contourIntervalMeters: z.union([
          z.literal(20),
          z.literal(25),
          z.literal(40),
          z.literal(50),
          z.literal(100),
        ]),
        // Records saved before the provider switch may still carry the removed DEM
        // repair flag; this non-strict object strips it on load.
        shadeAboveSatellite: z.boolean(),
        // Records saved before this setting load with the default size.
        demTileSize: z
          .union([z.literal(256), z.literal(512)])
          .default(defaultTerrainOverlayPreferences.demTileSize),
      })
      .default(defaultTerrainOverlayPreferences),
    // Only the style persists; the shadow instant is session state that starts at now.
    // Records saved before sun shadows replaced the hillshade load with sun shadows and a
    // pending notice, whatever their removed `sunShadowEnabled` switch said.
    reliefShadingStyle: z.enum(['sun-shadows', 'hillshade']).default('sun-shadows'),
    sunShadowNoticePending: z.boolean().default(true),
    sunShadowStartTime: z
      .object({
        anchor: z.enum(['sunrise', 'sunset']),
        offsetMinutes: z.number().int(),
      })
      .strict()
      .refine(
        ({ anchor, offsetMinutes }) =>
          offsetMinutes >= sunShadowStartOffsetRanges[anchor].min &&
          offsetMinutes <= sunShadowStartOffsetRanges[anchor].max,
        'The sun-shadow start offset is outside its range.',
      )
      .default(defaultSunShadowStartTime),
  })
  .strict();

const legacyMapLayerKeys = ['appliedScene', 'sunShadowEnabled'] as const;

function withoutLegacyMapLayerKeys(value: unknown): unknown {
  if (
    typeof value !== 'object' ||
    value === null ||
    !legacyMapLayerKeys.some((key) => Object.hasOwn(value, key))
  ) {
    return value;
  }
  const sanitized = { ...(value as Record<string, unknown>) };
  delete sanitized.appliedScene;
  delete sanitized.sunShadowEnabled;
  return sanitized;
}

const defaultMapLayerPreferences: PersistedMapLayerPreferences = {
  visibility: {
    'google-satellite': false,
    'bing-satellite': false,
    'esri-satellite': false,
    'napr-orthophoto': false,
    'soviet-topographic': false,
    'satellite-imagery': true,
    'scene-footprint': true,
    'terrain-relief': true,
    'elevation-isolines': true,
    'natural-features': true,
    'natural-feature-patterns': true,
    'restricted-areas': true,
    'protected-areas': true,
    'detail-context': true,
    'hiking-paths': true,
    roads: true,
    'places-and-pois': true,
    'imported-tracks': true,
    'track-elevation-gradient': true,
    'ski-runs': false,
  },
  naturalFeaturePatternsIn3d: false,
  trackTimeMarkers: true,
  borderZones: true,
  alwaysShowBorderZones: false,
  openStreetMapOpacity: 1,
  importedTrackOpacity: 1,
  weatherMapOpacity: defaultWeatherMapOpacity,
  satelliteRenderingMode: defaultSatelliteRenderingMode,
  renderingTuning: defaultSatelliteRenderingTuning,
  terrainOverlays: defaultTerrainOverlayPreferences,
  reliefShadingStyle: 'sun-shadows',
  // A browser without saved layer choices never saw the hillshade being replaced.
  sunShadowNoticePending: false,
  sunShadowStartTime: defaultSunShadowStartTime,
};

// Preferences that travel in a data archive, with the check each archived value must
// pass. `sync.*` keys bind this browser to an account and never leave it.
const archivedSettingValidators = new Map<string, (value: unknown) => boolean>([
  ['ui.preferences', (value) => uiPreferencesSchema.safeParse(value).success],
  [mapCameraKey, (value) => readPersistedView(value) !== null],
  [
    'map.layers',
    (value) =>
      mapLayerPreferencesSchema.safeParse(withoutLegacyMapLayerKeys(value)).success,
  ],
  [
    'satellite.maximum-cloud-cover',
    (value) => maximumCloudCoverPercentSchema.safeParse(value).success,
  ],
  [comparisonLayoutKey, (value) => comparisonLayoutSchema.safeParse(value).success],
  [
    'weather.interval-preferences',
    (value) => markerWeatherPreferencesSchema.safeParse(value).success,
  ],
  [
    trackWeatherPreferencesKey,
    (value) => legacyTrackWeatherPreferencesSchema.safeParse(value).success,
  ],
  [
    'markers.recent-icons',
    (value) => recentMarkerIconKeysSchema.safeParse(value).success,
  ],
  [
    mapSharePreferencesKey,
    (value) => mapSharePreferencesSchema.safeParse(value).success,
  ],
  [
    'local-tracks.latest-opened',
    (value) => typeof value === 'string' && value.length > 0 && value.length <= 200,
  ],
  [
    collapsedTrackFoldersKey,
    (value) => collapsedTrackFolderIdsSchema.safeParse(value).success,
  ],
  [
    hikingTimePresetsKey,
    (value) => hikingTimePresetSettingsSchema.safeParse(value).success,
  ],
  [borderZoneSettingsKey, (value) => borderZoneSettingsSchema.safeParse(value).success],
]);

/** Both records come from the same schema parse, so their key order matches. */
function sameRecord(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function requireUniqueIds(ids: readonly string[]): void {
  if (new Set(ids).size !== ids.length) {
    throw new Error('The data archive contains duplicate record identifiers.');
  }
}

const coordinateSchema = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);

type PoiCandidateBuilder = {
  -readonly [Key in keyof PoiCandidate]: PoiCandidate[Key];
};

const poiCandidateSchema = z
  .object({
    label: z.string().trim().min(1).max(2_000),
    kind: z.string().trim().min(1).max(200),
    matchedCoordinate: coordinateSchema,
    distanceMeters: z.number().nonnegative().optional(),
    lookedUpAt: z.iso.datetime(),
  })
  .strict()
  .transform((value): PoiCandidate => {
    const result: PoiCandidateBuilder = {
      label: value.label,
      kind: value.kind,
      matchedCoordinate: value.matchedCoordinate,
      lookedUpAt: value.lookedUpAt,
    };
    if (value.distanceMeters !== undefined) {
      result.distanceMeters = value.distanceMeters;
    }
    return result;
  });

type PersistedTrackMetricsBuilder = {
  -readonly [Key in keyof TrackMetrics]: TrackMetrics[Key];
};

const trackMetricsSchema = z
  .object({
    distanceMeters: z.number().nonnegative(),
    distanceAlgorithmVersion: z.literal(1),
    startCoordinate: coordinateSchema,
    endCoordinate: coordinateSchema,
    bounds: z
      .object({
        west: z.number().min(-180).max(180),
        south: z.number().min(-90).max(90),
        east: z.number().min(-180).max(180),
        north: z.number().min(-90).max(90),
        crossesAntimeridian: z.boolean(),
      })
      .strict(),
    center: coordinateSchema,
    recordedStartAt: z.iso.datetime().optional(),
    recordedEndAt: z.iso.datetime().optional(),
    elapsedSeconds: z.number().nonnegative().optional(),
    // Summaries saved before estimates followed the track's hiking time preset stored
    // the DIN 33466 estimate; it is dropped on read.
    estimatedSeconds: z.number().nonnegative().optional(),
    ascentMeters: z.number().nonnegative().optional(),
    descentMeters: z.number().nonnegative().optional(),
    minimumElevationMeters: z.number().optional(),
    maximumElevationMeters: z.number().optional(),
    elevationSource: z.enum(['gpx', 'dem-assisted']).optional(),
    elevationAlgorithmVersion: z
      .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)])
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const provenanceIsValid =
      (value.elevationSource === undefined &&
        value.elevationAlgorithmVersion === undefined) ||
      (value.elevationSource === 'gpx' && value.elevationAlgorithmVersion === 1) ||
      (value.elevationSource === 'dem-assisted' &&
        value.elevationAlgorithmVersion === 2) ||
      ((value.elevationSource === 'gpx' || value.elevationSource === 'dem-assisted') &&
        value.elevationAlgorithmVersion === 3) ||
      (value.elevationSource === 'dem-assisted' &&
        (value.elevationAlgorithmVersion === 4 ||
          value.elevationAlgorithmVersion === 5));
    if (!provenanceIsValid) {
      context.addIssue({
        code: 'custom',
        message: 'Elevation source and algorithm version do not match.',
      });
    }
  })
  .transform((value): TrackMetrics => {
    const result: PersistedTrackMetricsBuilder = {
      distanceMeters: value.distanceMeters,
      distanceAlgorithmVersion: value.distanceAlgorithmVersion,
      startCoordinate: value.startCoordinate,
      endCoordinate: value.endCoordinate,
      bounds: value.bounds,
      center: value.center,
    };
    if (value.recordedStartAt !== undefined) {
      result.recordedStartAt = value.recordedStartAt;
    }
    if (value.recordedEndAt !== undefined) result.recordedEndAt = value.recordedEndAt;
    if (value.elapsedSeconds !== undefined)
      result.elapsedSeconds = value.elapsedSeconds;
    if (value.ascentMeters !== undefined) result.ascentMeters = value.ascentMeters;
    if (value.descentMeters !== undefined) result.descentMeters = value.descentMeters;
    if (value.minimumElevationMeters !== undefined) {
      result.minimumElevationMeters = value.minimumElevationMeters;
    }
    if (value.maximumElevationMeters !== undefined) {
      result.maximumElevationMeters = value.maximumElevationMeters;
    }
    if (value.elevationSource !== undefined) {
      result.elevationSource = value.elevationSource;
    }
    if (value.elevationAlgorithmVersion !== undefined) {
      result.elevationAlgorithmVersion = value.elevationAlgorithmVersion;
    }
    return result;
  });

const calculatedTrackMetricsSchema = trackMetricsSchema.refine(
  (value) =>
    value.elevationSource === 'dem-assisted' &&
    (value.elevationAlgorithmVersion === 4 || value.elevationAlgorithmVersion === 5),
  { message: 'Calculated elevation metrics require algorithm version 4 or 5.' },
);

type GpxWarningBuilder = {
  -readonly [Key in keyof GpxValidationWarning]: GpxValidationWarning[Key];
};

const warningSchema = z
  .object({
    code: z.enum([
      'invalid-point',
      'invalid-waypoint',
      'short-segment',
      'track-preferred-over-route',
      'invalid-time',
      'waypoint-limit-reached',
      'warning-limit-reached',
    ]),
    message: z.string().min(1).max(500),
    segmentIndex: z.number().int().nonnegative().optional(),
    pointIndex: z.number().int().nonnegative().optional(),
  })
  .strict()
  .transform((value): GpxValidationWarning => {
    const result: GpxWarningBuilder = {
      code: value.code,
      message: value.message,
    };
    if (value.segmentIndex !== undefined) result.segmentIndex = value.segmentIndex;
    if (value.pointIndex !== undefined) result.pointIndex = value.pointIndex;
    return result;
  });

const linkSchema = z
  .object({ href: z.url(), text: z.string().max(2_000).optional() })
  .strict()
  .transform((value): GpxLink => {
    const result: { href: string; text?: string } = { href: value.href };
    if (value.text !== undefined) result.text = value.text;
    return result;
  });

type GpxMetadataRecordBuilder = {
  -readonly [Key in keyof GpxMetadataProjection]: GpxMetadataProjection[Key];
};

const metadataSchema = z
  .object({
    version: z.enum(['1.0', '1.1']),
    creator: z.string().max(2_000).optional(),
    name: z.string().max(2_000).optional(),
    description: z.string().max(2_000).optional(),
    time: z.iso.datetime().optional(),
    keywords: z.string().max(2_000).optional(),
    authorName: z.string().max(2_000).optional(),
    copyrightLabel: z.string().max(2_000).optional(),
    copyrightYear: z.number().int().optional(),
    links: z.array(linkSchema).max(10),
    selectedName: z.string().max(2_000).optional(),
    selectedDescription: z.string().max(2_000).optional(),
    selectedComment: z.string().max(2_000).optional(),
    selectedSource: z.string().max(2_000).optional(),
    selectedType: z.string().max(2_000).optional(),
    selectedNumber: z.number().optional(),
  })
  .strict()
  .transform((value): GpxMetadataProjection => {
    const result: GpxMetadataRecordBuilder = {
      version: value.version,
      links: value.links,
    };
    if (value.creator !== undefined) result.creator = value.creator;
    if (value.name !== undefined) result.name = value.name;
    if (value.description !== undefined) result.description = value.description;
    if (value.time !== undefined) result.time = value.time;
    if (value.keywords !== undefined) result.keywords = value.keywords;
    if (value.authorName !== undefined) result.authorName = value.authorName;
    if (value.copyrightLabel !== undefined) {
      result.copyrightLabel = value.copyrightLabel;
    }
    if (value.copyrightYear !== undefined) result.copyrightYear = value.copyrightYear;
    if (value.selectedName !== undefined) result.selectedName = value.selectedName;
    if (value.selectedDescription !== undefined) {
      result.selectedDescription = value.selectedDescription;
    }
    if (value.selectedComment !== undefined) {
      result.selectedComment = value.selectedComment;
    }
    if (value.selectedSource !== undefined)
      result.selectedSource = value.selectedSource;
    if (value.selectedType !== undefined) result.selectedType = value.selectedType;
    if (value.selectedNumber !== undefined)
      result.selectedNumber = value.selectedNumber;
    return result;
  });

type LocalTrackSummaryBuilder = {
  -readonly [Key in keyof LocalTrackSummary]: LocalTrackSummary[Key];
};
type LocalTrackContentBuilder = {
  -readonly [Key in keyof LocalTrackContent]: LocalTrackContent[Key];
};

function isLegacyLocalTrackRecord(value: unknown): value is Record<string, unknown> & {
  readonly schemaVersion: 1 | 2 | 3 | 4 | 5;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'schemaVersion' in value &&
    typeof value.schemaVersion === 'number' &&
    Number.isInteger(value.schemaVersion) &&
    value.schemaVersion >= 1 &&
    value.schemaVersion <= 5
  );
}

function isPreFolderLocalTrackSummaryRecord(value: unknown): value is Record<
  string,
  unknown
> & {
  readonly schemaVersion: typeof LOCAL_TRACK_SCHEMA_VERSION;
  readonly geometryKind: 'track' | 'route';
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'schemaVersion' in value &&
    value.schemaVersion === LOCAL_TRACK_SCHEMA_VERSION &&
    'geometryKind' in value &&
    (value.geometryKind === 'track' || value.geometryKind === 'route') &&
    !('folderId' in value)
  );
}

function withCurrentLocalTrackSchemaVersion(value: unknown): unknown {
  if (isPreFolderLocalTrackSummaryRecord(value)) {
    return {
      ...value,
      folderId: value.geometryKind === 'track' ? IMPORTS_FOLDER_ID : null,
    };
  }
  if (!isLegacyLocalTrackRecord(value)) return value;
  const migrated = {
    ...value,
    schemaVersion: LOCAL_TRACK_SCHEMA_VERSION,
    folderId: value.geometryKind === 'track' ? IMPORTS_FOLDER_ID : null,
  };
  if ('savedAt' in migrated && !('updatedAt' in migrated)) {
    return { ...migrated, updatedAt: migrated.savedAt };
  }
  return migrated;
}

function withCurrentLocalTrackContentSchemaVersion(value: unknown): unknown {
  if (!isLegacyLocalTrackRecord(value)) return value;
  return {
    ...value,
    schemaVersion: LOCAL_TRACK_SCHEMA_VERSION,
    markers: [],
  };
}
function withoutCalculatedElevation(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const sourceRecord: Record<string, unknown> = { ...value };
  delete sourceRecord.calculatedMetrics;
  delete sourceRecord.calculatedTrackPoints;
  return sourceRecord;
}

const currentLocalTrackSummarySchema = z
  .object({
    schemaVersion: z.literal(LOCAL_TRACK_SCHEMA_VERSION),
    id: z.string().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    normalizedName: z.string().min(1).max(200),
    savedAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    contentHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    sourceFilename: z.string().min(1).max(500),
    sourceFormat: z.enum(['gpx', 'fit', 'kml']).default('gpx'),
    favorite: z.boolean().default(false),
    geometryKind: z.enum(['track', 'route']),
    folderId: trackFolderIdSchema.nullable(),
    pointCount: z.number().int().min(2).max(100_000),
    segmentCount: z.number().int().min(1).max(512),
    metrics: trackMetricsSchema,
    calculatedMetrics: calculatedTrackMetricsSchema.optional(),
    metadata: metadataSchema,
    warnings: z.array(warningSchema).max(50),
    generatedName: z.string().trim().min(1).max(200).optional(),
    // `distance-midpoint` and `fallbackPoi` came from the retired naming algorithm;
    // saved or synced summaries still carry them, so they are accepted and dropped.
    middleAnchorKind: z
      .enum(['distance-midpoint', 'dominant-summit', 'farthest-point'])
      .optional(),
    startPoi: poiCandidateSchema.optional(),
    middlePoi: poiCandidateSchema.optional(),
    endPoi: poiCandidateSchema.optional(),
    fallbackPoi: poiCandidateSchema.optional(),
    routeTiming: trackRouteTimingSchema.optional(),
  })
  .strict()
  .transform((value): LocalTrackSummary => {
    const result: LocalTrackSummaryBuilder = {
      schemaVersion: value.schemaVersion,
      id: value.id,
      name: value.name,
      normalizedName: value.normalizedName,
      savedAt: value.savedAt,
      updatedAt: value.updatedAt,
      sourceFilename: value.sourceFilename,
      sourceFormat: value.sourceFormat,
      favorite: value.favorite,
      geometryKind: value.geometryKind,
      folderId: value.folderId,
      pointCount: value.pointCount,
      segmentCount: value.segmentCount,
      metrics: value.metrics,
      metadata: value.metadata,
      warnings: value.warnings,
    };
    if (value.calculatedMetrics !== undefined) {
      result.calculatedMetrics = value.calculatedMetrics;
    }
    if (value.generatedName !== undefined) result.generatedName = value.generatedName;
    if (
      value.middleAnchorKind !== undefined &&
      value.middleAnchorKind !== 'distance-midpoint'
    ) {
      result.middleAnchorKind = value.middleAnchorKind;
    }
    if (value.startPoi !== undefined) result.startPoi = value.startPoi;
    if (value.middlePoi !== undefined) result.middlePoi = value.middlePoi;
    if (value.endPoi !== undefined) result.endPoi = value.endPoi;
    if (value.routeTiming !== undefined) result.routeTiming = value.routeTiming;
    if (value.contentHash !== undefined) result.contentHash = value.contentHash;
    return result;
  });

const localTrackSummarySchema = z.preprocess(
  withCurrentLocalTrackSchemaVersion,
  currentLocalTrackSummarySchema,
);

const storedTrackPointSchema: z.ZodType<TrackPoint> = z
  .object({
    coordinate: coordinateSchema,
    elevationMeters: z.number().optional(),
    recordedAt: z.iso.datetime().optional(),
  })
  .strict()
  .transform((value): TrackPoint => {
    const point: {
      coordinate: TrackPoint['coordinate'];
      elevationMeters?: number;
      recordedAt?: string;
    } = { coordinate: value.coordinate };
    if (value.elevationMeters !== undefined) {
      point.elevationMeters = value.elevationMeters;
    }
    if (value.recordedAt !== undefined) point.recordedAt = value.recordedAt;
    return point;
  });

const storedTrackSegmentsSchema = z
  .array(z.array(storedTrackPointSchema).min(2))
  .min(1)
  .max(512);

const storedCalculatedTrackSegmentsSchema = storedTrackSegmentsSchema.optional();

const markerNameSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => {
    try {
      return normalizeMarkerName(value).name === value;
    } catch {
      return false;
    }
  }, 'Marker names must be normalized and exportable.');

const trackMarkerSchema: z.ZodType<TrackMarker> = z
  .object({
    id: z.uuid(),
    name: markerNameSchema,
    coordinate: coordinateSchema,
  })
  .strict();

const trackMarkersSchema = z
  .array(trackMarkerSchema)
  .max(MAXIMUM_TRACK_MARKERS)
  .superRefine((markers, context) => {
    const markerIds = new Set<string>();
    for (const [index, marker] of markers.entries()) {
      if (markerIds.has(marker.id)) {
        context.addIssue({
          code: 'custom',
          message: 'Track marker identifiers must be unique.',
          path: [index, 'id'],
        });
      }
      markerIds.add(marker.id);
    }
  });

const currentLocalTrackContentSchema = z
  .object({
    schemaVersion: z.literal(LOCAL_TRACK_SCHEMA_VERSION),
    trackId: z.string().min(1).max(200),
    trackPoints: storedTrackSegmentsSchema,
    calculatedTrackPoints: storedCalculatedTrackSegmentsSchema,
    markers: trackMarkersSchema,
  })
  .strict()
  .transform((value): LocalTrackContent => {
    const content: LocalTrackContentBuilder = {
      schemaVersion: value.schemaVersion,
      trackId: value.trackId,
      trackPoints: value.trackPoints,
      markers: value.markers,
    };
    if (value.calculatedTrackPoints !== undefined) {
      content.calculatedTrackPoints = value.calculatedTrackPoints;
    }
    return content;
  });

const legacyLocalTrackContentSchema: z.ZodType<LocalTrackContent> = z
  .object({
    schemaVersion: z.literal(LOCAL_TRACK_SCHEMA_VERSION),
    trackId: z.string().min(1).max(200),
    segments: z.array(z.array(coordinateSchema).min(2)).min(1).max(512),
    trackPoints: storedTrackSegmentsSchema.optional(),
  })
  .loose()
  .transform((value): LocalTrackContent => ({
    schemaVersion: LOCAL_TRACK_SCHEMA_VERSION,
    trackId: value.trackId,
    trackPoints:
      value.trackPoints ??
      value.segments.map((segment) => segment.map((coordinate) => ({ coordinate }))),
    markers: [],
  }));

const localTrackContentSchema: z.ZodType<LocalTrackContent> = z.preprocess(
  withCurrentLocalTrackContentSchemaVersion,
  z.union([currentLocalTrackContentSchema, legacyLocalTrackContentSchema]),
);

const trackThumbnailSchema: z.ZodType<TrackThumbnail> = z.object({
  trackId: z.string().min(1).max(200),
  contentHash: z.string().nullable(),
  algorithmVersion: z.literal(TRACK_THUMBNAIL_ALGORITHM_VERSION),
  loop: z.boolean(),
  // Longitudes are unwrapped across the antimeridian, so only latitude is bounded.
  segments: z.array(z.array(z.tuple([z.number(), z.number().min(-90).max(90)]))),
});

const trackLightingRecordSchema: z.ZodType<TrackLightingRecord> = z
  .object({
    trackId: z.string().min(1).max(200),
    contentHash: z.string().nullable(),
    algorithmVersion: z.literal(TRACK_LIGHTING_ALGORITHM_VERSION),
    startMs: z.number().int(),
    samples: z
      .array(
        z
          .object({
            distanceMeters: z.number().nonnegative(),
            elapsedSeconds: z.number().nonnegative(),
            sunlitFraction: z.number().min(0).max(1),
            sunElevationDegrees: z.number().min(-90).max(90),
            skyView: z.number().min(0).max(1),
            groundElevationMeters: z.number().min(-12_000).max(9_000),
          })
          .strict(),
      )
      .max(1_000),
  })
  .strict();

function parseLocalTrackSummary(value: unknown): LocalTrackSummary | null {
  const result = localTrackSummarySchema.safeParse(value);
  return result.success ? result.data : null;
}

function parseLocalTrackContent(value: unknown): LocalTrackContent | null {
  const result = localTrackContentSchema.safeParse(value);
  return result.success ? result.data : null;
}

const trackSyncStateSchema: z.ZodType<TrackSyncState> = z
  .object({
    trackId: z.string().min(1).max(200),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    lineageHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    geometryVersion: z.union([z.literal(1), z.literal(2)]).optional(),
    remoteRevision: z.number().int().positive().nullable(),
    pendingKind: z.enum(['upsert', 'metadata', 'delete']).nullable(),
    replacesContentHashes: z
      .array(z.string().regex(/^[0-9a-f]{64}$/))
      .max(MAXIMUM_REPLACED_CONTENT_HASHES)
      .optional(),
    unconfirmedContentHashes: z
      .array(z.string().regex(/^[0-9a-f]{64}$/))
      .max(MAXIMUM_REPLACED_CONTENT_HASHES)
      .optional(),
  })
  .strict()
  .transform(
    ({ replacesContentHashes, unconfirmedContentHashes, ...value }): TrackSyncState =>
      withReplacedContentHashes(
        {
          ...value,
          lineageHash: value.lineageHash ?? value.contentHash,
          geometryVersion: value.geometryVersion ?? 1,
        },
        replacesContentHashes ?? [],
        unconfirmedContentHashes ?? [],
      ),
  );

function pendingKindWithHighestPrecedence(
  states: readonly TrackSyncState[],
): TrackSyncState['pendingKind'] {
  if (states.some((state) => state.pendingKind === 'upsert')) return 'upsert';
  if (states.some((state) => state.pendingKind === 'metadata')) return 'metadata';
  return null;
}

function parseTrackSyncState(value: unknown): TrackSyncState | null {
  const result = trackSyncStateSchema.safeParse(value);
  return result.success ? result.data : null;
}

const savedMarkerBaseSchema = z.object({
  id: z.string().min(1).max(200),
  name: markerNameSchema,
  normalizedName: z.string().min(1),
  coordinate: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
  iconKey: z.enum(markerIconKeys),
  colorKey: z.enum(markerColorKeys),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

const savedMarkerSchema: z.ZodType<SavedMarker> = z
  .union([
    savedMarkerBaseSchema
      .extend({ schemaVersion: z.literal(1) })
      .strict()
      .transform((value): SavedMarker => ({
        ...value,
        schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
        elevationMeters: null,
      })),
    savedMarkerBaseSchema
      .extend({
        schemaVersion: z.literal(SAVED_MARKER_SCHEMA_VERSION),
        elevationMeters: z.number().min(-12_000).max(12_000).nullable(),
      })
      .strict(),
  ])
  .superRefine((value, context) => {
    const normalized = normalizeMarkerName(value.name);
    if (value.normalizedName !== normalized.normalizedName) {
      context.addIssue({
        code: 'custom',
        message: 'Marker normalized name does not match its name.',
        path: ['normalizedName'],
      });
    }
  });

const savedMarkerUpdateSchema = z
  .object({
    name: markerNameSchema,
    normalizedName: z.string().min(1),
    iconKey: z.enum(markerIconKeys),
    colorKey: z.enum(markerColorKeys),
    updatedAt: z.iso.datetime(),
  })
  .strict()
  .superRefine((value, context) => {
    const normalized = normalizeMarkerName(value.name);
    if (value.normalizedName !== normalized.normalizedName) {
      context.addIssue({
        code: 'custom',
        message: 'Marker normalized name does not match its name.',
        path: ['normalizedName'],
      });
    }
  });

const savedMarkerIdSchema = z.string().min(1).max(200);
const savedMarkerElevationSchema = z.number().min(-12_000).max(12_000);

function parseSavedMarker(value: unknown): SavedMarker | null {
  const result = savedMarkerSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function validateSavedMarkerRecord(value: unknown): SavedMarker {
  const result = savedMarkerSchema.safeParse(value);
  if (!result.success) {
    throw new SavedMarkerStorageError(
      'record-invalid',
      'The saved marker record is invalid.',
    );
  }
  return result.data;
}

function parseSavedMarkerUpdate(
  value: unknown,
): Readonly<
  Pick<SavedMarker, 'name' | 'normalizedName' | 'iconKey' | 'colorKey' | 'updatedAt'>
> | null {
  const result = savedMarkerUpdateSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function validateLocalTrackSyncPair(value: unknown): LocalTrackSyncPair {
  if (typeof value !== 'object' || value === null) {
    throw new LocalTrackStorageError(
      'record-invalid',
      'The local track record is invalid.',
    );
  }
  const candidate = value as Record<string, unknown>;
  const summary = parseLocalTrackSummary(candidate.summary);
  const content = parseLocalTrackContent(candidate.content);
  if (summary?.contentHash === undefined || content?.trackId !== summary.id) {
    throw new LocalTrackStorageError(
      'record-invalid',
      'The local track record is invalid.',
    );
  }
  return { summary, content };
}

/** Owns the versioned IndexedDB schema and validates values crossing storage boundaries. */
export class AppDatabase
  extends Dexie
  implements
    MapLayerPreferencesRepository,
    MapCameraRepository,
    LocalTrackRepository,
    SavedMarkerRepository,
    TrackFolderRepository
{
  public readonly settings!: EntityTable<SettingRecord, 'key'>;
  public readonly diagnostics!: EntityTable<PersistedDiagnosticRecord, 'id'>;
  public readonly localTracks!: EntityTable<LocalTrackSummary, 'id'>;
  public readonly localTrackContents!: EntityTable<LocalTrackContent, 'trackId'>;
  public readonly trackSyncStates!: EntityTable<TrackSyncState, 'trackId'>;
  public readonly savedMarkers!: EntityTable<SavedMarker, 'id'>;
  public readonly markerSyncStates!: EntityTable<MarkerSyncState, 'markerId'>;
  public readonly trackFolders!: EntityTable<TrackFolder, 'id'>;
  public readonly folderSyncStates!: EntityTable<FolderSyncState, 'folderId'>;
  public readonly localTrackThumbnails!: EntityTable<TrackThumbnail, 'trackId'>;
  public readonly localTrackLighting!: EntityTable<TrackLightingRecord, 'trackId'>;
  public constructor(private readonly logger: DiagnosticLogger) {
    super('GeorgiaRoutingPlanner');
    this.version(1).stores({
      settings: 'key,updatedAt',
      diagnostics: '++id,timestamp,name,level',
    });
    this.version(2).stores({
      settings: 'key,updatedAt',
      diagnostics: '++id,timestamp,name,level',
      localTracks: 'id,normalizedName,savedAt',
      localTrackContents: 'trackId',
    });
    this.version(3).stores({
      settings: 'key,updatedAt',
      diagnostics: '++id,timestamp,name,level',
      localTracks: 'id,normalizedName,savedAt',
      localTrackContents: 'trackId',
    });
    this.version(4)
      .stores({
        settings: 'key,updatedAt',
        diagnostics: '++id,timestamp,name,level',
        localTracks: 'id,normalizedName,savedAt',
        localTrackContents: 'trackId',
      })
      .upgrade(async (transaction) => {
        const summaryTable = transaction.table('localTracks');
        const summaries: unknown[] = await summaryTable.toArray();
        for (const summary of summaries) {
          const parsed = parseLocalTrackSummary(summary);
          if (parsed !== null) await summaryTable.put(parsed);
        }
        const contentTable = transaction.table('localTrackContents');
        const contents: unknown[] = await contentTable.toArray();
        for (const content of contents) {
          const parsed = parseLocalTrackContent(content);
          if (parsed !== null) await contentTable.put(parsed);
        }
      });
    this.version(5)
      .stores({
        settings: 'key,updatedAt',
        diagnostics: '++id,timestamp,name,level',
        localTracks: 'id,normalizedName,savedAt',
        localTrackContents: 'trackId',
        trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
      })
      .upgrade(async (transaction) => {
        const summaryTable = transaction.table('localTracks');
        const summaries: unknown[] = await summaryTable.toArray();
        for (const summary of summaries) {
          const parsed = parseLocalTrackSummary(summary);
          if (parsed !== null) await summaryTable.put(parsed);
        }
        const contentTable = transaction.table('localTrackContents');
        const contents: unknown[] = await contentTable.toArray();
        for (const content of contents) {
          const parsed = parseLocalTrackContent(content);
          if (parsed !== null) await contentTable.put(parsed);
        }
      });
    this.version(6)
      .stores({
        settings: 'key,updatedAt',
        diagnostics: '++id,timestamp,name,level',
        localTracks: 'id,normalizedName,savedAt',
        localTrackContents: 'trackId',
        trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
        savedMarkers: 'id,normalizedName,colorKey,createdAt',
      })
      .upgrade(async (transaction) => {
        const summaryTable = transaction.table('localTracks');
        const summaries: unknown[] = await summaryTable.toArray();
        for (const summary of summaries) {
          const parsed = parseLocalTrackSummary(withoutCalculatedElevation(summary));
          if (parsed !== null) await summaryTable.put(parsed);
        }
        const contentTable = transaction.table('localTrackContents');
        const contents: unknown[] = await contentTable.toArray();
        for (const content of contents) {
          const parsed = parseLocalTrackContent(withoutCalculatedElevation(content));
          if (parsed !== null) await contentTable.put(parsed);
        }
      });
    this.version(7)
      .stores({
        settings: 'key,updatedAt',
        diagnostics: '++id,timestamp,name,level',
        localTracks: 'id,normalizedName,savedAt',
        localTrackContents: 'trackId',
        trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
        savedMarkers: 'id,normalizedName,colorKey,createdAt',
        markerSyncStates: 'markerId,remoteRevision,pendingKind',
      })
      .upgrade(async (transaction) => {
        const markerTable = transaction.table('savedMarkers');
        const stateTable = transaction.table('markerSyncStates');
        const markers: unknown[] = await markerTable.toArray();
        for (const value of markers) {
          const marker = parseSavedMarker(value);
          if (marker === null) continue;
          await stateTable.put({
            markerId: marker.id,
            remoteRevision: null,
            pendingKind: 'upsert',
            localVersion: 1,
          });
        }
      });
    this.version(8)
      .stores({
        settings: 'key,updatedAt',
        diagnostics: '++id,timestamp,name,level',
        localTracks: 'id,normalizedName,savedAt',
        localTrackContents: 'trackId',
        trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
        savedMarkers: 'id,normalizedName,colorKey,createdAt',
        markerSyncStates: 'markerId,remoteRevision,pendingKind',
      })
      .upgrade(async (transaction) => {
        const markerTable = transaction.table('savedMarkers');
        const markers: unknown[] = await markerTable.toArray();
        for (const value of markers) {
          const marker = parseSavedMarker(value);
          if (marker !== null) await markerTable.put(marker);
        }
      });
    this.version(9)
      .stores({
        settings: 'key,updatedAt',
        diagnostics: '++id,timestamp,name,level',
        localTracks: 'id,normalizedName,savedAt',
        localTrackContents: 'trackId',
        trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
        savedMarkers: 'id,normalizedName,colorKey,createdAt',
        markerSyncStates: 'markerId,remoteRevision,pendingKind',
        trackFolders: 'id,normalizedName,position',
        folderSyncStates: 'folderId,remoteRevision,pendingKind',
      })
      // Placement is derived from geometry kind. Synchronized tracks stay clean:
      // remote metadata without `folderId` resolves to the same placement on
      // download, so re-uploading every track would only risk stale overwrites.
      .upgrade(async (transaction) => {
        const timestamp = new Date().toISOString();
        const summaryTable = transaction.table('localTracks');
        const summaries: unknown[] = await summaryTable.toArray();
        for (const value of summaries) {
          const summary = parseLocalTrackSummary(value);
          if (summary !== null) await summaryTable.put(summary);
        }
        const folder = createDefaultImportsFolder(timestamp);
        await transaction.table('trackFolders').put(folder);
        await transaction.table('folderSyncStates').put({
          folderId: folder.id,
          remoteRevision: null,
          pendingKind: 'upsert',
          localVersion: 1,
        } satisfies FolderSyncState);
      });
    this.version(10).stores({
      settings: 'key,updatedAt',
      diagnostics: '++id,timestamp,name,level',
      localTracks: 'id,normalizedName,savedAt',
      localTrackContents: 'trackId',
      trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
      savedMarkers: 'id,normalizedName,colorKey,createdAt',
      markerSyncStates: 'markerId,remoteRevision,pendingKind',
      trackFolders: 'id,normalizedName,position',
      folderSyncStates: 'folderId,remoteRevision,pendingKind',
      localTrackThumbnails: 'trackId',
    });
    this.version(11).stores({
      settings: 'key,updatedAt',
      diagnostics: '++id,timestamp,name,level',
      localTracks: 'id,normalizedName,savedAt',
      localTrackContents: 'trackId',
      trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
      savedMarkers: 'id,normalizedName,colorKey,createdAt',
      markerSyncStates: 'markerId,remoteRevision,pendingKind',
      trackFolders: 'id,normalizedName,position',
      folderSyncStates: 'folderId,remoteRevision,pendingKind',
      localTrackThumbnails: 'trackId',
    });
    this.version(12).stores({
      settings: 'key,updatedAt',
      diagnostics: '++id,timestamp,name,level',
      localTracks: 'id,normalizedName,savedAt',
      localTrackContents: 'trackId',
      trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
      savedMarkers: 'id,normalizedName,colorKey,createdAt',
      markerSyncStates: 'markerId,remoteRevision,pendingKind',
      trackFolders: 'id,normalizedName,position',
      folderSyncStates: 'folderId,remoteRevision,pendingKind',
      localTrackThumbnails: 'trackId',
      localTrackLighting: 'trackId',
    });
    this.version(13)
      .stores({
        settings: 'key,updatedAt',
        diagnostics: '++id,timestamp,name,level',
        localTracks: 'id,normalizedName,savedAt',
        localTrackContents: 'trackId',
        trackSyncStates: 'trackId,contentHash,remoteRevision,pendingKind',
        savedMarkers: 'id,normalizedName,colorKey,createdAt',
        markerSyncStates: 'markerId,remoteRevision,pendingKind',
        trackFolders: 'id,normalizedName,position',
        folderSyncStates: 'folderId,remoteRevision,pendingKind',
        localTrackThumbnails: 'trackId',
        localTrackLighting: 'trackId',
      })
      // Route timing moves from the browser-local preference into each track summary,
      // and synchronized tracks queue a metadata write so other devices receive it.
      .upgrade(async (transaction) => {
        const settingsTable = transaction.table<SettingRecord, string>('settings');
        const record = await settingsTable.get(trackWeatherPreferencesKey);
        const parsed = legacyTrackWeatherPreferencesSchema.safeParse(record?.value);
        if (record === undefined || !parsed.success) return;
        const { timelines = {}, ...preferences } = parsed.data;
        await settingsTable.put({ ...record, value: preferences });
        const summaryTable = transaction.table('localTracks');
        const stateTable = transaction.table('trackSyncStates');
        for (const trackId of Object.keys(timelines)) {
          const summary = parseLocalTrackSummary(await summaryTable.get(trackId));
          if (summary === null) continue;
          const routeTiming = legacyRouteTiming(summary, timelines);
          if (routeTiming === null) continue;
          await summaryTable.put({ ...summary, routeTiming });
          const state = parseTrackSyncState(await stateTable.get(trackId));
          if (state !== null) {
            await stateTable.put({
              ...state,
              pendingKind: state.pendingKind === 'upsert' ? 'upsert' : 'metadata',
            });
          }
        }
      });
    this.on('populate', async (transaction) => {
      const folder = createDefaultImportsFolder(new Date().toISOString());
      await transaction.table('trackFolders').put(folder);
      await transaction.table('folderSyncStates').put({
        folderId: folder.id,
        remoteRevision: null,
        pendingKind: 'upsert',
        localVersion: 1,
      } satisfies FolderSyncState);
    });
  }

  public async saveLocalTrack(
    summary: LocalTrackSummary,
    content: LocalTrackContent,
  ): Promise<void> {
    const validSummary = parseLocalTrackSummary(summary);
    const validContent = parseLocalTrackContent(content);
    const idsMatch = validSummary?.id === validContent?.trackId;
    if (validSummary?.contentHash === undefined || validContent === null || !idsMatch) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The local track record is invalid.',
      );
    }
    const state: TrackSyncState = {
      trackId: validSummary.id,
      contentHash: validSummary.contentHash,
      lineageHash: validSummary.contentHash,
      geometryVersion: 2,
      remoteRevision: null,
      pendingKind: 'upsert',
    };
    await this.transaction(
      'rw',
      this.localTracks,
      this.localTrackContents,
      this.trackSyncStates,
      async () => {
        await this.localTracks.put(validSummary);
        await this.localTrackContents.put(validContent);
        await this.trackSyncStates.put(state);
      },
    );
  }

  public async replaceLocalTrackGeometry(
    summary: LocalTrackSummary,
    content: LocalTrackContent,
  ): Promise<void> {
    const validSummary = parseLocalTrackSummary(summary);
    const validContent = parseLocalTrackContent(content);
    const idsMatch = validSummary?.id === validContent?.trackId;
    if (validSummary?.contentHash === undefined || validContent === null || !idsMatch) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The local track record is invalid.',
      );
    }
    const trackId = validSummary.id;
    const contentHash = validSummary.contentHash;
    await this.transaction(
      'rw',
      this.localTracks,
      this.localTrackContents,
      this.trackSyncStates,
      async () => {
        if (parseLocalTrackSummary(await this.localTracks.get(trackId)) === null) {
          throw new LocalTrackStorageError(
            'not-found',
            'The saved track was not found.',
          );
        }
        const previous = parseTrackSyncState(await this.trackSyncStates.get(trackId));
        let state: TrackSyncState = {
          trackId,
          contentHash,
          lineageHash: contentHash,
          geometryVersion: 2,
          remoteRevision: null,
          pendingKind: 'upsert',
        };
        if (previous?.contentHash === contentHash) {
          state = {
            ...previous,
            pendingKind: previous.pendingKind === 'upsert' ? 'upsert' : 'metadata',
          };
        } else if (previous !== null) {
          // Every earlier geometry the account may hold becomes a predecessor that the
          // next upload replaces; only acknowledged ones are known to exist remotely.
          const replaces = previous.replacesContentHashes ?? [];
          const unconfirmed = previous.unconfirmedContentHashes ?? [];
          state =
            previous.remoteRevision === null
              ? withReplacedContentHashes(state, replaces, [
                  previous.contentHash,
                  ...unconfirmed,
                ])
              : withReplacedContentHashes(
                  state,
                  [previous.contentHash, ...replaces],
                  unconfirmed,
                );
        }
        await this.localTracks.put(validSummary);
        await this.localTrackContents.put(validContent);
        await this.trackSyncStates.put(state);
      },
    );
  }

  public async replaceCalculatedTrackElevation(
    trackId: string,
    calculatedMetrics: TrackMetrics | null,
    calculatedTrackPoints: LocalTrackContent['calculatedTrackPoints'],
    options: { readonly expectedContentHash?: string } = {},
  ): Promise<LocalTrackSummary> {
    const validCalculatedMetrics =
      calculatedMetrics === null
        ? null
        : calculatedTrackMetricsSchema.safeParse(calculatedMetrics);
    const validCalculatedTrackPoints =
      storedCalculatedTrackSegmentsSchema.safeParse(calculatedTrackPoints);
    if (
      (validCalculatedMetrics !== null && !validCalculatedMetrics.success) ||
      !validCalculatedTrackPoints.success ||
      (calculatedMetrics === null) !== (calculatedTrackPoints === undefined)
    ) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The calculated track elevation is invalid.',
      );
    }
    return this.transaction(
      'rw',
      this.localTracks,
      this.localTrackContents,
      async () => {
        const existingSummary = await this.localTracks.get(trackId);
        const summary = parseLocalTrackSummary(existingSummary);
        if (summary === null) {
          throw new LocalTrackStorageError(
            'not-found',
            'The saved track was not found.',
          );
        }
        const existingContent = await this.localTrackContents.get(trackId);
        const content = parseLocalTrackContent(existingContent);
        if (content === null) {
          throw new LocalTrackStorageError(
            'content-missing',
            'The saved track content is missing.',
          );
        }
        if (
          options.expectedContentHash !== undefined &&
          summary.contentHash !== options.expectedContentHash
        ) {
          return summary;
        }
        const updatedSummary: LocalTrackSummaryBuilder = { ...summary };
        const updatedContent: LocalTrackContentBuilder = { ...content };
        if (validCalculatedTrackPoints.data === undefined) {
          delete updatedContent.calculatedTrackPoints;
        } else {
          updatedContent.calculatedTrackPoints = validCalculatedTrackPoints.data;
        }
        if (validCalculatedMetrics === null) {
          delete updatedSummary.calculatedMetrics;
        } else {
          updatedSummary.calculatedMetrics = validCalculatedMetrics.data;
        }
        const summaryResult = parseLocalTrackSummary(updatedSummary);
        const contentResult = parseLocalTrackContent(updatedContent);
        if (summaryResult === null || contentResult === null) {
          throw new LocalTrackStorageError(
            'record-invalid',
            'The calculated track elevation is invalid.',
          );
        }
        await this.localTracks.put(summaryResult);
        await this.localTrackContents.put(contentResult);
        return summaryResult;
      },
    );
  }

  public async listLocalTracks(): Promise<readonly LocalTrackSummary[]> {
    const records = await this.localTracks.toArray();
    const valid: LocalTrackSummary[] = [];
    let invalidCount = 0;
    for (const record of records) {
      const parsed = parseLocalTrackSummary(record);
      if (parsed === null) {
        invalidCount += 1;
      } else {
        valid.push(parsed);
      }
    }
    if (invalidCount > 0) {
      this.logger.log({
        level: 'warn',
        name: 'storage.local-tracks.invalid-summary',
        data: { invalidCount },
      });
    }
    return valid.sort((left, right) => {
      if (left.favorite !== right.favorite) return left.favorite ? -1 : 1;
      const bySavedAt = right.savedAt.localeCompare(left.savedAt, 'en');
      return bySavedAt === 0 ? left.id.localeCompare(right.id, 'en') : bySavedAt;
    });
  }

  public async listLocalTrackThumbnails(): Promise<readonly TrackThumbnail[]> {
    const thumbnails: TrackThumbnail[] = [];
    for (const record of await this.localTrackThumbnails.toArray()) {
      const parsed = trackThumbnailSchema.safeParse(record);
      if (parsed.success) thumbnails.push(parsed.data);
    }
    return thumbnails;
  }

  public async refreshLocalTrackThumbnail(
    trackId: string,
  ): Promise<TrackThumbnail | null> {
    return this.transaction(
      'rw',
      this.localTracks,
      this.localTrackContents,
      this.localTrackThumbnails,
      async () => {
        const summary = parseLocalTrackSummary(await this.localTracks.get(trackId));
        const content = parseLocalTrackContent(
          await this.localTrackContents.get(trackId),
        );
        if (summary === null || content === null) {
          await this.localTrackThumbnails.delete(trackId);
          return null;
        }
        const thumbnail = createTrackThumbnail(
          summary.id,
          summary.contentHash ?? null,
          localTrackSegments(content),
        );
        await this.localTrackThumbnails.put(thumbnail);
        return thumbnail;
      },
    );
  }

  /** The track's last computed lighting; the caller checks that it still applies. */
  public async loadTrackLighting(trackId: string): Promise<TrackLightingRecord | null> {
    const parsed = trackLightingRecordSchema.safeParse(
      await this.localTrackLighting.get(trackId),
    );
    return parsed.success ? parsed.data : null;
  }

  /**
   * Replaces the track's cached lighting unless the track is gone or its geometry
   * changed while the lighting was computed.
   */
  public async saveTrackLighting(record: TrackLightingRecord): Promise<void> {
    const parsed = trackLightingRecordSchema.safeParse(record);
    if (!parsed.success) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The track lighting is invalid.',
      );
    }
    await this.transaction(
      'rw',
      this.localTracks,
      this.localTrackLighting,
      async () => {
        const summary = parseLocalTrackSummary(
          await this.localTracks.get(record.trackId),
        );
        if (summary === null || (summary.contentHash ?? null) !== record.contentHash)
          return;
        await this.localTrackLighting.put(parsed.data);
      },
    );
  }

  public async listTrackFolders(): Promise<readonly TrackFolder[]> {
    const records = await this.trackFolders.toArray();
    const valid: TrackFolder[] = [];
    let invalidCount = 0;
    for (const record of records) {
      const folder = parseTrackFolder(record);
      if (folder === null) invalidCount += 1;
      else valid.push(folder);
    }
    if (invalidCount > 0) {
      this.logger.log({
        level: 'warn',
        name: 'storage.track-folders.invalid-record',
        data: { invalidCount },
      });
    }
    return valid.sort(
      (left, right) =>
        left.position - right.position || left.id.localeCompare(right.id, 'en'),
    );
  }

  public async ensureImportsFolder(): Promise<TrackFolder> {
    return this.transaction(
      'rw',
      this.trackFolders,
      this.folderSyncStates,
      async () => {
        const existing = parseTrackFolder(
          await this.trackFolders.get(IMPORTS_FOLDER_ID),
        );
        if (existing !== null) return existing;
        const folders = (await this.trackFolders.toArray())
          .map(parseTrackFolder)
          .filter((folder): folder is TrackFolder => folder !== null);
        const position =
          folders.length === 0
            ? 0
            : Math.max(...folders.map((folder) => folder.position)) + 1;
        const folder = createDefaultImportsFolder(new Date().toISOString(), position);
        await this.trackFolders.put(folder);
        const existingState = parseFolderSyncState(
          await this.folderSyncStates.get(folder.id),
        );
        await this.folderSyncStates.put({
          folderId: folder.id,
          remoteRevision: existingState?.remoteRevision ?? null,
          pendingKind: 'upsert',
          localVersion: nextFolderLocalVersion(existingState),
        });
        return folder;
      },
    );
  }

  public async loadCollapsedTrackFolderIds(): Promise<readonly string[]> {
    const record = await this.settings.get(collapsedTrackFoldersKey);
    if (record === undefined) return [];
    const parsed = collapsedTrackFolderIdsSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;
    await this.settings.delete(collapsedTrackFoldersKey);
    return [];
  }

  public async saveCollapsedTrackFolderIds(
    folderIds: readonly string[],
  ): Promise<void> {
    const parsed = collapsedTrackFolderIdsSchema.safeParse(folderIds);
    if (!parsed.success) {
      throw new TrackFolderStorageError(
        'record-invalid',
        'The collapsed track folder list is invalid.',
      );
    }
    await this.settings.put({
      key: collapsedTrackFoldersKey,
      value: parsed.data,
      updatedAt: new Date().toISOString(),
    });
  }

  public async createTrackFolder(folder: NewTrackFolder): Promise<TrackFolder> {
    return this.transaction(
      'rw',
      this.trackFolders,
      this.folderSyncStates,
      async () => {
        if ((await this.trackFolders.get(folder.id)) !== undefined) {
          throw new TrackFolderStorageError(
            'record-invalid',
            'A track folder with this identifier already exists.',
          );
        }
        const folders = (await this.trackFolders.toArray())
          .map(parseTrackFolder)
          .filter((value): value is TrackFolder => value !== null);
        const position =
          folders.length === 0
            ? 0
            : Math.max(...folders.map((value) => value.position)) + 1;
        const created = parseTrackFolder({ ...folder, position });
        if (created === null) {
          throw new TrackFolderStorageError(
            'record-invalid',
            'The track folder record is invalid.',
          );
        }
        await this.trackFolders.add(created);
        await this.folderSyncStates.put({
          folderId: created.id,
          remoteRevision: null,
          pendingKind: 'upsert',
          localVersion: 1,
        });
        return created;
      },
    );
  }

  public async updateTrackFolder(
    folderId: string,
    changes: Readonly<
      Pick<TrackFolder, 'name' | 'normalizedName' | 'iconKey' | 'updatedAt'>
    >,
  ): Promise<TrackFolder> {
    if (!trackFolderIdSchema.safeParse(folderId).success) {
      throw new TrackFolderStorageError(
        'record-invalid',
        'The track folder identifier is invalid.',
      );
    }
    return this.transaction(
      'rw',
      this.trackFolders,
      this.folderSyncStates,
      async () => {
        const existing = parseTrackFolder(await this.trackFolders.get(folderId));
        if (existing === null) {
          throw new TrackFolderStorageError(
            'not-found',
            'The track folder was not found.',
          );
        }
        const updated = parseTrackFolder({
          ...existing,
          ...changes,
          updatedAt: trackFolderUpdatedAt(existing, changes.updatedAt),
        });
        if (updated === null) {
          throw new TrackFolderStorageError(
            'record-invalid',
            'The track folder update is invalid.',
          );
        }
        const state = parseFolderSyncState(await this.folderSyncStates.get(folderId));
        await this.trackFolders.put(updated);
        await this.folderSyncStates.put({
          folderId,
          remoteRevision: state?.remoteRevision ?? null,
          pendingKind: 'upsert',
          localVersion: nextFolderLocalVersion(state),
        });
        return updated;
      },
    );
  }

  public async reorderTrackFolders(
    folderIds: readonly string[],
  ): Promise<readonly TrackFolder[]> {
    if (
      folderIds.some((id) => !trackFolderIdSchema.safeParse(id).success) ||
      new Set(folderIds).size !== folderIds.length
    ) {
      throw new TrackFolderStorageError(
        'record-invalid',
        'The track folder order is invalid.',
      );
    }
    return this.transaction('rw', this.trackFolders, this.settings, async () => {
      const folders = (await this.trackFolders.toArray())
        .map(parseTrackFolder)
        .filter((folder): folder is TrackFolder => folder !== null);
      if (
        folders.length !== folderIds.length ||
        folders.some((folder) => !folderIds.includes(folder.id))
      ) {
        throw new TrackFolderStorageError(
          'record-invalid',
          'The track folder order must contain every folder exactly once.',
        );
      }
      const byId = new Map(folders.map((folder) => [folder.id, folder]));
      const ordered: TrackFolder[] = [];
      for (const [position, folderId] of folderIds.entries()) {
        const folder = byId.get(folderId);
        if (folder === undefined) continue;
        const updated = folder.position === position ? folder : { ...folder, position };
        if (updated !== folder) await this.trackFolders.put(updated);
        ordered.push(updated);
      }
      // Order is synchronized as one list rather than per-folder edits, so the
      // last device to synchronize a reorder wins as a whole.
      const pending = await this.settings.get(folderOrderVersionKey);
      await this.settings.put({
        key: folderOrderVersionKey,
        value: typeof pending?.value === 'number' ? pending.value + 1 : 1,
        updatedAt: new Date().toISOString(),
      });
      return ordered;
    });
  }

  public async moveLocalTrackToFolder(
    trackId: string,
    folderId: string | null,
  ): Promise<LocalTrackSummary> {
    if (
      !trackFolderIdSchema.safeParse(trackId).success ||
      (folderId !== null && !trackFolderIdSchema.safeParse(folderId).success)
    ) {
      throw new TrackFolderStorageError(
        'record-invalid',
        'The track folder placement is invalid.',
      );
    }
    return this.transaction(
      'rw',
      this.localTracks,
      this.trackSyncStates,
      this.trackFolders,
      async () => {
        if (
          folderId !== null &&
          parseTrackFolder(await this.trackFolders.get(folderId)) === null
        ) {
          throw new TrackFolderStorageError(
            'not-found',
            'The destination track folder was not found.',
          );
        }
        const summary = parseLocalTrackSummary(await this.localTracks.get(trackId));
        if (summary === null) {
          throw new LocalTrackStorageError(
            'not-found',
            'The saved track was not found.',
          );
        }
        if (summary.folderId === folderId) return summary;
        const updated: LocalTrackSummary = {
          ...summary,
          folderId,
          updatedAt: new Date().toISOString(),
        };
        await this.localTracks.put(updated);
        const state = parseTrackSyncState(await this.trackSyncStates.get(trackId));
        if (state !== null) {
          await this.trackSyncStates.put({
            ...state,
            pendingKind: state.pendingKind === 'upsert' ? 'upsert' : 'metadata',
          });
        }
        return updated;
      },
    );
  }

  public async deleteTrackFolder(
    folderId: string,
  ): Promise<readonly LocalTrackSummary[]> {
    if (!trackFolderIdSchema.safeParse(folderId).success) {
      throw new TrackFolderStorageError(
        'record-invalid',
        'The track folder identifier is invalid.',
      );
    }
    return this.transaction(
      'rw',
      [
        this.trackFolders,
        this.folderSyncStates,
        this.localTracks,
        this.trackSyncStates,
      ],
      async () => {
        if (folderId === IMPORTS_FOLDER_ID) {
          throw new TrackFolderStorageError(
            'record-invalid',
            'The Imports folder cannot be deleted.',
          );
        }
        const folder = parseTrackFolder(await this.trackFolders.get(folderId));
        if (folder === null) {
          throw new TrackFolderStorageError(
            'not-found',
            'The track folder was not found.',
          );
        }
        const timestamp = new Date().toISOString();
        const affected: LocalTrackSummary[] = [];
        for (const candidate of await this.localTracks.toArray()) {
          const summary = parseLocalTrackSummary(candidate);
          if (summary?.folderId !== folderId) continue;
          const updated = { ...summary, folderId: null, updatedAt: timestamp };
          affected.push(updated);
          await this.localTracks.put(updated);
          const trackState = parseTrackSyncState(
            await this.trackSyncStates.get(summary.id),
          );
          if (trackState !== null) {
            await this.trackSyncStates.put({
              ...trackState,
              pendingKind: trackState.pendingKind === 'upsert' ? 'upsert' : 'metadata',
            });
          }
        }
        await this.trackFolders.delete(folderId);
        const deletedStateRecord = await this.folderSyncStates.get(folderId);
        const deletedState = parseFolderSyncState(deletedStateRecord);
        if (deletedStateRecord === undefined) {
          await this.folderSyncStates.delete(folderId);
        } else {
          await this.folderSyncStates.put({
            folderId,
            remoteRevision: deletedState?.remoteRevision ?? null,
            pendingKind: 'delete',
            localVersion: nextFolderLocalVersion(deletedState),
          });
        }
        return affected;
      },
    );
  }

  public async readPendingFolderOrder(): Promise<PendingFolderOrder | null> {
    return this.transaction('r', this.settings, this.trackFolders, async () => {
      const pending = await this.settings.get(folderOrderVersionKey);
      if (typeof pending?.value !== 'number') return null;
      const folders = (await this.trackFolders.toArray())
        .map(parseTrackFolder)
        .filter((folder): folder is TrackFolder => folder !== null)
        .sort(
          (left, right) =>
            left.position - right.position || left.id.localeCompare(right.id, 'en'),
        );
      return { version: pending.value, folderIds: folders.map((folder) => folder.id) };
    });
  }

  public async readFolderSyncSnapshot(): Promise<readonly FolderSyncEntry[]> {
    return this.transaction('r', this.trackFolders, this.folderSyncStates, async () => {
      const snapshot: FolderSyncEntry[] = [];
      for (const candidate of await this.folderSyncStates
        .orderBy('folderId')
        .toArray()) {
        const state = parseFolderSyncState(candidate);
        if (state === null) continue;
        const folder = parseTrackFolder(await this.trackFolders.get(state.folderId));
        snapshot.push({ folder, state });
      }
      return snapshot;
    });
  }

  public async listSavedMarkers(): Promise<readonly SavedMarker[]> {
    const records = await this.savedMarkers.toArray();
    const valid: SavedMarker[] = [];
    let invalidCount = 0;
    for (const record of records) {
      const parsed = parseSavedMarker(record);
      if (parsed === null) {
        invalidCount += 1;
      } else {
        valid.push(parsed);
      }
    }
    if (invalidCount > 0) {
      this.logger.log({
        level: 'warn',
        name: 'storage.saved-markers.invalid-record',
        data: { invalidCount },
      });
    }
    return valid;
  }

  public async readMarkerSyncSnapshot(): Promise<readonly MarkerSyncEntry[]> {
    return await this.transaction(
      'r',
      this.savedMarkers,
      this.markerSyncStates,
      async () => {
        const states = await this.markerSyncStates.orderBy('markerId').toArray();
        const snapshot: MarkerSyncEntry[] = [];
        for (const value of states) {
          const parsedState = markerSyncStateSchema.safeParse(value);
          if (!parsedState.success) continue;
          const marker = parseSavedMarker(
            await this.savedMarkers.get(parsedState.data.markerId),
          );
          snapshot.push({ marker, state: parsedState.data });
        }
        return snapshot;
      },
    );
  }

  public async saveSavedMarker(marker: SavedMarker): Promise<void> {
    const parsed = parseSavedMarker(marker);
    if (parsed === null) {
      throw new SavedMarkerStorageError(
        'record-invalid',
        'The saved marker record is invalid.',
      );
    }
    try {
      await this.transaction(
        'rw',
        this.savedMarkers,
        this.markerSyncStates,
        async () => {
          await this.savedMarkers.add(parsed);
          await this.markerSyncStates.put({
            markerId: parsed.id,
            remoteRevision: null,
            pendingKind: 'upsert',
            localVersion: 1,
          });
        },
      );
    } catch (error) {
      if (error instanceof Dexie.ConstraintError) {
        throw new SavedMarkerStorageError(
          'record-invalid',
          'A saved marker with this identifier already exists.',
        );
      }
      throw error;
    }
  }

  public async updateSavedMarker(
    markerId: string,
    changes: Readonly<
      Pick<
        SavedMarker,
        'name' | 'normalizedName' | 'iconKey' | 'colorKey' | 'updatedAt'
      >
    >,
  ): Promise<SavedMarker> {
    const validMarkerId = savedMarkerIdSchema.safeParse(markerId);
    const validChanges = parseSavedMarkerUpdate(changes);
    if (!validMarkerId.success || validChanges === null) {
      throw new SavedMarkerStorageError(
        'record-invalid',
        'The saved marker update is invalid.',
      );
    }
    return this.transaction(
      'rw',
      this.savedMarkers,
      this.markerSyncStates,
      async () => {
        const existing = await this.savedMarkers.get(validMarkerId.data);
        if (existing === undefined) {
          throw new SavedMarkerStorageError(
            'not-found',
            'The saved marker was not found.',
          );
        }
        const marker = parseSavedMarker(existing);
        if (marker === null) {
          throw new SavedMarkerStorageError(
            'record-invalid',
            'The saved marker record is invalid.',
          );
        }
        const updated = parseSavedMarker({ ...marker, ...validChanges });
        if (updated === null) {
          throw new SavedMarkerStorageError(
            'record-invalid',
            'The saved marker update is invalid.',
          );
        }
        const parsedState = markerSyncStateSchema.safeParse(
          await this.markerSyncStates.get(validMarkerId.data),
        );
        const existingState = parsedState.success ? parsedState.data : null;
        await this.savedMarkers.put(updated);
        await this.markerSyncStates.put({
          markerId: updated.id,
          remoteRevision: existingState?.remoteRevision ?? null,
          pendingKind: 'upsert',
          localVersion: nextMarkerLocalVersion(existingState),
        });
        return updated;
      },
    );
  }
  public async saveSavedMarkerElevation(
    markerId: string,
    elevationMeters: number,
  ): Promise<SavedMarker> {
    const validMarkerId = savedMarkerIdSchema.safeParse(markerId);
    const validElevation = savedMarkerElevationSchema.safeParse(elevationMeters);
    if (!validMarkerId.success || !validElevation.success) {
      throw new SavedMarkerStorageError(
        'record-invalid',
        'The saved marker elevation is invalid.',
      );
    }
    return this.transaction(
      'rw',
      this.savedMarkers,
      this.markerSyncStates,
      async () => {
        const marker = parseSavedMarker(
          await this.savedMarkers.get(validMarkerId.data),
        );
        if (marker === null) {
          throw new SavedMarkerStorageError(
            'not-found',
            'The saved marker was not found.',
          );
        }
        const updated = parseSavedMarker({
          ...marker,
          elevationMeters: validElevation.data,
        });
        if (updated === null) {
          throw new SavedMarkerStorageError(
            'record-invalid',
            'The saved marker elevation is invalid.',
          );
        }
        const parsedState = markerSyncStateSchema.safeParse(
          await this.markerSyncStates.get(validMarkerId.data),
        );
        const existingState = parsedState.success ? parsedState.data : null;
        await this.savedMarkers.put(updated);
        await this.markerSyncStates.put({
          markerId: updated.id,
          remoteRevision: existingState?.remoteRevision ?? null,
          pendingKind: 'upsert',
          localVersion: nextMarkerLocalVersion(existingState),
        });
        return updated;
      },
    );
  }

  public async deleteSavedMarker(markerId: string): Promise<void> {
    const validMarkerId = savedMarkerIdSchema.safeParse(markerId);
    if (!validMarkerId.success) {
      throw new SavedMarkerStorageError(
        'record-invalid',
        'The saved marker identifier is invalid.',
      );
    }
    await this.transaction('rw', this.savedMarkers, this.markerSyncStates, async () => {
      const existing = await this.savedMarkers.get(validMarkerId.data);
      if (existing === undefined) {
        throw new SavedMarkerStorageError(
          'not-found',
          'The saved marker was not found.',
        );
      }
      if (parseSavedMarker(existing) === null) {
        throw new SavedMarkerStorageError(
          'record-invalid',
          'The saved marker record is invalid.',
        );
      }
      const storedState = await this.markerSyncStates.get(validMarkerId.data);
      const parsedState = markerSyncStateSchema.safeParse(storedState);
      const state = parsedState.success ? parsedState.data : null;
      await this.savedMarkers.delete(validMarkerId.data);
      if (storedState !== undefined) {
        await this.markerSyncStates.put({
          markerId: validMarkerId.data,
          remoteRevision: state?.remoteRevision ?? null,
          pendingKind: 'delete',
          localVersion: nextMarkerLocalVersion(state),
        });
      }
    });
  }

  public async loadLocalTrackContent(trackId: string): Promise<LocalTrackContent> {
    const content = await this.localTrackContents.get(trackId);
    if (content === undefined) {
      throw new LocalTrackStorageError(
        'content-missing',
        'The saved track content is unavailable.',
      );
    }
    const parsed = parseLocalTrackContent(content);
    if (parsed?.trackId !== trackId) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The saved track content is invalid.',
      );
    }
    return parsed;
  }
  public async updateLocalTrackMarkers(
    trackId: string,
    markers: readonly TrackMarker[],
  ): Promise<{
    readonly summary: LocalTrackSummary;
    readonly content: LocalTrackContent;
  }> {
    const validMarkers = trackMarkersSchema.safeParse(markers);
    if (!validMarkers.success) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The track markers are invalid.',
      );
    }
    return this.transaction(
      'rw',
      this.localTracks,
      this.localTrackContents,
      this.trackSyncStates,
      async () => {
        const summary = parseLocalTrackSummary(await this.localTracks.get(trackId));
        const content = parseLocalTrackContent(
          await this.localTrackContents.get(trackId),
        );
        if (summary === null || content?.trackId !== trackId) {
          throw new LocalTrackStorageError(
            'not-found',
            'The saved track was not found.',
          );
        }
        const updatedSummary: LocalTrackSummary = {
          ...summary,
          updatedAt: new Date().toISOString(),
        };
        const updatedContent: LocalTrackContent = {
          ...content,
          markers: validMarkers.data,
        };
        await this.localTracks.put(updatedSummary);
        await this.localTrackContents.put(updatedContent);
        const state = parseTrackSyncState(await this.trackSyncStates.get(trackId));
        if (state !== null) {
          await this.trackSyncStates.put({
            ...state,
            pendingKind: state.pendingKind === 'upsert' ? 'upsert' : 'metadata',
          });
        }
        return { summary: updatedSummary, content: updatedContent };
      },
    );
  }

  public async renameLocalTrack(
    trackId: string,
    name: string,
  ): Promise<LocalTrackSummary> {
    const normalized = normalizeLocalTrackName(name);
    return this.updateLocalTrackMetadata(trackId, (summary) => ({
      ...summary,
      ...normalized,
    }));
  }

  public async setLocalTrackFavorite(
    trackId: string,
    favorite: boolean,
  ): Promise<LocalTrackSummary> {
    return this.updateLocalTrackMetadata(trackId, (summary) => ({
      ...summary,
      favorite,
    }));
  }

  public async setLocalTrackRouteTiming(
    trackId: string,
    routeTiming: TrackRouteTiming | null,
  ): Promise<LocalTrackSummary> {
    let validTiming: TrackRouteTiming | null = null;
    if (routeTiming !== null) {
      const parsed = trackRouteTimingSchema.safeParse(routeTiming);
      if (!parsed.success) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The track route timing is invalid.',
        );
      }
      validTiming = parsed.data;
    }
    return this.updateLocalTrackMetadata(
      trackId,
      ({ routeTiming: _previous, ...summary }) =>
        validTiming === null ? summary : { ...summary, routeTiming: validTiming },
    );
  }

  private async updateLocalTrackMetadata(
    trackId: string,
    update: (summary: LocalTrackSummary) => LocalTrackSummary,
  ): Promise<LocalTrackSummary> {
    return this.transaction('rw', this.localTracks, this.trackSyncStates, async () => {
      const existing = await this.localTracks.get(trackId);
      const summary = parseLocalTrackSummary(existing);
      if (summary === null) {
        throw new LocalTrackStorageError('not-found', 'The saved track was not found.');
      }
      const updated: LocalTrackSummary = {
        ...update(summary),
        updatedAt: new Date().toISOString(),
      };
      await this.localTracks.put(updated);
      const state = parseTrackSyncState(await this.trackSyncStates.get(trackId));
      if (state !== null) {
        await this.trackSyncStates.put({
          ...state,
          pendingKind: state.pendingKind === 'upsert' ? 'upsert' : 'metadata',
        });
      }
      return updated;
    });
  }

  public async loadLatestOpenedTrackId(): Promise<string | null> {
    const record = await this.settings.get('local-tracks.latest-opened');
    if (record === undefined) return null;
    if (typeof record.value === 'string' && record.value.length <= 200) {
      return record.value;
    }
    await this.settings.delete('local-tracks.latest-opened');
    return null;
  }

  public async saveLatestOpenedTrackId(trackId: string | null): Promise<void> {
    if (trackId === null) {
      await this.settings.delete('local-tracks.latest-opened');
      return;
    }
    if (trackId.length === 0 || trackId.length > 200) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The latest opened track identifier is invalid.',
      );
    }
    await this.settings.put({
      key: 'local-tracks.latest-opened',
      value: trackId,
      updatedAt: new Date().toISOString(),
    });
  }

  public async deleteLocalTrack(trackId: string): Promise<void> {
    await this.transaction(
      'rw',
      [
        this.settings,
        this.localTracks,
        this.localTrackContents,
        this.trackSyncStates,
        this.localTrackThumbnails,
        this.localTrackLighting,
      ],
      async () => {
        const state = parseTrackSyncState(await this.trackSyncStates.get(trackId));
        await this.localTrackContents.delete(trackId);
        await this.localTrackThumbnails.delete(trackId);
        await this.localTrackLighting.delete(trackId);
        await this.localTracks.delete(trackId);
        if (state !== null) {
          // Predecessor lists stay so the deletion also removes replaced account records.
          await this.trackSyncStates.put({ ...state, pendingKind: 'delete' });
        } else {
          await this.trackSyncStates.delete(trackId);
        }
        const latest = await this.settings.get('local-tracks.latest-opened');
        if (latest?.value === trackId) {
          await this.settings.delete('local-tracks.latest-opened');
        }
      },
    );
  }

  public async loadTrackSyncState(trackId: string): Promise<TrackSyncState | null> {
    const state = await this.trackSyncStates.get(trackId);
    if (state === undefined) return null;
    const parsed = parseTrackSyncState(state);
    if (parsed === null) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The track synchronization state is invalid.',
      );
    }
    return parsed;
  }

  public async saveTrackSyncState(state: TrackSyncState): Promise<void> {
    const parsed = parseTrackSyncState(state);
    if (parsed === null) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The track synchronization state is invalid.',
      );
    }
    await this.trackSyncStates.put(parsed);
  }

  public async listLocalTrackPairsWithoutSyncState(): Promise<
    readonly LocalTrackSyncPair[]
  > {
    return this.transaction(
      'r',
      this.localTracks,
      this.localTrackContents,
      this.trackSyncStates,
      async () => {
        const summaries = await this.localTracks.toArray();
        const pairs: LocalTrackSyncPair[] = [];
        for (const record of summaries) {
          const summary = parseLocalTrackSummary(record);
          if (summary === null) continue;
          if ((await this.trackSyncStates.get(summary.id)) !== undefined) continue;
          const content = parseLocalTrackContent(
            await this.localTrackContents.get(summary.id),
          );
          if (content?.trackId !== summary.id) {
            throw new LocalTrackStorageError(
              'content-missing',
              'The saved track content is unavailable.',
            );
          }
          pairs.push({ summary, content });
        }
        return pairs;
      },
    );
  }

  /**
   * Prepares the entire local user-data snapshot before the worker makes a server
   * mutation, including legacy track hash deduplication and marker mutation intent.
   */
  public async prepareUserDataSync(
    userId: string,
    contentHashes: readonly LocalTrackSyncHash[],
    signal?: AbortSignal,
  ): Promise<void> {
    if (userId.length === 0 || userId.length > 200) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The synchronization account identifier is invalid.',
      );
    }
    signal?.throwIfAborted();
    const hashesByTrackId = new Map<string, LocalTrackSyncHash>();
    for (const entry of contentHashes) {
      if (
        !savedMarkerIdSchema.safeParse(entry.trackId).success ||
        !/^[0-9a-f]{64}$/.test(entry.contentHash) ||
        !/^[0-9a-f]{64}$/.test(entry.legacyContentHash) ||
        hashesByTrackId.has(entry.trackId)
      ) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The local track synchronization hashes are invalid.',
        );
      }
      hashesByTrackId.set(entry.trackId, entry);
    }
    await this.transaction(
      'rw',
      [
        this.settings,
        this.localTracks,
        this.localTrackContents,
        this.trackSyncStates,
        this.localTrackThumbnails,
        this.localTrackLighting,
        this.savedMarkers,
        this.markerSyncStates,
        this.trackFolders,
        this.folderSyncStates,
      ],
      async () => {
        const owner = await this.settings.get('sync.user-id');
        const sameAccount = owner?.value === userId;
        const stateByTrackId = new Map<string, TrackSyncState>();
        if (sameAccount) {
          for (const candidate of await this.trackSyncStates.toArray()) {
            const state = parseTrackSyncState(candidate);
            if (state !== null) stateByTrackId.set(state.trackId, state);
          }
        }

        const pairs: LocalTrackSyncPair[] = [];
        const identitiesByTrackId = new Map<
          string,
          Pick<TrackSyncState, 'lineageHash' | 'geometryVersion'>
        >();
        for (const candidate of await this.localTracks.toArray()) {
          const summary = parseLocalTrackSummary(candidate);
          const content = parseLocalTrackContent(
            await this.localTrackContents.get(candidate.id),
          );
          if (summary === null || content?.trackId !== candidate.id) continue;
          const hashes = hashesByTrackId.get(summary.id);
          if (hashes === undefined) {
            throw new LocalTrackStorageError(
              'record-invalid',
              'The local track content hash is unavailable.',
            );
          }
          const persistedState = stateByTrackId.get(summary.id);
          const existingHash =
            summary.contentHash ?? persistedState?.contentHash ?? hashes.contentHash;
          const isCurrent = existingHash === hashes.contentHash;
          const isLegacy = existingHash === hashes.legacyContentHash;
          if (!isCurrent && !isLegacy) {
            throw new LocalTrackStorageError(
              'record-invalid',
              'The local track content hash does not match its geometry.',
            );
          }
          const state =
            persistedState?.contentHash === existingHash ? persistedState : undefined;
          const shouldPromote =
            isLegacy &&
            (state?.remoteRevision === null ||
              state === undefined ||
              summary.metrics.elevationSource === 'gpx');
          let contentHash = existingHash;
          let identity: Pick<TrackSyncState, 'lineageHash' | 'geometryVersion'>;
          if (shouldPromote) {
            contentHash = hashes.contentHash;
            identity = {
              lineageHash:
                state?.remoteRevision === null || state === undefined
                  ? hashes.legacyContentHash
                  : state.lineageHash,
              geometryVersion: 2,
            };
            stateByTrackId.set(
              summary.id,
              withReplacedContentHashes(
                {
                  trackId: summary.id,
                  contentHash,
                  ...identity,
                  remoteRevision: null,
                  pendingKind: 'upsert',
                },
                state?.replacesContentHashes ?? [],
                state?.unconfirmedContentHashes ?? [],
              ),
            );
          } else {
            identity = {
              lineageHash: state?.remoteRevision
                ? state.lineageHash
                : hashes.legacyContentHash,
              geometryVersion: isCurrent ? 2 : 1,
            };
            if (state !== undefined) {
              stateByTrackId.set(summary.id, { ...state, ...identity });
            }
          }
          identitiesByTrackId.set(summary.id, identity);
          pairs.push({ summary: { ...summary, contentHash }, content });
        }

        const groups = new Map<
          string,
          { pairs: LocalTrackSyncPair[]; states: TrackSyncState[] }
        >();
        for (const pair of pairs) {
          const contentHash = pair.summary.contentHash;
          if (contentHash === undefined) continue;
          const group = groups.get(contentHash);
          if (group === undefined) {
            groups.set(contentHash, { pairs: [pair], states: [] });
          } else {
            group.pairs.push(pair);
          }
        }
        for (const state of stateByTrackId.values()) {
          const group = groups.get(state.contentHash);
          if (group === undefined) {
            groups.set(state.contentHash, { pairs: [], states: [state] });
          } else {
            group.states.push(state);
          }
        }

        const latestOpened = await this.settings.get('local-tracks.latest-opened');
        const latestOpenedTrackId =
          typeof latestOpened?.value === 'string' ? latestOpened.value : null;
        const deleteTrackIds = new Set<string>();
        const nextPairs: LocalTrackSyncPair[] = [];
        const nextStates: TrackSyncState[] = [];

        for (const [contentHash, group] of groups) {
          if (group.pairs.length === 0) continue;
          const deletion = group.states.find(
            (state) =>
              state.pendingKind === 'delete' &&
              state.remoteRevision !== null &&
              !group.pairs.some((pair) => pair.summary.id === state.trackId),
          );
          if (sameAccount && deletion !== undefined) {
            for (const pair of group.pairs) deleteTrackIds.add(pair.summary.id);
            for (const state of group.states) {
              if (state.trackId !== deletion.trackId) deleteTrackIds.add(state.trackId);
            }
            const remoteRevision = Math.max(
              ...group.states.flatMap((state) =>
                state.remoteRevision === null ? [] : [state.remoteRevision],
              ),
            );
            nextStates.push(
              withReplacedContentHashes(
                {
                  trackId: deletion.trackId,
                  contentHash,
                  lineageHash: deletion.lineageHash,
                  geometryVersion: deletion.geometryVersion,
                  remoteRevision,
                  pendingKind: 'delete',
                },
                deletion.replacesContentHashes ?? [],
                deletion.unconfirmedContentHashes ?? [],
              ),
            );
            if (
              latestOpenedTrackId === deletion.trackId ||
              group.pairs.some((pair) => pair.summary.id === latestOpenedTrackId)
            ) {
              await this.settings.delete('local-tracks.latest-opened');
            }
            continue;
          }

          const [canonical] = [...group.pairs].sort((left, right) => {
            if (left.summary.updatedAt !== right.summary.updatedAt) {
              return right.summary.updatedAt.localeCompare(left.summary.updatedAt);
            }
            if (left.summary.savedAt !== right.summary.savedAt) {
              return right.summary.savedAt.localeCompare(left.summary.savedAt);
            }
            return left.summary.id.localeCompare(right.summary.id);
          });
          if (canonical === undefined) continue;
          const remoteRevision = Math.max(
            0,
            ...group.states.flatMap((state) =>
              state.remoteRevision === null ? [] : [state.remoteRevision],
            ),
          );
          const pendingKind = pendingKindWithHighestPrecedence(group.states);
          const identity =
            [...group.states].sort(
              (left, right) => (right.remoteRevision ?? 0) - (left.remoteRevision ?? 0),
            )[0] ?? identitiesByTrackId.get(canonical.summary.id);
          if (identity === undefined) {
            throw new LocalTrackStorageError(
              'record-invalid',
              'The local track synchronization identity is unavailable.',
            );
          }
          const summary = {
            ...canonical.summary,
            contentHash,
            favorite: group.pairs.some((pair) => pair.summary.favorite),
            savedAt: group.pairs.reduce(
              (earliest, pair) =>
                pair.summary.savedAt < earliest ? pair.summary.savedAt : earliest,
              canonical.summary.savedAt,
            ),
          };
          nextPairs.push({ summary, content: canonical.content });
          nextStates.push(
            withReplacedContentHashes(
              {
                trackId: canonical.summary.id,
                contentHash,
                lineageHash: identity.lineageHash,
                geometryVersion: identity.geometryVersion,
                remoteRevision:
                  sameAccount && remoteRevision !== 0 ? remoteRevision : null,
                pendingKind:
                  !sameAccount ||
                  group.states.length === 0 ||
                  (remoteRevision === 0 && pendingKind === null)
                    ? 'upsert'
                    : pendingKind,
              },
              group.states.flatMap((state) => state.replacesContentHashes ?? []),
              group.states.flatMap((state) => state.unconfirmedContentHashes ?? []),
            ),
          );
          for (const pair of group.pairs) {
            if (pair.summary.id !== canonical.summary.id) {
              deleteTrackIds.add(pair.summary.id);
            }
          }
          for (const state of group.states) {
            if (state.trackId !== canonical.summary.id)
              deleteTrackIds.add(state.trackId);
          }
          if (
            latestOpenedTrackId !== null &&
            group.pairs.some((pair) => pair.summary.id === latestOpenedTrackId) &&
            latestOpenedTrackId !== canonical.summary.id
          ) {
            await this.settings.put({
              key: 'local-tracks.latest-opened',
              value: canonical.summary.id,
              updatedAt: new Date().toISOString(),
            });
          }
        }

        for (const trackId of deleteTrackIds) {
          await this.localTracks.delete(trackId);
          await this.localTrackContents.delete(trackId);
          await this.localTrackThumbnails.delete(trackId);
          await this.localTrackLighting.delete(trackId);
          await this.trackSyncStates.delete(trackId);
        }
        if (!sameAccount) await this.trackSyncStates.clear();
        for (const pair of nextPairs) {
          await this.localTracks.put(pair.summary);
          await this.localTrackContents.put(pair.content);
        }
        // A live local track is never another track's predecessor, so re-importing an
        // edited track's original keeps both; a synchronized hint naming it is rewritten.
        const liveContentHashes = new Set(
          nextPairs.map((pair) => pair.summary.contentHash),
        );
        for (const state of nextStates) {
          const replaces = state.replacesContentHashes ?? [];
          const keptReplaces = replaces.filter((hash) => !liveContentHashes.has(hash));
          const next = withReplacedContentHashes(
            state,
            keptReplaces,
            (state.unconfirmedContentHashes ?? []).filter(
              (hash) => !liveContentHashes.has(hash),
            ),
          );
          await this.trackSyncStates.put(
            keptReplaces.length !== replaces.length &&
              next.pendingKind === null &&
              next.remoteRevision !== null
              ? { ...next, pendingKind: 'metadata' }
              : next,
          );
        }
        const markers = (await this.savedMarkers.toArray())
          .map(parseSavedMarker)
          .filter((marker): marker is SavedMarker => marker !== null);
        const markerById = new Map(markers.map((marker) => [marker.id, marker]));
        const persistedMarkerStates = await this.markerSyncStates.toArray();
        const statesByMarkerId = new Map<string, MarkerSyncState>();
        if (sameAccount) {
          for (const candidate of persistedMarkerStates) {
            const state = markerSyncStateSchema.safeParse(candidate);
            if (state.success) statesByMarkerId.set(state.data.markerId, state.data);
          }
        }
        await this.markerSyncStates.clear();
        if (!sameAccount) {
          for (const marker of markers) {
            await this.markerSyncStates.put({
              markerId: marker.id,
              remoteRevision: null,
              pendingKind: 'upsert',
              localVersion: 1,
            });
          }
        } else {
          for (const marker of markers) {
            const state = statesByMarkerId.get(marker.id);
            if (state === undefined) {
              await this.markerSyncStates.put({
                markerId: marker.id,
                remoteRevision: null,
                pendingKind: 'upsert',
                localVersion: 1,
              });
            } else if (state.pendingKind === 'delete') {
              await this.markerSyncStates.put({
                ...state,
                pendingKind: 'upsert',
                localVersion: nextMarkerLocalVersion(state),
              });
            } else {
              await this.markerSyncStates.put(state);
            }
          }
          for (const state of statesByMarkerId.values()) {
            if (markerById.has(state.markerId)) continue;
            if (state.pendingKind === 'delete') {
              await this.markerSyncStates.put(state);
            } else if (
              state.pendingKind === 'upsert' &&
              state.remoteRevision !== null
            ) {
              await this.markerSyncStates.put({
                ...state,
                pendingKind: 'delete',
                localVersion: nextMarkerLocalVersion(state),
              });
            }
          }
        }
        const folders = (await this.trackFolders.toArray())
          .map(parseTrackFolder)
          .filter((folder): folder is TrackFolder => folder !== null);
        const folderById = new Map(folders.map((folder) => [folder.id, folder]));
        // An unreadable local record is not a deletion intent; its state is kept
        // as-is instead of being turned into a remote delete.
        const storedFolderIds = new Set(
          await this.trackFolders.toCollection().primaryKeys(),
        );
        const statesByFolderId = new Map<string, FolderSyncState>();
        if (sameAccount) {
          for (const candidate of await this.folderSyncStates.toArray()) {
            const state = parseFolderSyncState(candidate);
            if (state !== null) statesByFolderId.set(state.folderId, state);
          }
        }
        await this.folderSyncStates.clear();
        if (!sameAccount) {
          for (const folder of folders) {
            await this.folderSyncStates.put({
              folderId: folder.id,
              remoteRevision: null,
              pendingKind: 'upsert',
              localVersion: 1,
            });
          }
        } else {
          for (const folder of folders) {
            const state = statesByFolderId.get(folder.id);
            if (state === undefined) {
              await this.folderSyncStates.put({
                folderId: folder.id,
                remoteRevision: null,
                pendingKind: 'upsert',
                localVersion: 1,
              });
            } else if (state.pendingKind === 'delete') {
              await this.folderSyncStates.put({
                ...state,
                pendingKind: 'upsert',
                localVersion: nextFolderLocalVersion(state),
              });
            } else {
              await this.folderSyncStates.put(state);
            }
          }
          for (const state of statesByFolderId.values()) {
            if (folderById.has(state.folderId)) continue;
            if (storedFolderIds.has(state.folderId)) {
              await this.folderSyncStates.put(state);
              continue;
            }
            if (state.pendingKind === 'delete') {
              await this.folderSyncStates.put(state);
            } else if (
              state.pendingKind === 'upsert' &&
              state.remoteRevision !== null
            ) {
              await this.folderSyncStates.put({
                ...state,
                pendingKind: 'delete',
                localVersion: nextFolderLocalVersion(state),
              });
            }
          }
        }
        signal?.throwIfAborted();
        if (!sameAccount) {
          const updatedAt = new Date().toISOString();
          await this.settings.put({
            key: 'sync.user-id',
            value: userId,
            updatedAt,
          });
          await this.settings.put({
            key: 'sync.usage',
            value: defaultTrackSyncUsage,
            updatedAt,
          });
          await this.settings.put({
            key: hikingTimePresetSyncKey,
            value: initialHikingTimePresetSyncState,
            updatedAt,
          });
        }
      },
    );
  }

  /** Validates and atomically applies one fully validated remote synchronization merge. */
  public async applyRemoteTrackMergeBatch(batch: RemoteTrackMergeBatch): Promise<void> {
    const usage = trackSyncUsageSchema.safeParse(batch.usage);
    if (!usage.success) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The track synchronization usage is invalid.',
      );
    }
    const states: TrackSyncState[] = [];
    for (const candidate of batch.states) {
      const state = parseTrackSyncState(candidate);
      if (state === null) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The track synchronization state is invalid.',
        );
      }
      states.push(state);
    }
    const expectedStates = new Map(
      (batch.expectedStates ?? []).map((state) => [state.trackId, state]),
    );
    const pairs: LocalTrackSyncPair[] = [];
    for (const pair of batch.put) {
      const summary = parseLocalTrackSummary(pair.summary);
      const content = parseLocalTrackContent(pair.content);
      const state = states.find((candidate) => candidate.trackId === pair.summary.id);
      if (
        summary?.contentHash === undefined ||
        content?.trackId !== summary.id ||
        state?.contentHash !== summary.contentHash
      ) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The local track record is invalid.',
        );
      }
      pairs.push({ summary, content });
    }
    const deletedTrackIds = new Set(batch.deleteTrackIds);
    if (pairs.some((pair) => deletedTrackIds.has(pair.summary.id))) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'A remote merge cannot delete and replace the same local track.',
      );
    }
    await this.transaction(
      'rw',
      [
        this.settings,
        this.localTracks,
        this.localTrackContents,
        this.trackSyncStates,
        this.localTrackThumbnails,
        this.localTrackLighting,
      ],
      async () => {
        if (batch.expectedUserId !== undefined) {
          const owner = await this.settings.get('sync.user-id');
          if (owner?.value !== batch.expectedUserId) return;
        }
        const concurrentDeletions = new Map<string, TrackSyncState>();
        const concurrentUpdates = new Set<string>();
        batch.signal?.throwIfAborted();
        for (const state of states) {
          const [currentSummary, currentStateRecord] = await Promise.all([
            this.localTracks.get(state.trackId),
            this.trackSyncStates.get(state.trackId),
          ]);
          const currentState = parseTrackSyncState(currentStateRecord);
          const expectedState = expectedStates.get(state.trackId);
          if (
            currentSummary === undefined &&
            currentState?.pendingKind === 'delete' &&
            currentState.contentHash === state.contentHash
          ) {
            concurrentDeletions.set(state.trackId, currentState);
          } else if (
            currentSummary !== undefined &&
            currentState?.pendingKind !== null &&
            currentState?.pendingKind !== undefined &&
            expectedState !== undefined &&
            !equalTrackSyncStates(currentState, expectedState)
          ) {
            concurrentUpdates.add(state.trackId);
          }
        }
        for (const trackId of deletedTrackIds) {
          if (states.some((state) => state.trackId === trackId)) continue;
          const [currentSummary, currentStateRecord] = await Promise.all([
            this.localTracks.get(trackId),
            this.trackSyncStates.get(trackId),
          ]);
          const currentState = parseTrackSyncState(currentStateRecord);
          const expectedState = expectedStates.get(trackId);
          if (
            currentSummary !== undefined &&
            currentState?.pendingKind !== null &&
            currentState?.pendingKind !== undefined &&
            expectedState !== undefined &&
            !equalTrackSyncStates(currentState, expectedState)
          ) {
            concurrentUpdates.add(trackId);
          }
        }
        for (const trackId of deletedTrackIds) {
          if (concurrentUpdates.has(trackId)) deletedTrackIds.delete(trackId);
        }
        const latestOpened = await this.settings.get('local-tracks.latest-opened');
        if (
          typeof latestOpened?.value === 'string' &&
          deletedTrackIds.has(latestOpened.value) &&
          !pairs.some((pair) => pair.summary.id === latestOpened.value)
        ) {
          await this.settings.delete('local-tracks.latest-opened');
          batch.signal?.throwIfAborted();
        }
        batch.signal?.throwIfAborted();
        for (const trackId of deletedTrackIds) {
          await this.localTracks.delete(trackId);
          await this.localTrackContents.delete(trackId);
          await this.localTrackThumbnails.delete(trackId);
          await this.localTrackLighting.delete(trackId);
          await this.trackSyncStates.delete(trackId);
        }
        batch.signal?.throwIfAborted();
        for (const pair of pairs) {
          if (
            concurrentDeletions.has(pair.summary.id) ||
            concurrentUpdates.has(pair.summary.id)
          ) {
            continue;
          }
          await this.localTracks.put(pair.summary);
          await this.localTrackContents.put(pair.content);
        }
        batch.signal?.throwIfAborted();
        for (const state of states) {
          if (concurrentUpdates.has(state.trackId)) continue;
          const deletion = concurrentDeletions.get(state.trackId);
          if (deletion === undefined) {
            await this.trackSyncStates.put(state);
            continue;
          }
          const remoteRevision = Math.max(
            deletion.remoteRevision ?? 0,
            state.remoteRevision ?? 0,
          );
          await this.trackSyncStates.put({
            ...deletion,
            remoteRevision: remoteRevision === 0 ? null : remoteRevision,
          });
        }
        await this.settings.put({
          key: 'sync.usage',
          value: usage.data,
          updatedAt: new Date().toISOString(),
        });
      },
    );
  }

  /** Atomically applies a validated marker merge unless local intent changed. */
  public async applyRemoteMarkerMergeBatch(
    batch: RemoteMarkerMergeBatch,
  ): Promise<RemoteMarkerMergeResult> {
    if (batch.expectedUserId.length === 0 || batch.expectedUserId.length > 200) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The synchronization account identifier is invalid.',
      );
    }
    const markers = batch.put.map(validateSavedMarkerRecord);
    const states = batch.states.map((state) => {
      const parsed = markerSyncStateSchema.safeParse(state);
      if (!parsed.success) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The marker synchronization state is invalid.',
        );
      }
      return parsed.data;
    });
    const markerById = new Map(markers.map((marker) => [marker.id, marker]));
    const stateById = new Map(states.map((state) => [state.markerId, state]));
    const markerDeleteIds = new Set(batch.deleteMarkerIds);
    const stateDeleteIds = new Set(batch.deleteStateIds);
    const expectedById = new Map(
      batch.expected.map((expectation) => [expectation.markerId, expectation]),
    );
    const lists = [
      [markerById, markers.length],
      [markerDeleteIds, batch.deleteMarkerIds.length],
      [stateById, states.length],
      [stateDeleteIds, batch.deleteStateIds.length],
      [expectedById, batch.expected.length],
    ] as const;
    if (
      lists.some(([ids, length]) => ids.size !== length) ||
      ![...markerDeleteIds, ...stateDeleteIds].every(
        (id) => savedMarkerIdSchema.safeParse(id).success,
      ) ||
      [...markerById].some(([id]) => markerDeleteIds.has(id)) ||
      [...stateById].some(([id]) => stateDeleteIds.has(id))
    ) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The marker merge contains duplicate or conflicting identifiers.',
      );
    }
    const operationIds = new Set([
      ...markerById.keys(),
      ...markerDeleteIds,
      ...stateById.keys(),
      ...stateDeleteIds,
    ]);
    if (
      operationIds.size !== expectedById.size ||
      [...operationIds].some((id) => !expectedById.has(id))
    ) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The marker merge expectations do not match its operations.',
      );
    }
    for (const expectation of expectedById.values()) {
      const parsedState =
        expectation.state === null
          ? null
          : markerSyncStateSchema.safeParse(expectation.state);
      if (
        !savedMarkerIdSchema.safeParse(expectation.markerId).success ||
        (parsedState !== null &&
          (!parsedState.success || parsedState.data.markerId !== expectation.markerId))
      ) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The marker merge expectation is invalid.',
        );
      }
    }
    batch.signal?.throwIfAborted();
    return await this.transaction(
      'rw',
      this.settings,
      this.savedMarkers,
      this.markerSyncStates,
      async () => {
        const owner = await this.settings.get('sync.user-id');
        if (owner?.value !== batch.expectedUserId) return { changed: false };
        let changed = false;
        for (const markerId of operationIds) {
          const expectation = expectedById.get(markerId);
          if (expectation === undefined) continue;
          const current = markerSyncStateSchema.safeParse(
            await this.markerSyncStates.get(markerId),
          );
          if (
            !equalMarkerSyncStates(
              current.success ? current.data : null,
              expectation.state,
            )
          ) {
            continue;
          }
          batch.signal?.throwIfAborted();
          const marker = markerById.get(markerId);
          if (marker !== undefined) {
            const existing = parseSavedMarker(await this.savedMarkers.get(markerId));
            if (
              existing === null ||
              JSON.stringify(existing) !== JSON.stringify(marker)
            ) {
              await this.savedMarkers.put(marker);
              changed = true;
            }
          } else if (markerDeleteIds.has(markerId)) {
            if ((await this.savedMarkers.get(markerId)) !== undefined) {
              await this.savedMarkers.delete(markerId);
              changed = true;
            }
          }
          const state = stateById.get(markerId);
          if (state !== undefined) await this.markerSyncStates.put(state);
          else if (stateDeleteIds.has(markerId))
            await this.markerSyncStates.delete(markerId);
        }
        return { changed };
      },
    );
  }

  /** Atomically applies a validated folder merge unless local intent changed. */
  public async applyRemoteFolderMergeBatch(
    batch: RemoteFolderMergeBatch,
  ): Promise<RemoteFolderMergeResult> {
    if (batch.expectedUserId.length === 0 || batch.expectedUserId.length > 200) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The synchronization account identifier is invalid.',
      );
    }
    const folders = batch.put.map(validateTrackFolderRecord);
    const states = batch.states.map((state) => {
      const parsed = folderSyncStateSchema.safeParse(state);
      if (!parsed.success) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The folder synchronization state is invalid.',
        );
      }
      return parsed.data;
    });
    const folderById = new Map(folders.map((folder) => [folder.id, folder]));
    const stateById = new Map(states.map((state) => [state.folderId, state]));
    const folderDeleteIds = new Set(batch.deleteFolderIds);
    const stateDeleteIds = new Set(batch.deleteStateIds);
    const expectedById = new Map(
      batch.expected.map((expectation) => [expectation.folderId, expectation]),
    );
    const lists = [
      [folderById, folders.length],
      [folderDeleteIds, batch.deleteFolderIds.length],
      [stateById, states.length],
      [stateDeleteIds, batch.deleteStateIds.length],
      [expectedById, batch.expected.length],
    ] as const;
    if (
      lists.some(([ids, length]) => ids.size !== length) ||
      ![...folderDeleteIds, ...stateDeleteIds].every(
        (id) => trackFolderIdSchema.safeParse(id).success,
      ) ||
      [...folderById].some(([id]) => folderDeleteIds.has(id)) ||
      [...stateById].some(([id]) => stateDeleteIds.has(id))
    ) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The folder merge contains duplicate or conflicting identifiers.',
      );
    }
    const operationIds = new Set([
      ...folderById.keys(),
      ...folderDeleteIds,
      ...stateById.keys(),
      ...stateDeleteIds,
    ]);
    if (
      operationIds.size !== expectedById.size ||
      [...operationIds].some((id) => !expectedById.has(id))
    ) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The folder merge expectations do not match its operations.',
      );
    }
    for (const expectation of expectedById.values()) {
      const state =
        expectation.state === null
          ? null
          : folderSyncStateSchema.safeParse(expectation.state);
      if (
        !trackFolderIdSchema.safeParse(expectation.folderId).success ||
        (state !== null &&
          (!state.success || state.data.folderId !== expectation.folderId))
      ) {
        throw new LocalTrackStorageError(
          'record-invalid',
          'The folder merge expectation is invalid.',
        );
      }
    }
    batch.signal?.throwIfAborted();
    return this.transaction(
      'rw',
      [this.settings, this.trackFolders, this.folderSyncStates, this.localTracks],
      async () => {
        const owner = await this.settings.get('sync.user-id');
        if (owner?.value !== batch.expectedUserId) {
          return { changed: false, tracksChanged: false };
        }
        // A reorder uploaded by this run is acknowledged; a newer local reorder
        // keeps local positions until its own synchronization.
        const pendingOrder = await this.settings.get(folderOrderVersionKey);
        let keepLocalOrder = typeof pendingOrder?.value === 'number';
        if (keepLocalOrder && pendingOrder?.value === batch.acknowledgedOrderVersion) {
          await this.settings.delete(folderOrderVersionKey);
          keepLocalOrder = false;
        }
        let changed = false;
        let tracksChanged = false;
        for (const folderId of operationIds) {
          const expectation = expectedById.get(folderId);
          if (expectation === undefined) continue;
          const current = parseFolderSyncState(
            await this.folderSyncStates.get(folderId),
          );
          if (!equalFolderSyncStates(current, expectation.state)) continue;
          batch.signal?.throwIfAborted();
          const remote = folderById.get(folderId);
          if (remote !== undefined) {
            const existing = parseTrackFolder(await this.trackFolders.get(folderId));
            const folder =
              keepLocalOrder && existing !== null
                ? { ...remote, position: existing.position }
                : remote;
            if (
              existing === null ||
              JSON.stringify(existing) !== JSON.stringify(folder)
            ) {
              await this.trackFolders.put(folder);
              changed = true;
            }
          } else if (folderDeleteIds.has(folderId)) {
            if ((await this.trackFolders.get(folderId)) !== undefined) {
              await this.trackFolders.delete(folderId);
              changed = true;
            }
            // Remote metadata still names the deleted folder; every device reads
            // an unknown folder as unfiled, so placement changes stay local.
            for (const candidate of await this.localTracks.toArray()) {
              const summary = parseLocalTrackSummary(candidate);
              if (summary?.folderId !== folderId) continue;
              await this.localTracks.put({ ...summary, folderId: null });
              tracksChanged = true;
            }
          }
          const state = stateById.get(folderId);
          if (state !== undefined) await this.folderSyncStates.put(state);
          else if (stateDeleteIds.has(folderId)) {
            await this.folderSyncStates.delete(folderId);
          }
        }
        return { changed, tracksChanged };
      },
    );
  }
  public async resolveRemoteDeletions(decision: {
    readonly expectedUserId: string;
    readonly trackCandidateIds: readonly string[];
    readonly markerCandidateIds: readonly string[];
    readonly tracks: {
      readonly deleteIds: readonly string[];
      readonly restoreIds: readonly string[];
    };
    readonly markers: {
      readonly deleteIds: readonly string[];
      readonly restoreIds: readonly string[];
    };
  }): Promise<void> {
    const validatePartition = (
      candidates: readonly string[],
      deleted: readonly string[],
      restored: readonly string[],
    ): boolean => {
      const candidateIds = new Set(candidates);
      const deletedIds = new Set(deleted);
      const restoredIds = new Set(restored);
      return (
        candidates.every((id) => savedMarkerIdSchema.safeParse(id).success) &&
        deleted.every((id) => savedMarkerIdSchema.safeParse(id).success) &&
        restored.every((id) => savedMarkerIdSchema.safeParse(id).success) &&
        candidateIds.size === candidates.length &&
        deletedIds.size === deleted.length &&
        restoredIds.size === restored.length &&
        ![...deletedIds].some((id) => restoredIds.has(id)) &&
        candidateIds.size === deletedIds.size + restoredIds.size &&
        [...candidateIds].every((id) => deletedIds.has(id) || restoredIds.has(id)) &&
        [...deletedIds, ...restoredIds].every((id) => candidateIds.has(id))
      );
    };
    if (
      decision.expectedUserId.length === 0 ||
      decision.expectedUserId.length > 200 ||
      !validatePartition(
        decision.trackCandidateIds,
        decision.tracks.deleteIds,
        decision.tracks.restoreIds,
      ) ||
      !validatePartition(
        decision.markerCandidateIds,
        decision.markers.deleteIds,
        decision.markers.restoreIds,
      )
    ) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The remote deletion decision is invalid.',
      );
    }
    await this.transaction(
      'rw',
      [
        this.settings,
        this.localTracks,
        this.localTrackContents,
        this.trackSyncStates,
        this.localTrackThumbnails,
        this.localTrackLighting,
        this.savedMarkers,
        this.markerSyncStates,
      ],
      async () => {
        const owner = await this.settings.get('sync.user-id');
        if (owner?.value !== decision.expectedUserId) {
          throw new LocalTrackStorageError(
            'record-invalid',
            'The synchronization account changed.',
          );
        }
        const trackRestores = new Map<
          string,
          { readonly summary: LocalTrackSummary; readonly state: TrackSyncState }
        >();
        const markerRestores = new Map<
          string,
          { readonly marker: SavedMarker; readonly state: MarkerSyncState }
        >();
        for (const trackId of decision.tracks.restoreIds) {
          const summary = parseLocalTrackSummary(await this.localTracks.get(trackId));
          const content = parseLocalTrackContent(
            await this.localTrackContents.get(trackId),
          );
          if (summary?.contentHash === undefined || content?.trackId !== trackId) {
            throw new LocalTrackStorageError(
              'content-missing',
              'The saved track content is unavailable.',
            );
          }
          const existing = parseTrackSyncState(await this.trackSyncStates.get(trackId));
          trackRestores.set(trackId, {
            summary,
            state: {
              trackId,
              contentHash: summary.contentHash,
              lineageHash:
                existing?.contentHash === summary.contentHash
                  ? existing.lineageHash
                  : summary.contentHash,
              geometryVersion:
                existing?.contentHash === summary.contentHash
                  ? existing.geometryVersion
                  : 2,
              remoteRevision: existing?.remoteRevision ?? null,
              pendingKind: 'upsert',
            },
          });
        }
        for (const markerId of decision.markers.restoreIds) {
          const marker = parseSavedMarker(await this.savedMarkers.get(markerId));
          if (marker === null) {
            throw new SavedMarkerStorageError(
              'not-found',
              'The saved marker was not found.',
            );
          }
          const existing = markerSyncStateSchema.safeParse(
            await this.markerSyncStates.get(markerId),
          );
          markerRestores.set(markerId, {
            marker,
            state: {
              markerId,
              remoteRevision: null,
              pendingKind: 'upsert',
              localVersion: nextMarkerLocalVersion(
                existing.success ? existing.data : null,
              ),
            },
          });
        }
        const latestOpened = await this.settings.get('local-tracks.latest-opened');
        if (
          typeof latestOpened?.value === 'string' &&
          decision.tracks.deleteIds.includes(latestOpened.value)
        ) {
          await this.settings.delete('local-tracks.latest-opened');
        }
        for (const trackId of decision.tracks.deleteIds) {
          await this.localTracks.delete(trackId);
          await this.localTrackContents.delete(trackId);
          await this.localTrackThumbnails.delete(trackId);
          await this.localTrackLighting.delete(trackId);
          await this.trackSyncStates.delete(trackId);
        }
        for (const markerId of decision.markers.deleteIds) {
          await this.savedMarkers.delete(markerId);
          await this.markerSyncStates.delete(markerId);
        }
        for (const { state } of trackRestores.values()) {
          await this.trackSyncStates.put(state);
        }
        for (const { state } of markerRestores.values()) {
          await this.markerSyncStates.put(state);
        }
      },
    );
  }

  public async readUserDataBackup(): Promise<UserDataBackup> {
    return this.transaction(
      'r',
      [
        this.settings,
        this.localTracks,
        this.localTrackContents,
        this.trackFolders,
        this.savedMarkers,
      ],
      async () => {
        const tracks: LocalTrackSyncPair[] = [];
        for (const summary of await this.listLocalTracks()) {
          const content = parseLocalTrackContent(
            await this.localTrackContents.get(summary.id),
          );
          if (content?.trackId === summary.id) tracks.push({ summary, content });
        }
        const settings: Record<string, unknown> = {};
        for (const [key, isValid] of archivedSettingValidators) {
          const record = await this.settings.get(key);
          if (record !== undefined && isValid(record.value)) {
            settings[key] = record.value;
          }
        }
        return {
          tracks,
          folders: await this.listTrackFolders(),
          markers: await this.listSavedMarkers(),
          settings,
        };
      },
    );
  }

  /**
   * Atomically writes archived tracks, folders, and markers over local records with the
   * same ID and replaces every archived preference; local records absent from the
   * archive stay. Changed records queue for upload like local edits, and identical
   * records keep their synchronization state. Archived folders come first in the order.
   */
  public async restoreUserDataBackup(backup: UserDataBackupCandidate): Promise<void> {
    const tracks = backup.tracks.map(validateLocalTrackSyncPair);
    const folders = backup.folders.map(validateTrackFolderRecord);
    const markers = backup.markers.map(validateSavedMarkerRecord);
    requireUniqueIds(tracks.map((pair) => pair.summary.id));
    requireUniqueIds(folders.map((folder) => folder.id));
    requireUniqueIds(markers.map((marker) => marker.id));
    const settings = new Map<string, unknown>();
    for (const [key, value] of Object.entries(backup.settings)) {
      const isValid = archivedSettingValidators.get(key);
      // Keys this version does not archive are ignored rather than stored unvalidated.
      if (isValid === undefined) continue;
      if (!isValid(value)) {
        throw new Error('The data archive contains an invalid setting.');
      }
      settings.set(key, value);
    }
    // Archives written before route timing moved into the track summaries keep it in
    // the forecast preferences; it applies to archived tracks that carry none.
    let archivedTimelines: Readonly<Record<string, TrackRouteTiming>> = {};
    const trackPreferences = legacyTrackWeatherPreferencesSchema.safeParse(
      settings.get(trackWeatherPreferencesKey),
    );
    if (trackPreferences.success) {
      const { timelines = {}, ...preferences } = trackPreferences.data;
      settings.set(trackWeatherPreferencesKey, preferences);
      archivedTimelines = timelines;
    }

    await this.transaction(
      'rw',
      [
        this.settings,
        this.localTracks,
        this.localTrackContents,
        this.trackSyncStates,
        this.savedMarkers,
        this.markerSyncStates,
        this.trackFolders,
        this.folderSyncStates,
      ],
      async () => {
        const byPosition = (left: TrackFolder, right: TrackFolder) =>
          left.position - right.position || left.id.localeCompare(right.id, 'en');
        const localFolders = (await this.trackFolders.toArray())
          .map(parseTrackFolder)
          .filter((folder): folder is TrackFolder => folder !== null)
          .sort(byPosition);
        const localFoldersById = new Map(
          localFolders.map((folder) => [folder.id, folder]),
        );
        const archivedFolderIds = new Set(folders.map((folder) => folder.id));
        const orderedFolders = [
          ...folders.toSorted(byPosition),
          ...localFolders.filter((folder) => !archivedFolderIds.has(folder.id)),
        ];
        for (const [position, folder] of orderedFolders.entries()) {
          const restored: TrackFolder = { ...folder, position };
          const existing = localFoldersById.get(folder.id);
          if (existing !== undefined && sameRecord(existing, restored)) continue;
          await this.trackFolders.put(restored);
          // Order synchronizes as one list below, so a moved folder is not an edit.
          if (
            existing !== undefined &&
            sameRecord({ ...existing, position }, restored)
          ) {
            continue;
          }
          const state = parseFolderSyncState(
            await this.folderSyncStates.get(folder.id),
          );
          await this.folderSyncStates.put({
            folderId: folder.id,
            remoteRevision: state?.remoteRevision ?? null,
            pendingKind: 'upsert',
            localVersion: nextFolderLocalVersion(state),
          });
        }
        if (
          orderedFolders.length !== localFolders.length ||
          orderedFolders.some((folder, index) => localFolders[index]?.id !== folder.id)
        ) {
          const pending = await this.settings.get(folderOrderVersionKey);
          await this.settings.put({
            key: folderOrderVersionKey,
            value: typeof pending?.value === 'number' ? pending.value + 1 : 1,
            updatedAt: new Date().toISOString(),
          });
        }

        const folderIds = new Set(orderedFolders.map((folder) => folder.id));
        for (const pair of tracks) {
          const trackId = pair.summary.id;
          const summary: LocalTrackSummaryBuilder = { ...pair.summary };
          const content: LocalTrackContentBuilder = { ...pair.content };
          if (summary.folderId !== null && !folderIds.has(summary.folderId)) {
            summary.folderId = null;
          }
          if (summary.routeTiming === undefined) {
            const routeTiming = legacyRouteTiming(pair.summary, archivedTimelines);
            if (routeTiming !== null) summary.routeTiming = routeTiming;
          }
          const existingSummary = parseLocalTrackSummary(
            await this.localTracks.get(trackId),
          );
          const existingContent = parseLocalTrackContent(
            await this.localTrackContents.get(trackId),
          );
          // Archives carry source geometry only; calculated elevation for unchanged
          // geometry stays valid and is kept.
          if (
            existingSummary !== null &&
            existingSummary.contentHash === summary.contentHash &&
            existingSummary.calculatedMetrics !== undefined &&
            existingContent?.calculatedTrackPoints !== undefined
          ) {
            summary.calculatedMetrics = existingSummary.calculatedMetrics;
            content.calculatedTrackPoints = existingContent.calculatedTrackPoints;
          }
          // Re-parsing restores the schema key order that `sameRecord` relies on.
          const restoredSummary = parseLocalTrackSummary(summary);
          const restoredContent = parseLocalTrackContent(content);
          if (restoredSummary === null || restoredContent === null) {
            throw new LocalTrackStorageError(
              'record-invalid',
              'The local track record is invalid.',
            );
          }
          if (
            sameRecord(existingSummary, restoredSummary) &&
            sameRecord(existingContent, restoredContent)
          ) {
            continue;
          }
          await this.localTracks.put(restoredSummary);
          await this.localTrackContents.put(restoredContent);
          const state = parseTrackSyncState(await this.trackSyncStates.get(trackId));
          // validateLocalTrackSyncPair already rejected pairs without a content hash.
          const contentHash = pair.summary.contentHash ?? '';
          await this.trackSyncStates.put(
            state !== null &&
              state.contentHash === contentHash &&
              state.remoteRevision !== null
              ? {
                  ...state,
                  pendingKind: state.pendingKind === 'upsert' ? 'upsert' : 'metadata',
                }
              : {
                  trackId,
                  contentHash,
                  lineageHash: contentHash,
                  geometryVersion: 2,
                  remoteRevision: null,
                  pendingKind: 'upsert',
                },
          );
        }

        for (const marker of markers) {
          const existing = parseSavedMarker(await this.savedMarkers.get(marker.id));
          if (existing !== null && sameRecord(existing, marker)) continue;
          const parsedState = markerSyncStateSchema.safeParse(
            await this.markerSyncStates.get(marker.id),
          );
          const state = parsedState.success ? parsedState.data : null;
          await this.savedMarkers.put(marker);
          await this.markerSyncStates.put({
            markerId: marker.id,
            remoteRevision: state?.remoteRevision ?? null,
            pendingKind: 'upsert',
            localVersion: nextMarkerLocalVersion(state),
          });
        }

        const updatedAt = new Date().toISOString();
        const presetsBefore = await this.readStoredHikingTimePresets();
        for (const key of archivedSettingValidators.keys()) {
          if (settings.has(key)) {
            await this.settings.put({ key, value: settings.get(key), updatedAt });
          } else {
            await this.settings.delete(key);
          }
        }
        const presetsAfter = await this.readStoredHikingTimePresets();
        if (!sameHikingTimePresetSettings(presetsBefore, presetsAfter)) {
          await this.markHikingTimePresetsPending();
        }
      },
    );
  }

  public async loadTrackSyncEnabled(): Promise<boolean> {
    const record = await this.settings.get('sync.enabled');
    if (record === undefined) return false;
    const parsed = trackSyncEnabledSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;
    await this.settings.delete('sync.enabled');
    this.logger.log({
      level: 'warn',
      name: 'storage.sync-preferences.repaired',
      data: { reason: 'schema-invalid' },
    });
    return false;
  }

  public async saveTrackSyncEnabled(enabled: boolean): Promise<void> {
    await this.settings.put({
      key: 'sync.enabled',
      value: trackSyncEnabledSchema.parse(enabled),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadTrackSyncUsage(): Promise<TrackSyncUsage> {
    const record = await this.settings.get('sync.usage');
    if (record === undefined) return defaultTrackSyncUsage;
    const parsed = trackSyncUsageSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;
    await this.settings.delete('sync.usage');
    this.logger.log({
      level: 'warn',
      name: 'storage.sync-usage.repaired',
      data: { reason: 'schema-invalid' },
    });
    return defaultTrackSyncUsage;
  }

  public async saveTrackSyncUsage(usage: TrackSyncUsage): Promise<void> {
    await this.settings.put({
      key: 'sync.usage',
      value: trackSyncUsageSchema.parse(usage),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadUiPreferences(): Promise<UiPreferences> {
    const record = await this.settings.get('ui.preferences');
    if (record === undefined) {
      return defaultUiPreferences;
    }

    const parsed = uiPreferencesSchema.safeParse(record.value);
    if (!parsed.success) {
      await this.settings.delete('ui.preferences');
      this.logger.log({
        level: 'warn',
        name: 'storage.settings.repaired',
        data: { reason: 'schema-invalid' },
      });
      return defaultUiPreferences;
    }

    return parsed.data;
  }

  public async saveUiPreferences(value: UiPreferences): Promise<void> {
    const parsed = uiPreferencesSchema.parse(value);
    await this.settings.put({
      key: 'ui.preferences',
      value: parsed,
      updatedAt: new Date().toISOString(),
    });
  }

  public async saveElevationGradeLegendDismissed(
    elevationGradeLegendDismissed: boolean,
  ): Promise<void> {
    const preferences = await this.loadUiPreferences();
    await this.saveUiPreferences({
      ...preferences,
      elevationGradeLegendDismissed,
    });
  }

  public async loadRecentMarkerIconKeys(): Promise<readonly MarkerIconKey[]> {
    const record = await this.settings.get('markers.recent-icons');
    if (record === undefined) return [];

    const parsed = recentMarkerIconKeysSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete('markers.recent-icons');
    this.logger.log({
      level: 'warn',
      name: 'storage.marker-recent-icons.repaired',
      data: { reason: 'schema-invalid' },
    });
    return [];
  }

  public async saveRecentMarkerIconKeys(
    iconKeys: readonly MarkerIconKey[],
  ): Promise<void> {
    await this.settings.put({
      key: 'markers.recent-icons',
      value: recentMarkerIconKeysSchema.parse(iconKeys),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadWeatherIntervalPreferences(): Promise<WeatherIntervalPreferences> {
    const record = await this.settings.get('weather.interval-preferences');
    if (record === undefined) return defaultWeatherIntervalPreferences;

    const parsed = markerWeatherPreferencesSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete('weather.interval-preferences');
    this.logger.log({
      level: 'warn',
      name: 'storage.weather-interval-preferences.repaired',
      data: { reason: 'schema-invalid' },
    });
    return defaultWeatherIntervalPreferences;
  }

  public async saveWeatherIntervalPreferences(
    value: WeatherIntervalPreferences,
  ): Promise<void> {
    await this.settings.put({
      key: 'weather.interval-preferences',
      value: markerWeatherPreferencesSchema.parse(value),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadTrackWeatherPreferences(): Promise<TrackWeatherPreferences> {
    const record = await this.settings.get(trackWeatherPreferencesKey);
    if (record === undefined) return defaultTrackWeatherPreferences;

    const parsed = trackWeatherPreferencesSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete(trackWeatherPreferencesKey);
    this.logger.log({
      level: 'warn',
      name: 'storage.settings.repaired',
      data: { reason: 'schema-invalid' },
    });
    return defaultTrackWeatherPreferences;
  }

  public async saveTrackWeatherPreferences(
    value: TrackWeatherPreferences,
  ): Promise<void> {
    await this.settings.put({
      key: trackWeatherPreferencesKey,
      value: trackWeatherPreferencesSchema.parse(value),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadHikingTimePresets(): Promise<HikingTimePresetSettings> {
    const record = await this.settings.get(hikingTimePresetsKey);
    if (record === undefined) return defaultHikingTimePresetSettings;

    const parsed = hikingTimePresetSettingsSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete(hikingTimePresetsKey);
    this.logger.log({
      level: 'warn',
      name: 'storage.settings.repaired',
      data: { reason: 'schema-invalid' },
    });
    return defaultHikingTimePresetSettings;
  }

  /**
   * Stores the presets; an actual change waits for synchronization, so writing back a
   * value that synchronization just applied queues nothing.
   */
  public async saveHikingTimePresets(value: HikingTimePresetSettings): Promise<void> {
    const settings = hikingTimePresetSettingsSchema.parse(value);
    await this.transaction('rw', this.settings, async () => {
      const current = await this.readStoredHikingTimePresets();
      if (sameHikingTimePresetSettings(current, settings)) return;
      await this.settings.put({
        key: hikingTimePresetsKey,
        value: settings,
        updatedAt: new Date().toISOString(),
      });
      await this.markHikingTimePresetsPending();
    });
  }

  /** The presets and their synchronization state, read together. */
  public async readHikingTimePresetSync(): Promise<HikingTimePresetSyncSnapshot> {
    return this.transaction('r', this.settings, async () => ({
      settings: await this.readStoredHikingTimePresets(),
      state: await this.readHikingTimePresetSyncState(),
    }));
  }

  /**
   * Atomically stores merged account presets and their synchronization state unless
   * the account binding or the local pending change differs from what the run read.
   * Returns whether the stored presets changed.
   */
  public async applyRemoteHikingTimePresets(
    update: RemoteHikingTimePresetsUpdate,
  ): Promise<boolean> {
    if (update.expectedUserId.length === 0 || update.expectedUserId.length > 200) {
      throw new LocalTrackStorageError(
        'record-invalid',
        'The synchronization account identifier is invalid.',
      );
    }
    const settings = hikingTimePresetSettingsSchema.parse(update.settings);
    const state = hikingTimePresetSyncStateSchema.parse({
      remoteRevision: update.remoteRevision,
      base: update.base,
      pendingVersion: null,
    });
    return this.transaction('rw', this.settings, async () => {
      const owner = await this.settings.get('sync.user-id');
      if (owner?.value !== update.expectedUserId) return false;
      const current = await this.readHikingTimePresetSyncState();
      if (current.pendingVersion !== update.expectedPendingVersion) return false;
      const updatedAt = new Date().toISOString();
      await this.settings.put({
        key: hikingTimePresetSyncKey,
        value: state,
        updatedAt,
      });
      const stored = await this.readStoredHikingTimePresets();
      if (sameHikingTimePresetSettings(stored, settings)) return false;
      await this.settings.put({
        key: hikingTimePresetsKey,
        value: settings,
        updatedAt,
      });
      return true;
    });
  }

  private async readStoredHikingTimePresets(): Promise<HikingTimePresetSettings> {
    const parsed = hikingTimePresetSettingsSchema.safeParse(
      (await this.settings.get(hikingTimePresetsKey))?.value,
    );
    return parsed.success ? parsed.data : defaultHikingTimePresetSettings;
  }

  /** An absent or invalid state synchronizes the presets as never merged. */
  private async readHikingTimePresetSyncState(): Promise<HikingTimePresetSyncState> {
    const parsed = hikingTimePresetSyncStateSchema.safeParse(
      (await this.settings.get(hikingTimePresetSyncKey))?.value,
    );
    return parsed.success ? parsed.data : initialHikingTimePresetSyncState;
  }

  private async markHikingTimePresetsPending(): Promise<void> {
    const state = await this.readHikingTimePresetSyncState();
    await this.settings.put({
      key: hikingTimePresetSyncKey,
      value: { ...state, pendingVersion: (state.pendingVersion ?? 0) + 1 },
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadMapSharePreferences(): Promise<MapSharePreferences> {
    const record = await this.settings.get(mapSharePreferencesKey);
    if (record === undefined) return defaultMapSharePreferences;

    const parsed = mapSharePreferencesSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete(mapSharePreferencesKey);
    this.logger.log({
      level: 'warn',
      name: 'storage.settings.repaired',
      data: { reason: 'schema-invalid' },
    });
    return defaultMapSharePreferences;
  }

  public async saveMapSharePreferences(value: MapSharePreferences): Promise<void> {
    await this.settings.put({
      key: mapSharePreferencesKey,
      value: mapSharePreferencesSchema.parse(value),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadBorderZoneSettings(): Promise<BorderZoneSettings> {
    const record = await this.settings.get(borderZoneSettingsKey);
    if (record === undefined) return builtInBorderZoneSettings;

    const parsed = borderZoneSettingsSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete(borderZoneSettingsKey);
    this.logger.log({
      level: 'warn',
      name: 'storage.settings.repaired',
      data: { reason: 'schema-invalid' },
    });
    return builtInBorderZoneSettings;
  }

  public async saveBorderZoneSettings(value: BorderZoneSettings): Promise<void> {
    await this.settings.put({
      key: borderZoneSettingsKey,
      value: borderZoneSettingsSchema.parse(value),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadMaximumCloudCoverPercent(): Promise<number> {
    const record = await this.settings.get('satellite.maximum-cloud-cover');
    if (record === undefined) return defaultMaximumCloudCoverPercent;

    const parsed = maximumCloudCoverPercentSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete('satellite.maximum-cloud-cover');
    this.logger.log({
      level: 'warn',
      name: 'storage.satellite-preferences.repaired',
      data: { reason: 'schema-invalid' },
    });
    return defaultMaximumCloudCoverPercent;
  }

  public async saveMaximumCloudCoverPercent(value: number): Promise<void> {
    const parsed = maximumCloudCoverPercentSchema.parse(value);
    await this.settings.put({
      key: 'satellite.maximum-cloud-cover',
      value: parsed,
      updatedAt: new Date().toISOString(),
    });
  }

  /** The last comparison layout picked in the sidebar, or null before the first pick. */
  public async loadComparisonLayout(): Promise<2 | 4 | null> {
    const record = await this.settings.get(comparisonLayoutKey);
    if (record === undefined) return null;

    const parsed = comparisonLayoutSchema.safeParse(record.value);
    if (parsed.success) return parsed.data;

    await this.settings.delete(comparisonLayoutKey);
    this.logger.log({
      level: 'warn',
      name: 'storage.satellite-preferences.repaired',
      data: { reason: 'schema-invalid' },
    });
    return null;
  }

  public async saveComparisonLayout(value: 2 | 4): Promise<void> {
    await this.settings.put({
      key: comparisonLayoutKey,
      value: comparisonLayoutSchema.parse(value),
      updatedAt: new Date().toISOString(),
    });
  }

  public async loadMapLayerPreferences(): Promise<PersistedMapLayerPreferences> {
    const record = await this.settings.get('map.layers');
    if (record === undefined) return defaultMapLayerPreferences;

    const storedValue =
      typeof record.value === 'object' && record.value !== null
        ? (record.value as Record<string, unknown>)
        : null;
    const storedVisibility = storedValue?.visibility;
    const hadLegacyKey =
      storedValue !== null &&
      legacyMapLayerKeys.some((key) => Object.hasOwn(storedValue, key));
    const missingStaticBasemapPreference =
      typeof storedVisibility !== 'object' ||
      storedVisibility === null ||
      !Object.hasOwn(storedVisibility, 'google-satellite') ||
      !Object.hasOwn(storedVisibility, 'bing-satellite') ||
      !Object.hasOwn(storedVisibility, 'esri-satellite') ||
      !Object.hasOwn(storedVisibility, 'napr-orthophoto') ||
      !Object.hasOwn(storedVisibility, 'soviet-topographic');
    const missingWeatherMapOpacity =
      storedValue === null || !Object.hasOwn(storedValue, 'weatherMapOpacity');
    const parsed = mapLayerPreferencesSchema.safeParse(
      withoutLegacyMapLayerKeys(record.value),
    );
    if (parsed.success) {
      if (hadLegacyKey || missingStaticBasemapPreference || missingWeatherMapOpacity) {
        await this.saveMapLayerPreferences(parsed.data);
      }
      return parsed.data;
    }

    await this.settings.delete('map.layers');
    this.logger.log({
      level: 'warn',
      name: 'storage.map-layers.repaired',
      data: { reason: 'schema-invalid' },
    });
    return defaultMapLayerPreferences;
  }

  public async saveMapLayerPreferences(
    value: PersistedMapLayerPreferences,
  ): Promise<void> {
    const parsed = mapLayerPreferencesSchema.parse(value);
    await this.settings.put({
      key: 'map.layers',
      value: parsed,
      updatedAt: new Date().toISOString(),
    });
  }

  /** Loads the last settled view; versions 1-3 load as flat views. */
  public async load(): Promise<MapViewState | null> {
    const record = await this.settings.get(mapCameraKey);
    if (record === undefined) return null;

    const view = readPersistedView(record.value);
    if (view !== null) return view;

    await this.settings.delete(mapCameraKey);
    this.logger.log({
      level: 'warn',
      name: 'storage.map-camera.repaired',
      data: { reason: 'schema-invalid' },
    });
    return null;
  }

  /** Stores the settled view; 2D views drop bearing and pitch. */
  public async save(view: MapViewState): Promise<void> {
    const normalized = normalizeMapCamera(view.camera);
    if (normalized === null) {
      throw new Error('Map camera contains non-finite values.');
    }

    await this.settings.put({
      key: mapCameraKey,
      value: {
        schemaVersion: 4,
        terrainMode: view.terrainMode,
        camera:
          view.terrainMode === 'terrain'
            ? normalized
            : { ...normalized, bearing: 0, pitch: 0 },
      } satisfies PersistedMapView,
      updatedAt: new Date().toISOString(),
    });
  }

  /** Performs a temporary write/read/delete cycle without retaining health-check data. */
  public async probe(): Promise<void> {
    const key = '__healthcheck__';
    await this.settings.put({ key, value: true, updatedAt: new Date().toISOString() });
    await this.settings.get(key);
    await this.settings.delete(key);
  }
}
