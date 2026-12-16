import type { Clock } from '@/application/ports/Clock';
import type { DiagnosticLogger } from '@/application/ports/DiagnosticLogger';
import type {
  ElevationProvider,
  TerrainSamplerSource,
} from '@/application/ports/ElevationProvider';
import type { IdGenerator } from '@/application/ports/IdGenerator';
import type { MapCameraRepository } from '@/application/ports/MapCameraRepository';
import type { SavedMarkerRepository } from '@/application/ports/SavedMarkerRepository';
import { SearchPlaces } from '@/application/map/SearchPlaces';
import type { SatelliteCatalogGateway } from '@/application/ports/SatelliteCatalogGateway';
import type {
  GlacierGateway,
  SnowForcingGateway,
  SnowGridGateway,
} from '@/application/ports/WeatherForecastGateway';
import { GetPointWeatherForecast } from '@/application/weather/GetPointWeatherForecast';
import type { StorageUsageReader } from '@/application/ports/StorageUsageReader';
import type { TrackContentHasher } from '@/application/ports/TrackContentHasher';
import type { TrailRouter } from '@/application/ports/TrailRouter';
import { SearchSatelliteMosaic } from '@/application/satellite/SearchSatelliteMosaic';
import { SearchSatelliteScenes } from '@/application/satellite/SearchSatelliteScenes';
import type { TrackShareService } from '@/application/tracks/TrackShareService';
import type { TrackNamingPlaces } from '@/application/tracks/suggestTrackName';
import { buildInfo, type BuildInfo } from '@/bootstrap/buildInfo';
import {
  createUnconfiguredUserDataService,
  type UserDataService,
} from '@/application/user/UserDataService';
import {
  loadSupabaseConfiguration,
  type SupabaseConfigurationResult,
} from '@/bootstrap/configuration/SupabaseConfiguration';
import {
  loadMapProviderConfiguration,
  summarizeMapProviderConfiguration,
  type MapProviderConfigurationResult,
} from '@/bootstrap/configuration/MapProviderConfiguration';
import {
  loadGeocodingProviderConfiguration,
  type GeocodingProviderConfigurationResult,
} from '@/bootstrap/configuration/GeocodingProviderConfiguration';
import { weatherProviderConfiguration } from '@/bootstrap/configuration/WeatherProviderConfiguration';
import { DiagnosticsService } from '@/diagnostics/export/DiagnosticsService';
import { BoundedDiagnosticLogger } from '@/diagnostics/logging/BoundedDiagnosticLogger';
import { HealthCheckService } from '@/diagnostics/snapshots/HealthCheckService';
import { MapDiagnosticsSnapshotStore } from '@/diagnostics/snapshots/MapDiagnosticsSnapshotStore';
import { SentinelQueryDiagnosticsStore } from '@/diagnostics/snapshots/SentinelQueryDiagnosticsStore';
import { createHttpClient } from '@/infrastructure/http/createHttpClient';
import { RasterDemElevationProvider } from '@/infrastructure/elevation/RasterDemElevationProvider';
import { BasemapLandmarkGateway } from '@/infrastructure/geocoding/BasemapLandmarkGateway';
import { BasemapBorderLineGateway } from '@/infrastructure/map/BasemapBorderLineGateway';
import { BasemapGlacierGateway } from '@/infrastructure/map/BasemapGlacierGateway';
import { NominatimPlaceSearchGateway } from '@/infrastructure/geocoding/NominatimPlaceSearchGateway';
import { BrowserTrailRouter } from '@/infrastructure/routing/BrowserTrailRouter';
import { AppDatabase } from '@/infrastructure/persistence/AppDatabase';
import { BrowserStorageUsageReader } from '@/infrastructure/runtime/BrowserStorageUsageReader';
import { WebCryptoTrackContentHasher } from '@/infrastructure/runtime/WebCryptoTrackContentHasher';
import { EarthSearchSatelliteCatalogGateway } from '@/infrastructure/stac/EarthSearchSatelliteCatalogGateway';
import {
  findGoogleStreetViewPanorama,
  type StreetViewPanorama,
} from '@/infrastructure/streetView/googleStreetView';
import { OpenMeteoWeatherForecastGateway } from '@/infrastructure/weather/OpenMeteoWeatherForecastGateway';
import { loadOpenMeteoSpatialMetadata } from '@/infrastructure/weather/loadOpenMeteoSpatialMetadata';
import { MapViewportSnapshotStore } from '@/presentation/map/MapViewportSnapshotStore';
import { MapLibreLayerController } from '@/presentation/map/MapLibreLayerController';
import { MapLibreContourTileGenerator } from '@/presentation/map/ContourTileGenerator';
import { MapLibreSatelliteCogTileProvider } from '@/presentation/map/SatelliteCogTileProvider';
import { MapLibreTerrainShadowTileProvider } from '@/presentation/map/TerrainShadowTileProvider';
import { MapLibrePmtilesProtocol } from '@/presentation/map/PmtilesProtocol';
import { MapLibreStreetViewCoverageProtocol } from '@/presentation/map/StreetViewCoverageProtocol';
import { trackVideoRecorderJobId } from '@/presentation/map/trackVideoWindow';
import { createClient } from '@supabase/supabase-js';
import { SupabaseTrackShareService } from '@/infrastructure/supabase/SupabaseTrackShareService';
import { SupabaseUserDataService } from '@/infrastructure/user/SupabaseUserDataService';

/** The complete dependency bundle injected once at the React composition boundary. */
export interface RuntimeServices {
  readonly buildInfo: BuildInfo;
  /** State border lines from the basemap; null without a valid map configuration. */
  readonly borderLines: BasemapBorderLineGateway | null;
  readonly clock: Clock;
  readonly database: AppDatabase;
  readonly diagnostics: DiagnosticsService;
  readonly dispose: () => void;
  readonly trackContentHasher: TrackContentHasher;
  readonly trailRouter: TrailRouter | null;
  readonly idGenerator: IdGenerator;
  readonly logger: DiagnosticLogger;
  readonly elevationProvider: ElevationProvider | null;
  /** The nearest Google panorama; null when none is in range. */
  readonly findStreetViewPanorama: (
    coordinate: { readonly longitude: number; readonly latitude: number },
    signal: AbortSignal,
  ) => Promise<StreetViewPanorama | null>;
  /** The same DEM as `elevationProvider`, loaded for CPU sunlight marches. */
  readonly terrainSampler: TerrainSamplerSource | null;
  readonly pointWeatherForecast: GetPointWeatherForecast;
  readonly glaciers: GlacierGateway | null;
  readonly snowForcing: SnowForcingGateway;
  readonly snowGrid: SnowGridGateway;
  readonly geocodingProviderConfiguration: GeocodingProviderConfigurationResult;
  readonly mapProviderConfiguration: MapProviderConfigurationResult;
  readonly mapCameraRepository: MapCameraRepository;
  readonly mapDiagnostics: MapDiagnosticsSnapshotStore;
  readonly mapViewport: MapViewportSnapshotStore;
  readonly mapLayers: MapLibreLayerController | null;
  readonly savedMarkers: SavedMarkerRepository;
  readonly satelliteCatalogGateway: SatelliteCatalogGateway | null;
  readonly searchSatelliteMosaic: SearchSatelliteMosaic | null;
  readonly searchSatelliteScenes: SearchSatelliteScenes | null;
  readonly searchPlaces: SearchPlaces | null;
  readonly sentinelQueryDiagnostics: SentinelQueryDiagnosticsStore;
  readonly storageUsage: StorageUsageReader;
  readonly supabaseConfiguration: SupabaseConfigurationResult;
  readonly trackShares: TrackShareService | null;
  readonly userData: UserDataService;
  /** Place lookups for imported-track names; null without valid map and geocoding configuration. */
  readonly trackNamingPlaces: TrackNamingPlaces | null;
}

/**
 * Constructs browser adapters, validates public configuration, and wires cross-cutting
 * diagnostics. Feature modules consume this bundle but must not construct replacements.
 */
export function createRuntimeServices(): RuntimeServices {
  const clock: Clock = {
    now: () => new Date(),
    monotonicNow: () => performance.now(),
  };
  const idGenerator: IdGenerator = { generate: () => crypto.randomUUID() };
  const developerFlag = new URLSearchParams(globalThis.location.search).get(
    'developer',
  );
  // The track video recorder window shares this origin's storage: it must neither sign
  // in and sync nor write the main window's layer choices.
  const trackVideoRecorder =
    trackVideoRecorderJobId(globalThis.location.search) !== null;
  const logger = new BoundedDiagnosticLogger(
    clock,
    idGenerator,
    200,
    buildInfo.mode !== 'production' || developerFlag === '1',
  );
  const database = new AppDatabase(logger);
  const trackContentHasher = new WebCryptoTrackContentHasher();
  const supabaseConfiguration = loadSupabaseConfiguration(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  );
  const supabase =
    supabaseConfiguration.status === 'configured' && !trackVideoRecorder
      ? createClient(
          supabaseConfiguration.value.url,
          supabaseConfiguration.value.publishableKey,
          {
            auth: {
              autoRefreshToken: true,
              detectSessionInUrl: true,
              persistSession: true,
            },
          },
        )
      : null;
  const userData =
    supabase === null
      ? createUnconfiguredUserDataService()
      : new SupabaseUserDataService(supabase, database);
  const trackShares =
    supabaseConfiguration.status === 'configured' && supabase !== null
      ? new SupabaseTrackShareService(
          supabase,
          supabaseConfiguration.value.url,
          supabaseConfiguration.value.publishableKey,
        )
      : null;
  const storageUsage = new BrowserStorageUsageReader();
  const mapProviderConfiguration = loadMapProviderConfiguration(
    import.meta.env.VITE_MAP_PROVIDER_CONFIGURATION,
    new URL(import.meta.env.BASE_URL, globalThis.location.origin).toString(),
    { useLocalSkiRuns: import.meta.env.DEV },
  );
  if (mapProviderConfiguration.status === 'valid') {
    const summary = summarizeMapProviderConfiguration(mapProviderConfiguration.value);
    logger.log({
      level: 'info',
      name: 'map.configuration.validated',
      data: {
        vectorId: summary.vectorId,
        vectorOrigin: summary.vectorOrigin,
        detailVectorId: summary.detailVectorId,
        detailVectorOrigin: summary.detailVectorOrigin,
        terrainId: summary.terrainId,
        terrainOrigin: summary.terrainOrigin,
        satelliteId: summary.satelliteId,
        satelliteOrigin: summary.satelliteOrigin,
        satelliteRendererId: summary.satelliteRendererId,
        satelliteRendererOrigin: summary.satelliteRendererOrigin,
        skiRunsId: summary.skiRunsId,
        skiRunsOrigin: summary.skiRunsOrigin,
      },
    });
  } else {
    logger.log({
      level: 'error',
      name: 'map.configuration.invalid',
      message: mapProviderConfiguration.message,
    });
  }
  const mapDiagnostics = new MapDiagnosticsSnapshotStore();
  const mapViewport = new MapViewportSnapshotStore();
  const sentinelQueryDiagnostics = new SentinelQueryDiagnosticsStore(clock);
  const httpClient = createHttpClient(logger, clock, idGenerator);
  const contourTiles =
    mapProviderConfiguration.status === 'valid'
      ? new MapLibreContourTileGenerator(
          mapProviderConfiguration.value.terrain,
          mapProviderConfiguration.value.policy.requestTimeoutMs,
          logger,
        )
      : null;
  const sunShadowTiles =
    mapProviderConfiguration.status === 'valid'
      ? new MapLibreTerrainShadowTileProvider(mapProviderConfiguration.value.terrain)
      : null;
  const satelliteCogTiles =
    mapProviderConfiguration.status === 'valid'
      ? new MapLibreSatelliteCogTileProvider()
      : null;
  // Registered before any map exists: every hiking style references both archives.
  const pmtilesProtocol =
    mapProviderConfiguration.status === 'valid'
      ? new MapLibrePmtilesProtocol(
          [
            mapProviderConfiguration.value.pointFeatures,
            mapProviderConfiguration.value.skiRuns,
          ],
          httpClient,
          mapProviderConfiguration.value.policy.requestTimeoutMs,
        )
      : null;
  const streetViewCoverageProtocol = new MapLibreStreetViewCoverageProtocol();
  const mapLayers =
    mapProviderConfiguration.status === 'valid' &&
    contourTiles !== null &&
    sunShadowTiles !== null &&
    satelliteCogTiles !== null
      ? new MapLibreLayerController(
          mapProviderConfiguration.value.satellite.renderer,
          mapProviderConfiguration.value.terrain,
          contourTiles,
          sunShadowTiles,
          satelliteCogTiles,
          logger,
          idGenerator,
          sentinelQueryDiagnostics,
          trackVideoRecorder
            ? {
                // The recorder window shows the stored choices and never writes them.
                loadMapLayerPreferences: () => database.loadMapLayerPreferences(),
                saveMapLayerPreferences: () => Promise.resolve(),
              }
            : database,
          {
            model: weatherProviderConfiguration.map.model,
            metadataUrl: weatherProviderConfiguration.map.metadataUrl,
            loadMetadata: (signal) =>
              loadOpenMeteoSpatialMetadata(
                httpClient,
                weatherProviderConfiguration.map.metadataUrl,
                weatherProviderConfiguration.requestTimeoutMs,
                signal,
              ),
          },
        )
      : null;
  const trailRouter =
    mapProviderConfiguration.status === 'valid'
      ? new BrowserTrailRouter({
          tileJsonUrl: mapProviderConfiguration.value.detailVector.tileJsonUrl,
          transportationSourceLayer:
            mapProviderConfiguration.value.detailVector.sourceLayers.streets,
          requestTimeoutMs: mapProviderConfiguration.value.policy.requestTimeoutMs,
          terrain: {
            tileUrl: mapProviderConfiguration.value.terrain.tileUrl,
            encoding: mapProviderConfiguration.value.terrain.encoding,
            tileSize: mapProviderConfiguration.value.terrain.tileSize,
            maxZoom: mapProviderConfiguration.value.terrain.maxZoom,
          },
        })
      : null;
  const elevationProvider =
    mapProviderConfiguration.status === 'valid'
      ? new RasterDemElevationProvider(
          httpClient,
          mapProviderConfiguration.value.terrain,
          idGenerator,
        )
      : null;
  const weatherForecastGateway = new OpenMeteoWeatherForecastGateway(
    httpClient,
    weatherProviderConfiguration,
    clock,
    idGenerator,
  );
  const glaciers =
    mapProviderConfiguration.status === 'valid'
      ? new BasemapGlacierGateway(
          httpClient,
          mapProviderConfiguration.value.vector.tileJsonUrl,
          mapProviderConfiguration.value.vector.sourceLayers.landcover,
          mapProviderConfiguration.value.policy.requestTimeoutMs,
          idGenerator,
        )
      : null;
  const pointWeatherForecast = new GetPointWeatherForecast(
    weatherForecastGateway,
    weatherForecastGateway,
    elevationProvider,
    logger,
    idGenerator,
    clock,
    glaciers,
    weatherForecastGateway,
  );
  const geocodingConfiguration = loadGeocodingProviderConfiguration(
    import.meta.env.VITE_GEOCODING_PROVIDER_CONFIGURATION,
  );
  // One gateway instance keeps search, reverse, and Overpass on a shared request pace.
  const placeGateway =
    geocodingConfiguration.status === 'valid'
      ? new NominatimPlaceSearchGateway(
          httpClient,
          geocodingConfiguration.value,
          idGenerator,
        )
      : null;
  const searchPlaces =
    placeGateway === null
      ? null
      : new SearchPlaces(placeGateway, logger, idGenerator, clock);
  if (searchPlaces === null) {
    logger.log({ level: 'warn', name: 'place-search.configuration.invalid' });
  }
  const basemapLandmarks =
    mapProviderConfiguration.status === 'valid'
      ? new BasemapLandmarkGateway(
          httpClient,
          mapProviderConfiguration.value.vector.tileJsonUrl,
          mapProviderConfiguration.value.vector.sourceLayers,
          mapProviderConfiguration.value.policy.requestTimeoutMs,
          idGenerator,
        )
      : null;
  const borderLines =
    mapProviderConfiguration.status === 'valid'
      ? new BasemapBorderLineGateway(
          httpClient,
          mapProviderConfiguration.value.vector.tileJsonUrl,
          mapProviderConfiguration.value.vector.sourceLayers.boundaries,
          mapProviderConfiguration.value.policy.requestTimeoutMs,
          idGenerator,
        )
      : null;
  const trackNamingPlaces: TrackNamingPlaces | null =
    placeGateway === null || basemapLandmarks === null
      ? null
      : {
          reverseSettlement: (coordinate, signal) =>
            placeGateway.reverseSettlement(coordinate, signal),
          nearby: (coordinate, signal) => basemapLandmarks.nearby(coordinate, signal),
          nearbySupplement: (coordinate, signal) =>
            placeGateway.nearbySupplement(coordinate, signal),
        };
  const satelliteCatalogGateway =
    mapProviderConfiguration.status === 'valid'
      ? new EarthSearchSatelliteCatalogGateway(
          httpClient,
          mapProviderConfiguration.value.satellite,
          mapProviderConfiguration.value.policy.requestTimeoutMs,
          sentinelQueryDiagnostics,
          logger,
          clock,
        )
      : null;
  const searchSatelliteScenes =
    satelliteCatalogGateway === null
      ? null
      : new SearchSatelliteScenes(
          satelliteCatalogGateway,
          sentinelQueryDiagnostics,
          logger,
          idGenerator,
          clock,
        );
  const searchSatelliteMosaic =
    searchSatelliteScenes === null
      ? null
      : new SearchSatelliteMosaic(searchSatelliteScenes);
  const healthChecks = new HealthCheckService(
    clock,
    database,
    logger,
    mapDiagnostics,
    httpClient,
  );
  const diagnostics = new DiagnosticsService(
    buildInfo,
    logger,
    healthChecks,
    mapDiagnostics,
  );
  logger.log({
    level: 'info',
    name: 'app.bootstrap.services-created',
    data: {
      appVersion: buildInfo.appVersion,
      buildMode: buildInfo.mode,
      commit: buildInfo.commit,
    },
  });

  return {
    borderLines,
    buildInfo,
    clock,
    database,
    diagnostics,
    dispose: () => {
      trailRouter?.dispose();
      mapLayers?.dispose();
      pmtilesProtocol?.dispose();
      streetViewCoverageProtocol.dispose();
      userData.dispose();
      database.close();
    },
    trackContentHasher,
    trailRouter,
    idGenerator,
    logger,
    elevationProvider,
    findStreetViewPanorama: (coordinate, signal) =>
      findGoogleStreetViewPanorama(httpClient, coordinate, signal),
    terrainSampler: elevationProvider,
    pointWeatherForecast,
    glaciers,
    snowForcing: weatherForecastGateway,
    snowGrid: weatherForecastGateway,
    geocodingProviderConfiguration: geocodingConfiguration,
    mapCameraRepository: database,
    mapDiagnostics,
    mapViewport,
    mapLayers,
    mapProviderConfiguration,
    satelliteCatalogGateway,
    searchSatelliteMosaic,
    searchSatelliteScenes,
    searchPlaces,
    savedMarkers: database,
    sentinelQueryDiagnostics,
    storageUsage,
    supabaseConfiguration,
    trackShares,
    trackNamingPlaces,
    userData,
  };
}
