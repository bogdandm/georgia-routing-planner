import type { I18n, MessageDescriptor } from '@lingui/core';
import { msg, select } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import AcUnitOutlinedIcon from '@mui/icons-material/AcUnitOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import DeleteForeverOutlinedIcon from '@mui/icons-material/DeleteForeverOutlined';
import EditIcon from '@mui/icons-material/Edit';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PaletteIcon from '@mui/icons-material/Palette';
import SortIcon from '@mui/icons-material/Sort';
import WaterDropOutlinedIcon from '@mui/icons-material/WaterDropOutlined';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  ClickAwayListener,
  IconButton,
  List,
  ListItemButton,
  Menu,
  MenuItem,
  Paper,
  Snackbar,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { useStore } from 'zustand';

import { geodesicDistanceKm } from '@/application/map/expandPlaceSearchBounds';
import {
  defaultWeatherIntervalPreferences,
  orderMarkerWeatherWeekdays,
  selectMarkerWeatherForecast,
  weekdayForLocalDate,
  type MarkerWeatherForecast,
  type MarkerWeatherForecastPeriod,
  type MarkerWeatherPeriodSelection,
  type MarkerWeatherWeekday,
  type WeatherIntervalPreferences,
} from '@/application/weather/MarkerWeatherForecast';
import type { PointWeatherForecast } from '@/application/weather/GetPointWeatherForecast';
import { PointWeatherForecastError } from '@/application/ports/WeatherForecastGateway';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import {
  MarkerNameError,
  SAVED_MARKER_SCHEMA_VERSION,
  normalizeMarkerName,
  type MarkerIconKey,
  type MarkerSort,
  type NormalizedMarkerName,
  type SavedMarker,
} from '@/domain/markers/savedMarker';
import {
  consumeMarkerCreationCommand,
  mapInteractionStore,
  requestMapNavigation,
  requestWeatherForecast,
} from '@/presentation/map/mapInteractionStore';
import type { MapCoordinate } from '@/presentation/map/mapTypes';
import {
  markerColorFor,
  markerColorOrder,
  markerIconFor,
  markerIconOrder,
} from '@/presentation/markers/markerCatalog';
import { PinheadIcon } from '@/presentation/markers/PinheadIcon';
import { MarkerWeatherSettingsDialog } from '@/presentation/markers/MarkerWeatherSettingsDialog';
import { createMarkerWeatherDateLabels } from '@/presentation/markers/markerWeatherDateLabels';
import {
  MarkerEditorDialog,
  markerNameProblemMessages,
  type MarkerAppearance,
} from '@/presentation/markers/MarkerEditorDialog';
import { useUiStore } from '@/presentation/shell/uiStore';
import { workspaceHashForTab } from '@/presentation/shell/workspaceTabLocation';
import { FloatingHourlyForecastPanel } from '@/presentation/weather/HourlyForecastTable';
import { MonochromeWeatherPeriodIcon } from '@/presentation/weather/WeatherConditionIcon';
import { useWeatherRetryOnResume } from '@/presentation/weather/useWeatherRetryOnResume';
import {
  formatWeatherMillimetres,
  formatWeatherSnowDepthCentimetres,
  formatWeatherTemperatureRange,
  hasVisibleWeatherSnowDepth,
} from '@/presentation/weather/weatherFormatters';

type MarkerLoadState = 'loading' | 'ready' | 'failed';

type MarkerEditorDraft =
  | {
      readonly mode: 'create';
      readonly coordinate: MapCoordinate;
      readonly initialName: string;
    }
  | { readonly mode: 'appearance'; readonly marker: SavedMarker };

export type MarkerWeatherForecastState =
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready';
      readonly forecast: PointWeatherForecast;
      readonly selection: MarkerWeatherForecast;
    }
  | {
      readonly status: 'error';
      readonly code: PointWeatherForecastError['code'];
    };

interface MarkerHourlyForecastRequest {
  readonly markerId: string;
  readonly anchorElement: HTMLElement;
  readonly triggerElement: HTMLElement;
  readonly startTime: string;
  readonly date: string;
  readonly periodKind: MarkerWeatherPeriodSelection['kind'];
}

const markerWeatherRequestConcurrency = 4;
const markerWeatherCellWidth = 80;
const markerWeatherCellHeight = 92;
const markerWeatherPhoneCellWidth = 72;

interface MarkersWorkspaceValue {
  readonly markers: readonly SavedMarker[];
  readonly sortedMarkers: readonly SavedMarker[];
  readonly loadState: MarkerLoadState;
  readonly mapCenter: MapCoordinate | null;
  readonly retryLoad: () => Promise<void>;
  readonly openAppearanceEditor: (marker: SavedMarker) => void;
  readonly renameMarker: (marker: SavedMarker, name: string) => Promise<void>;
  readonly deleteMarker: (marker: SavedMarker) => Promise<void>;
  readonly weatherPreferences: WeatherIntervalPreferences;
  readonly weatherPreferencesReady: boolean;
  readonly weatherByMarkerId: ReadonlyMap<string, MarkerWeatherForecastState>;
  /** Selected weekdays in the date order of the forecast columns. */
  readonly weatherWeekdays: readonly MarkerWeatherWeekday[];
  readonly openWeatherSettings: () => void;
  readonly openWeatherPreview: (
    markerId: string,
    date: string,
    triggerElement: HTMLElement,
  ) => void;
  /** Marker whose floating forecast is open; its map card anchors the panel. */
  readonly weatherPreviewMarkerId: string | null;
  /** Reloads every marker forecast. */
  readonly refreshWeather: () => void;
}

const MarkersWorkspaceContext = createContext<MarkersWorkspaceValue | null>(null);

/* eslint-disable lingui/no-unlocalized-strings -- BCP 47 locale tokens keep ordering deterministic. */
function compareMarkerNames(left: SavedMarker, right: SavedMarker): number {
  const byName = left.normalizedName.localeCompare(right.normalizedName, 'en');
  return byName === 0 ? left.id.localeCompare(right.id, 'en') : byName;
}

function sortMarkers(
  markers: readonly SavedMarker[],
  sort: MarkerSort,
  mapCenter: MapCoordinate | null,
): readonly SavedMarker[] {
  if (sort === 'created' || (sort === 'distance' && mapCenter === null)) {
    return [...markers].sort((left, right) => {
      const byCreatedAt = right.createdAt.localeCompare(left.createdAt, 'en');
      return byCreatedAt === 0 ? left.id.localeCompare(right.id, 'en') : byCreatedAt;
    });
  }
  if (sort === 'name') {
    return [...markers].sort((left, right) => {
      const byName = left.normalizedName.localeCompare(right.normalizedName, 'en');
      if (byName !== 0) return byName;
      const byCreatedAt = right.createdAt.localeCompare(left.createdAt, 'en');
      return byCreatedAt === 0 ? left.id.localeCompare(right.id, 'en') : byCreatedAt;
    });
  }
  if (sort === 'color') {
    return [...markers].sort((left, right) => {
      const byColor =
        markerColorOrder[left.colorKey] - markerColorOrder[right.colorKey];
      return byColor === 0 ? compareMarkerNames(left, right) : byColor;
    });
  }

  const distanceByMarker = new Map<SavedMarker, number>();
  if (mapCenter !== null) {
    for (const marker of markers) {
      distanceByMarker.set(
        marker,
        geodesicDistanceKm(
          mapCenter.latitude,
          mapCenter.longitude,
          marker.coordinate[1],
          marker.coordinate[0],
        ),
      );
    }
  }
  if (sort === 'icon') {
    return [...markers].sort((left, right) => {
      const byIcon = markerIconOrder[left.iconKey] - markerIconOrder[right.iconKey];
      if (byIcon !== 0) return byIcon;
      const byDistance =
        (distanceByMarker.get(left) ?? 0) - (distanceByMarker.get(right) ?? 0);
      return byDistance === 0 ? compareMarkerNames(left, right) : byDistance;
    });
  }
  if (mapCenter === null) return [...markers];
  return [...markers].sort((left, right) => {
    const byDistance =
      (distanceByMarker.get(left) ?? 0) - (distanceByMarker.get(right) ?? 0);
    return byDistance === 0 ? compareMarkerNames(left, right) : byDistance;
  });
}
/* eslint-enable lingui/no-unlocalized-strings */

/* eslint-disable lingui/no-unlocalized-strings -- Open-Meteo local ISO time tokens. */
function markerWeatherPreviewStartTime(
  forecast: PointWeatherForecast,
  selected: MarkerWeatherForecastPeriod,
  preferences: WeatherIntervalPreferences,
): string {
  if (preferences.period.kind === 'day') return `${selected.date}T00:00`;
  if (preferences.period.kind === 'custom') {
    return `${selected.date}T${String(preferences.period.startHour).padStart(2, '0')}:00`;
  }
  let foundDaylight = false;
  const nightIndex = forecast.hourly.findIndex((hour) => {
    if (!hour.time.startsWith(`${selected.date}T`)) return false;
    if (hour.isDay) {
      foundDaylight = true;
      return false;
    }
    return foundDaylight;
  });
  const startHour = forecast.hourly[Math.max(0, nightIndex - 6)];
  if (nightIndex < 0 || startHour === undefined) {
    throw new RangeError(`Forecast period ${selected.date} has no hourly boundary.`);
  }
  return startHour.time;
}
/* eslint-enable lingui/no-unlocalized-strings */

// eslint-disable-next-line react-refresh/only-export-components
export function useOptionalMarkersWorkspace(): MarkersWorkspaceValue | null {
  return use(MarkersWorkspaceContext);
}

// eslint-disable-next-line react-refresh/only-export-components
export function useMarkersWorkspace(): MarkersWorkspaceValue {
  const value = useOptionalMarkersWorkspace();
  if (value === null) throw new Error('Markers workspace is unavailable.');
  return value;
}

function markerWeatherCacheKey(marker: SavedMarker, preferenceKey: string): string {
  return [
    marker.id,
    marker.coordinate[0],
    marker.coordinate[1],
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Cache key token.
    marker.elevationMeters ?? 'unresolved',
    preferenceKey,
  ].join(':');
}

export function MarkersWorkspaceProvider({ children }: PropsWithChildren) {
  const {
    clock,
    database,
    idGenerator,
    logger,
    mapLayers,
    mapViewport,
    pointWeatherForecast,
    savedMarkers,
    userData,
  } = useRuntimeServices();
  const { i18n, t } = useLingui();
  const activeTab = useUiStore((state) => state.activeTab);
  const markerSort = useUiStore((state) => state.markerSort);
  const setActiveTab = useUiStore((state) => state.setActiveTab);
  const setMobileWorkspaceOpen = useUiStore((state) => state.setMobileWorkspaceOpen);
  const setNavigationCollapsed = useUiStore((state) => state.setNavigationCollapsed);
  const markerCreationCommand = useStore(
    mapInteractionStore,
    (state) => state.markerCreationCommand,
  );
  // The markers panel (distance labels and center-based sorts) is the only camera
  // consumer and is hidden on other tabs, so camera moves elsewhere must not re-render.
  const subscribeViewport = useCallback(
    (listener: () => void) => mapViewport.subscribe(listener),
    [mapViewport],
  );
  const getMapCenterSnapshot = useCallback(
    () =>
      activeTab === 'markers'
        ? (mapViewport.getViewportSnapshot()?.center ?? null)
        : null,
    [activeTab, mapViewport],
  );
  const mapCenter = useSyncExternalStore(
    subscribeViewport,
    getMapCenterSnapshot,
    getMapCenterSnapshot,
  );
  const [markers, setMarkers] = useState<readonly SavedMarker[]>([]);
  const [recentIconKeys, setRecentIconKeys] = useState<readonly MarkerIconKey[]>([]);
  // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
  const [loadState, setLoadState] = useState<MarkerLoadState>('loading');
  const [editorDraft, setEditorDraft] = useState<MarkerEditorDraft | null>(null);
  const [weatherPreferences, setWeatherPreferences] =
    useState<WeatherIntervalPreferences>(defaultWeatherIntervalPreferences);
  const [weatherPreferencesReady, setWeatherPreferencesReady] = useState(false);
  const [weatherLoadingEnabled, setWeatherLoadingEnabled] = useState(
    activeTab === 'markers',
  );
  const [weatherByMarkerId, setWeatherByMarkerId] = useState<
    ReadonlyMap<string, MarkerWeatherForecastState>
  >(new Map());
  const [weatherSettingsOpen, setWeatherSettingsOpen] = useState(false);
  const [weatherPreview, setWeatherPreview] =
    useState<MarkerHourlyForecastRequest | null>(null);
  const weatherCache = useRef(new Map<string, MarkerWeatherForecastState>());
  const [weatherReloadRevision, setWeatherReloadRevision] = useState(0);

  const loadMarkers = useCallback(async () => {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
    setLoadState('loading');
    try {
      const [loaded, loadedRecentIconKeys] = await Promise.all([
        savedMarkers.listSavedMarkers(),
        database.loadRecentMarkerIconKeys().catch(() => {
          logger.log({
            level: 'warn',
            name: 'storage.marker-recent-icons.load-failed',
          });
          return [] as readonly MarkerIconKey[];
        }),
      ]);
      setMarkers(loaded);
      setRecentIconKeys(loadedRecentIconKeys);
      // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
      setLoadState('ready');
    } catch {
      // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
      setLoadState('failed');
    }
  }, [database, logger, savedMarkers]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadMarkers();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [loadMarkers]);

  useEffect(() => {
    let active = true;
    void database
      .loadWeatherIntervalPreferences()
      .then((preferences) => {
        if (active) setWeatherPreferences(preferences);
      })
      .catch(() => {
        logger.log({
          level: 'warn',
          name: 'storage.marker-weather-preferences.load-failed',
        });
      })
      .finally(() => {
        if (active) setWeatherPreferencesReady(true);
      });
    return () => {
      active = false;
    };
  }, [database, logger]);

  useEffect(() => {
    if (activeTab !== 'markers' || weatherLoadingEnabled) return undefined;
    const timer = window.setTimeout(() => {
      setWeatherLoadingEnabled(true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeTab, weatherLoadingEnabled]);

  useEffect(() => {
    if (
      !weatherLoadingEnabled ||
      loadState !== 'ready' ||
      !weatherPreferencesReady ||
      weatherPreferences.weekdays.length === 0
    ) {
      return undefined;
    }

    const controller = new AbortController();
    const preferenceKey = JSON.stringify(weatherPreferences);
    const pending: {
      readonly marker: SavedMarker;
      readonly cacheKey: string;
    }[] = [];
    const initialStates = new Map<string, MarkerWeatherForecastState>();
    for (const marker of markers) {
      const cacheKey = markerWeatherCacheKey(marker, preferenceKey);
      const cached = weatherCache.current.get(cacheKey);
      if (cached === undefined) {
        initialStates.set(marker.id, { status: 'loading' });
        pending.push({ marker, cacheKey });
      } else {
        initialStates.set(marker.id, cached);
      }
    }

    let nextIndex = 0;
    const elevatedMarkers = new Map<string, SavedMarker>();
    const loadNext = async (): Promise<void> => {
      while (nextIndex < pending.length) {
        const entry = pending[nextIndex];
        nextIndex += 1;
        if (entry === undefined) return;
        const coordinate = {
          longitude: entry.marker.coordinate[0],
          latitude: entry.marker.coordinate[1],
        };
        const request =
          entry.marker.elevationMeters === null
            ? { coordinate }
            : { coordinate, elevationMeters: entry.marker.elevationMeters };
        try {
          const forecast = await pointWeatherForecast.execute(
            request,
            controller.signal,
          );
          controller.signal.throwIfAborted();
          const selection = selectMarkerWeatherForecast(forecast, weatherPreferences);
          if (selection === null) return;
          const readyState: MarkerWeatherForecastState = {
            status: 'ready',
            forecast,
            selection,
          };
          weatherCache.current.set(entry.cacheKey, readyState);
          setWeatherByMarkerId((current) => {
            const next = new Map(current);
            next.set(entry.marker.id, readyState);
            return next;
          });

          if (entry.marker.elevationMeters === null) {
            try {
              const updated = await savedMarkers.saveSavedMarkerElevation(
                entry.marker.id,
                forecast.elevationMeters,
              );
              weatherCache.current.set(
                markerWeatherCacheKey(updated, preferenceKey),
                readyState,
              );
              elevatedMarkers.set(updated.id, updated);
            } catch {
              logger.log({
                level: 'warn',
                name: 'storage.saved-marker-elevation.save-failed',
              });
            }
          }
        } catch (error) {
          if (controller.signal.aborted) return;
          const failedState: MarkerWeatherForecastState = {
            status: 'error',
            code:
              error instanceof PointWeatherForecastError
                ? error.code
                : 'provider-unavailable',
          };
          setWeatherByMarkerId((current) => {
            const next = new Map(current);
            next.set(entry.marker.id, failedState);
            return next;
          });
        }
      }
    };
    const startTimer = window.setTimeout(() => {
      setWeatherByMarkerId(initialStates);
      const workerCount = Math.min(markerWeatherRequestConcurrency, pending.length);
      const workers = Array.from({ length: workerCount }, () => loadNext());
      void Promise.all(workers).then(() => {
        if (controller.signal.aborted || elevatedMarkers.size === 0) return;
        setMarkers((current) =>
          current.map((marker) => elevatedMarkers.get(marker.id) ?? marker),
        );
        for (const markerId of elevatedMarkers.keys()) {
          void userData.markerChanged(markerId);
        }
      });
    }, 0);
    return () => {
      window.clearTimeout(startTimer);
      controller.abort();
    };
  }, [
    weatherLoadingEnabled,
    loadState,
    logger,
    markers,
    pointWeatherForecast,
    savedMarkers,
    userData,
    weatherPreferences,
    weatherPreferencesReady,
    weatherReloadRevision,
  ]);

  useEffect(
    () => userData.subscribeMarkersChanged(() => void loadMarkers()),
    [loadMarkers, userData],
  );

  useEffect(() => {
    if (
      markerCreationCommand?.target.kind !== 'saved-marker' ||
      loadState !== 'ready'
    ) {
      return;
    }
    const command = markerCreationCommand;
    const timer = window.setTimeout(() => {
      consumeMarkerCreationCommand(command.id);
      setEditorDraft({
        mode: 'create',
        coordinate: { ...command.coordinate },
        initialName: command.suggestedName ?? '',
      });
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [loadState, markerCreationCommand]);

  // Weather cards replace forecast-ready pins only while the markers panel shows them;
  // rail switches and forecasts must not resend the layer otherwise.
  const weatherReplacingPins =
    activeTab === 'markers' && weatherPreferences.showOnMap ? weatherByMarkerId : null;
  useEffect(() => {
    if (loadState !== 'ready') return;
    const layerMarkers =
      weatherReplacingPins === null
        ? markers
        : markers.filter(
            (marker) => weatherReplacingPins.get(marker.id)?.status !== 'ready',
          );
    mapLayers?.setSavedMarkers(layerMarkers);
  }, [loadState, mapLayers, markers, weatherReplacingPins]);

  useEffect(() => {
    return () => {
      mapLayers?.setSavedMarkers([]);
    };
  }, [mapLayers]);

  const rememberMarkerIcon = useCallback(
    async (iconKey: MarkerIconKey) => {
      const nextIconKeys = [
        iconKey,
        ...recentIconKeys.filter((candidate) => candidate !== iconKey),
      ].slice(0, 21);
      setRecentIconKeys(nextIconKeys);
      try {
        await database.saveRecentMarkerIconKeys(nextIconKeys);
      } catch {
        logger.log({
          level: 'warn',
          name: 'storage.marker-recent-icons.save-failed',
        });
      }
    },
    [database, logger, recentIconKeys],
  );

  const createMarker = useCallback(
    async (name: NormalizedMarkerName, appearance: MarkerAppearance) => {
      const draft = editorDraft;
      if (draft?.mode !== 'create')
        throw new Error('The marker creation draft is unavailable.');
      const timestamp = clock.now().toISOString();
      const marker: SavedMarker = {
        schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
        id: idGenerator.generate(),
        name: name.name,
        normalizedName: name.normalizedName,
        coordinate: [draft.coordinate.longitude, draft.coordinate.latitude],
        elevationMeters: null,
        iconKey: appearance.iconKey,
        colorKey: appearance.colorKey,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      await savedMarkers.saveSavedMarker(marker);
      setMarkers((current) => [...current, marker]);
      await rememberMarkerIcon(marker.iconKey);
      setEditorDraft(null);
      void userData.markerChanged(marker.id);
    },
    [clock, editorDraft, idGenerator, rememberMarkerIcon, savedMarkers, userData],
  );

  const saveAppearance = useCallback(
    async (appearance: MarkerAppearance) => {
      const draft = editorDraft;
      if (draft?.mode !== 'appearance') {
        throw new Error('The marker appearance draft is unavailable.');
      }
      const updated = await savedMarkers.updateSavedMarker(draft.marker.id, {
        name: draft.marker.name,
        normalizedName: draft.marker.normalizedName,
        iconKey: appearance.iconKey,
        colorKey: appearance.colorKey,
        updatedAt: clock.now().toISOString(),
      });
      setMarkers((current) =>
        current.map((marker) => (marker.id === updated.id ? updated : marker)),
      );
      await rememberMarkerIcon(updated.iconKey);
      setEditorDraft(null);
      void userData.markerChanged(updated.id);
    },
    [clock, editorDraft, rememberMarkerIcon, savedMarkers, userData],
  );

  const renameMarker = useCallback(
    async (marker: SavedMarker, name: string) => {
      const normalized = normalizeMarkerName(name);
      const updated = await savedMarkers.updateSavedMarker(marker.id, {
        name: normalized.name,
        normalizedName: normalized.normalizedName,
        iconKey: marker.iconKey,
        colorKey: marker.colorKey,
        updatedAt: clock.now().toISOString(),
      });
      setMarkers((current) =>
        current.map((currentMarker) =>
          currentMarker.id === updated.id ? updated : currentMarker,
        ),
      );
      void userData.markerChanged(updated.id);
    },
    [clock, savedMarkers, userData],
  );

  const deleteMarker = useCallback(
    async (marker: SavedMarker) => {
      await savedMarkers.deleteSavedMarker(marker.id);
      setMarkers((current) =>
        current.filter((currentMarker) => currentMarker.id !== marker.id),
      );
      void userData.markerDeleted(marker.id);
    },
    [savedMarkers, userData],
  );

  const saveWeatherPreferences = useCallback(
    async (preferences: WeatherIntervalPreferences) => {
      await database.saveWeatherIntervalPreferences(preferences);
      weatherCache.current.clear();
      const nextWeather = new Map<string, MarkerWeatherForecastState>();
      if (preferences.weekdays.length > 0) {
        for (const marker of markers) {
          nextWeather.set(marker.id, { status: 'loading' });
        }
      }
      setWeatherByMarkerId(nextWeather);
      setWeatherPreferences({
        ...preferences,
        weekdays: [...preferences.weekdays],
        period: { ...preferences.period },
      });
    },
    [database, markers],
  );

  // Failed forecasts are never cached, so a new revision re-requests only them; refresh
  // clears the cache first to re-request every marker.
  const refreshWeather = useCallback(() => {
    weatherCache.current.clear();
    setWeatherReloadRevision((revision) => revision + 1);
  }, []);
  useWeatherRetryOnResume(
    [...weatherByMarkerId.values()].some((weather) => weather.status === 'error'),
    () => {
      setWeatherReloadRevision((revision) => revision + 1);
    },
  );
  const todayWeekday = clock.now().getDay();
  const weatherWeekdays = useMemo(() => {
    // Columns follow the forecast-local calendar, so a loaded forecast fixes the order;
    // the browser's weekday orders the labels only until then.
    for (const weather of weatherByMarkerId.values()) {
      if (weather.status === 'ready') {
        return weather.selection.periods.map((period) =>
          weekdayForLocalDate(period.date),
        );
      }
    }
    return orderMarkerWeatherWeekdays(weatherPreferences.weekdays, todayWeekday);
  }, [todayWeekday, weatherByMarkerId, weatherPreferences.weekdays]);

  const openWeatherPreview = useCallback(
    (markerId: string, date: string, triggerElement: HTMLElement) => {
      const weather = weatherByMarkerId.get(markerId);
      if (weather?.status !== 'ready') return;
      const selected = weather.selection.periods.find((period) => period.date === date);
      if (selected === undefined) return;
      setWeatherPreview({
        markerId,
        anchorElement:
          // eslint-disable-next-line lingui/no-unlocalized-strings -- DOM selector.
          triggerElement.closest<HTMLElement>('[data-marker-weather-anchor]') ??
          triggerElement,
        triggerElement,
        startTime: markerWeatherPreviewStartTime(
          weather.forecast,
          selected,
          weatherPreferences,
        ),
        date: selected.date,
        periodKind: weatherPreferences.period.kind,
      });
    },
    [weatherByMarkerId, weatherPreferences],
  );

  const openMarkerInWeather = useCallback(
    (marker: SavedMarker) => {
      const weather = weatherByMarkerId.get(marker.id);
      const elevationMeters =
        marker.elevationMeters ??
        (weather?.status === 'ready' ? weather.forecast.elevationMeters : undefined);
      requestWeatherForecast(
        {
          longitude: marker.coordinate[0],
          latitude: marker.coordinate[1],
        },
        marker.name,
        elevationMeters,
      );
      setActiveTab('weather');
      setMobileWorkspaceOpen(true);
      setNavigationCollapsed(false);
      const nextUrl = new URL(window.location.href);
      nextUrl.hash = workspaceHashForTab('weather');
      window.history.pushState(window.history.state, '', nextUrl);
      setWeatherPreview(null);
    },
    [setActiveTab, setMobileWorkspaceOpen, setNavigationCollapsed, weatherByMarkerId],
  );

  const sortCenter =
    markerSort === 'distance' || markerSort === 'icon' ? mapCenter : null;
  const sortedMarkers = useMemo(
    () => sortMarkers(markers, markerSort, sortCenter),
    [markerSort, markers, sortCenter],
  );
  const weatherPreviewTitle = useMemo(() => {
    if (weatherPreview === null) return '';
    const { date, periodKind } = weatherPreview;
    const { dateLabel, weekday } = createMarkerWeatherDateLabels(i18n.locale).date(
      date,
    );
    return t`24-hour forecast · ${select(periodKind, {
      day: 'Day',
      night: 'Night',
      other: 'Custom',
    })} · ${weekday}, ${dateLabel}`;
  }, [i18n.locale, t, weatherPreview]);
  const weatherPreviewMarker =
    weatherPreview === null
      ? undefined
      : markers.find((marker) => marker.id === weatherPreview.markerId);
  const weatherPreviewState =
    weatherPreview === null
      ? undefined
      : weatherByMarkerId.get(weatherPreview.markerId);
  const weatherPreviewMarkerId = weatherPreview?.markerId ?? null;
  const value = useMemo<MarkersWorkspaceValue>(
    () => ({
      markers,
      sortedMarkers,
      loadState,
      mapCenter,
      retryLoad: loadMarkers,
      openAppearanceEditor: (marker) => {
        setEditorDraft({ mode: 'appearance', marker });
      },
      renameMarker,
      deleteMarker,
      weatherPreferences,
      weatherPreferencesReady,
      weatherByMarkerId,
      weatherWeekdays,
      openWeatherSettings: () => {
        setWeatherSettingsOpen(true);
      },
      openWeatherPreview,
      weatherPreviewMarkerId,
      refreshWeather,
    }),
    [
      deleteMarker,
      loadMarkers,
      loadState,
      markers,
      openWeatherPreview,
      refreshWeather,
      renameMarker,
      sortedMarkers,
      mapCenter,
      weatherByMarkerId,
      weatherPreferences,
      weatherPreferencesReady,
      weatherPreviewMarkerId,
      weatherWeekdays,
    ],
  );

  return (
    <MarkersWorkspaceContext value={value}>
      {children}
      {editorDraft?.mode === 'create' ? (
        <MarkerEditorDialog
          mode="create"
          initialName={editorDraft.initialName}
          recentIconKeys={recentIconKeys}
          open
          onCancel={() => {
            setEditorDraft(null);
          }}
          onSubmit={createMarker}
        />
      ) : null}
      {editorDraft?.mode === 'appearance' ? (
        <MarkerEditorDialog
          mode="appearance"
          marker={editorDraft.marker}
          recentIconKeys={recentIconKeys}
          open
          onCancel={() => {
            setEditorDraft(null);
          }}
          onSubmit={saveAppearance}
        />
      ) : null}
      {weatherSettingsOpen ? (
        <MarkerWeatherSettingsDialog
          open
          preferences={weatherPreferences}
          onClose={() => {
            setWeatherSettingsOpen(false);
          }}
          onSave={saveWeatherPreferences}
        />
      ) : null}
      {weatherPreview !== null &&
      weatherPreviewMarker !== undefined &&
      weatherPreviewState?.status === 'ready' ? (
        <FloatingHourlyForecastPanel
          key={`${weatherPreview.markerId}:${weatherPreview.startTime}`}
          anchorElement={weatherPreview.anchorElement}
          forecast={weatherPreviewState.forecast}
          startTime={weatherPreview.startTime}
          title={weatherPreviewTitle}
          triggerElement={weatherPreview.triggerElement}
          onClose={() => {
            setWeatherPreview(null);
          }}
          onOpenWeather={() => {
            openMarkerInWeather(weatherPreviewMarker);
          }}
        />
      ) : null}
    </MarkersWorkspaceContext>
  );
}

interface MarkerSortControlProps {
  readonly onMarkerSortChange: (sort: MarkerSort) => Promise<boolean>;
}

const markerSortLabels: Readonly<Record<MarkerSort, MessageDescriptor>> = {
  created: msg`Newest`,
  name: msg`Name`,
  color: msg`Icon color`,
  icon: msg`Icon and distance`,
  distance: msg`Distance from map center`,
};

export function MarkerSortControl({ onMarkerSortChange }: MarkerSortControlProps) {
  const { i18n, t } = useLingui();
  const markerSort = useUiStore((state) => state.markerSort);
  const markerSortLabel = i18n._(markerSortLabels[markerSort]);
  const [sortSaveError, setSortSaveError] = useState(false);
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);

  const chooseSort = async (sort: MarkerSort) => {
    setSortAnchor(null);
    const saved = await onMarkerSortChange(sort);
    setSortSaveError(!saved);
  };

  return (
    <>
      <Tooltip title={t`Sort: ${markerSortLabel}`}>
        <IconButton
          size="small"
          aria-label={t`Sort markers. Current: ${markerSortLabel}`}
          aria-haspopup="menu"
          onClick={(event) => {
            setSortAnchor(event.currentTarget);
          }}
        >
          <SortIcon />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={sortAnchor}
        open={sortAnchor !== null}
        onClose={() => {
          setSortAnchor(null);
        }}
      >
        {(Object.keys(markerSortLabels) as MarkerSort[]).map((sort) => (
          <MenuItem
            key={sort}
            selected={sort === markerSort}
            onClick={() => {
              void chooseSort(sort);
            }}
          >
            {i18n._(markerSortLabels[sort])}
          </MenuItem>
        ))}
      </Menu>
      <Snackbar
        open={sortSaveError}
        autoHideDuration={4_000}
        message={t`Sort preference could not be saved`}
        onClose={() => {
          setSortSaveError(false);
        }}
      />
    </>
  );
}

/** Display-only distance from the map center in the active locale. */
function markerDistanceLabel(
  marker: SavedMarker,
  center: MapCoordinate | null,
  i18n: I18n,
): string {
  if (center === null) return i18n._(msg`Distance unavailable`);
  const distanceKm = geodesicDistanceKm(
    center.latitude,
    center.longitude,
    marker.coordinate[1],
    marker.coordinate[0],
  );
  const distance = new Intl.NumberFormat(i18n.locale, {
    maximumFractionDigits: 1,
  }).format(distanceKm);
  return i18n._(msg`${distance} km away`);
}

export function MarkerWeatherSummaryButton({
  map = false,
  markerName,
  onOpen,
  selected,
}: {
  readonly map?: boolean;
  readonly markerName: string;
  readonly onOpen: (triggerElement: HTMLElement) => void;
  readonly selected: MarkerWeatherForecastPeriod;
}) {
  const { i18n, t } = useLingui();
  const temperature = formatWeatherTemperatureRange(
    selected.period.temperatureMinCelsius,
    selected.period.temperatureMaxCelsius,
    i18n,
  );
  const precipitation = formatWeatherMillimetres(selected.period.precipitationMm, i18n);
  const snowDepth = hasVisibleWeatherSnowDepth(selected.period.snowDepthMaxCm)
    ? formatWeatherSnowDepthCentimetres(selected.period.snowDepthMaxCm, i18n)
    : null;
  const { weekday } = useMemo(
    () => createMarkerWeatherDateLabels(i18n.locale).date(selected.date),
    [i18n.locale, selected.date],
  );
  return (
    <ButtonBase
      aria-label={
        snowDepth === null
          ? t`Open ${weekday} weather for ${markerName}: ${temperature}, ${precipitation} precipitation`
          : t`Open ${weekday} weather for ${markerName}: ${temperature}, ${precipitation} precipitation, snow depth ${snowDepth}`
      }
      onClick={(event) => {
        onOpen(event.currentTarget);
      }}
      sx={{
        minWidth: map ? 56 : markerWeatherCellWidth,
        minHeight: map ? 62 : markerWeatherCellHeight,
        alignSelf: 'stretch',
        flexDirection: 'column',
        justifyContent: 'center',
        px: map ? 0.5 : 0.75,
        pt: map ? 0 : 0.25,
        pb: 0.25,
        borderLeft: 1,
        borderColor: 'divider',
        color: map ? 'grey.900' : 'text.primary',
        bgcolor: 'transparent',
        '&:hover': {
          bgcolor: map ? 'rgba(0, 0, 0, 0.04)' : 'action.hover',
        },
      }}
    >
      <MonochromeWeatherPeriodIcon
        icon={selected.period.status.primary.icon}
        visibility={selected.period.status.visibility}
        isDay={selected.isDay}
        size={map ? 34 : 48}
      />
      <Typography
        variant="body2"
        sx={{
          color: 'inherit',
          fontSize: map ? '0.65rem' : undefined,
          fontWeight: 700,
          lineHeight: map ? 1.1 : 1.2,
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
          '@media (width < 900px)': map
            ? undefined
            : { fontSize: '0.75rem', lineHeight: 1.1 },
        }}
      >
        {temperature}
      </Typography>
      <Stack
        direction="row"
        spacing={0.25}
        sx={{ my: 0.5, alignItems: 'center', color: 'info.dark' }}
      >
        <WaterDropOutlinedIcon
          aria-hidden="true"
          sx={{ fontSize: map ? 11 : 13, color: 'inherit' }}
        />
        <Typography
          variant="caption"
          sx={{
            color: 'inherit',
            fontSize: map ? '0.58rem' : undefined,
            fontWeight: 600,
            lineHeight: map ? 1.1 : 1.2,
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
            '@media (width < 900px)': map
              ? undefined
              : { fontSize: '0.65rem', lineHeight: 1.1 },
          }}
        >
          {precipitation}
        </Typography>
      </Stack>
      {snowDepth === null ? null : (
        <Stack
          direction="row"
          spacing={0.25}
          sx={{ mt: -0.25, mb: 0.5, alignItems: 'center', color: 'text.secondary' }}
        >
          <AcUnitOutlinedIcon
            aria-hidden="true"
            sx={{ fontSize: map ? 11 : 13, color: 'inherit' }}
          />
          <Typography
            variant="caption"
            sx={{
              color: 'inherit',
              fontSize: map ? '0.58rem' : undefined,
              fontWeight: 600,
              lineHeight: map ? 1.1 : 1.2,
              whiteSpace: 'nowrap',
              fontVariantNumeric: 'tabular-nums',
              '@media (width < 900px)': map
                ? undefined
                : { fontSize: '0.65rem', lineHeight: 1.1 },
            }}
          >
            {snowDepth}
          </Typography>
        </Stack>
      )}
    </ButtonBase>
  );
}

interface MarkersPanelProps {
  readonly onMarkerSelected?: () => void;
}

export function MarkersPanel({ onMarkerSelected }: MarkersPanelProps) {
  const { i18n, t } = useLingui();
  const {
    deleteMarker,
    loadState,
    mapCenter,
    openAppearanceEditor,
    openWeatherPreview,
    renameMarker,
    retryLoad,
    sortedMarkers,
    weatherByMarkerId,
    weatherPreferences,
    weatherWeekdays,
  } = useMarkersWorkspace();
  const dateLabels = useMemo(
    () => createMarkerWeatherDateLabels(i18n.locale),
    [i18n.locale],
  );
  const [actionAnchor, setActionAnchor] = useState<HTMLElement | null>(null);
  const [actionMarker, setActionMarker] = useState<SavedMarker | null>(null);
  const [renameTarget, setRenameTarget] = useState<SavedMarker | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState<MessageDescriptor | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const [hoveredMarkerId, setHoveredMarkerId] = useState<string | null>(null);
  const [markerHoverSuppressed, setMarkerHoverSuppressed] = useState(false);
  const weatherColumnPeriods = useMemo(() => {
    for (const marker of sortedMarkers) {
      const weather = weatherByMarkerId.get(marker.id);
      if (weather?.status === 'ready') return weather.selection.periods;
    }
    return null;
  }, [sortedMarkers, weatherByMarkerId]);

  const startRename = (marker: SavedMarker) => {
    setActionAnchor(null);
    setActionMarker(null);
    setRenameTarget(marker);
    setRenameValue(marker.name);
    setRenameError(null);
  };

  const saveRename = async () => {
    const target = renameTarget;
    if (target === null) return;
    try {
      await renameMarker(target, renameValue);
      setRenameTarget(null);
      setRenameError(null);
    } catch (error) {
      setRenameError(
        error instanceof MarkerNameError
          ? markerNameProblemMessages[error.problem]
          : msg`The marker could not be renamed.`,
      );
    }
  };

  const requestDelete = (marker: SavedMarker) => {
    if (pendingDeleteId !== marker.id) {
      setPendingDeleteId(marker.id);
      return;
    }
    setDeletingId(marker.id);
    setDeleteFailed(false);
    setActionAnchor(null);
    setActionMarker(null);
    void deleteMarker(marker)
      .catch(() => {
        setDeleteFailed(true);
      })
      .finally(() => {
        setDeletingId(null);
        setPendingDeleteId(null);
      });
  };

  return (
    <Stack
      spacing={1.5}
      sx={{
        px: 2,
        pt: 0.5,
        pb: 2,
        '@media (width < 900px)': { px: 1, pb: 1 },
      }}
    >
      {loadState === 'loading' ? (
        <Stack direction="row" spacing={1} role="status" sx={{ alignItems: 'center' }}>
          <CircularProgress size={20} />
          <Typography>
            <Trans>Loading saved markers</Trans>
          </Typography>
        </Stack>
      ) : null}
      {loadState === 'failed' ? (
        <Alert
          severity="error"
          action={
            <Button color="inherit" size="small" onClick={() => void retryLoad()}>
              <Trans>Retry</Trans>
            </Button>
          }
        >
          <Trans>Saved markers could not be loaded.</Trans>
        </Alert>
      ) : null}
      {deleteFailed ? (
        <Alert severity="warning">
          <Trans>The marker could not be deleted.</Trans>
        </Alert>
      ) : null}
      {loadState === 'ready' && sortedMarkers.length === 0 ? (
        <Paper variant="outlined" sx={{ p: 2, bgcolor: 'action.hover' }}>
          <Typography variant="body2" color="text.secondary">
            <Trans>
              No saved markers yet. Use New marker, then choose a point on the map.
            </Trans>
          </Typography>
        </Paper>
      ) : null}
      {loadState === 'ready' && sortedMarkers.length > 0 ? (
        <List
          aria-label={t`Saved markers`}
          disablePadding
          sx={{ display: 'grid', gap: 1.5, '@media (width < 900px)': { gap: 1 } }}
        >
          {weatherPreferences.weekdays.length === 0 ? null : (
            <Box
              component="li"
              role="group"
              aria-label={t`Marker forecast days`}
              sx={{
                display: 'grid',
                gridTemplateColumns: `minmax(0, 1fr) repeat(${String(weatherPreferences.weekdays.length)}, ${String(markerWeatherCellWidth)}px)`,
                alignItems: 'center',
                listStyle: 'none',
                mb: -1.25,
                '@media (width < 900px)': {
                  gridTemplateColumns: `minmax(0, 1fr) repeat(${String(weatherPreferences.weekdays.length)}, ${String(markerWeatherPhoneCellWidth)}px)`,
                },
              }}
            >
              <Box aria-hidden />
              {weatherColumnPeriods === null
                ? weatherWeekdays.map((weekday) => (
                    <Typography
                      key={weekday}
                      variant="caption"
                      color="text.secondary"
                      sx={{ py: 0.5, px: 0, lineHeight: 1.1, textAlign: 'center' }}
                    >
                      {dateLabels.weekday(weekday)}
                    </Typography>
                  ))
                : weatherColumnPeriods.map((period) => {
                    const { dateLabel, weekday } = dateLabels.date(period.date);
                    return (
                      <Typography
                        key={period.date}
                        variant="caption"
                        color="text.secondary"
                        sx={{ py: 0.5, px: 0, lineHeight: 1.1, textAlign: 'center' }}
                      >
                        <Box
                          component="span"
                          sx={{ display: 'block', fontWeight: 700 }}
                        >
                          {weekday}
                        </Box>
                        <Box component="span" sx={{ display: 'block' }}>
                          {dateLabel}
                        </Box>
                      </Typography>
                    );
                  })}
            </Box>
          )}
          {sortedMarkers.map((marker) => {
            if (renameTarget?.id === marker.id) {
              return (
                <Paper
                  component="li"
                  key={marker.id}
                  variant="outlined"
                  sx={{ p: 1.5 }}
                >
                  <Stack spacing={1}>
                    <TextField
                      autoFocus
                      size="small"
                      label={t`Marker name`}
                      value={renameValue}
                      onChange={(event) => {
                        setRenameValue(event.target.value);
                        setRenameError(null);
                      }}
                      error={renameError !== null}
                      helperText={renameError === null ? null : i18n._(renameError)}
                      slotProps={{ htmlInput: { maxLength: 200 } }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void saveRename();
                        if (event.key === 'Escape') setRenameTarget(null);
                      }}
                    />
                    <Stack direction="row" spacing={1}>
                      <Button
                        onClick={() => void saveRename()}
                        variant="contained"
                        size="small"
                      >
                        <Trans>Save</Trans>
                      </Button>
                      <Button
                        onClick={() => {
                          setRenameTarget(null);
                        }}
                        size="small"
                      >
                        <Trans>Cancel</Trans>
                      </Button>
                    </Stack>
                  </Stack>
                </Paper>
              );
            }
            const icon = markerIconFor(marker.iconKey);
            const color = markerColorFor(marker.colorKey);
            const pending = pendingDeleteId === marker.id;
            const deleting = deletingId === marker.id;
            const hovered = hoveredMarkerId === marker.id;
            const weather = weatherByMarkerId.get(marker.id);
            /* eslint-disable lingui/no-unlocalized-strings -- CSS class names. */
            const deleteActionClassName = `marker-row-action${
              pending ? ' marker-row-action--pending' : ''
            }`;
            /* eslint-enable lingui/no-unlocalized-strings */
            return (
              <ClickAwayListener
                key={marker.id}
                onClickAway={() => {
                  if (deletingId !== marker.id && actionMarker?.id !== marker.id) {
                    setPendingDeleteId((current) =>
                      current === marker.id ? null : current,
                    );
                  }
                }}
              >
                <Paper
                  component="li"
                  variant="outlined"
                  className={hovered ? 'marker-row--hovered' : undefined}
                  onMouseEnter={() => {
                    if (!markerHoverSuppressed) setHoveredMarkerId(marker.id);
                  }}
                  onMouseMove={() => {
                    setMarkerHoverSuppressed(false);
                    setHoveredMarkerId(marker.id);
                  }}
                  onMouseLeave={() => {
                    setHoveredMarkerId((current) =>
                      current === marker.id ? null : current,
                    );
                    if (deletingId !== marker.id) {
                      setPendingDeleteId((current) =>
                        current === marker.id ? null : current,
                      );
                    }
                  }}
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) auto',
                    alignItems: 'stretch',
                    position: 'relative',
                    bgcolor: hovered ? 'action.hover' : 'transparent',
                    '& .MuiListItemButton-root, & .MuiListItemButton-root:hover': {
                      bgcolor: 'transparent',
                    },
                    '& .marker-row-action': {
                      opacity: 0,
                      pointerEvents: 'none',
                      transition: 'opacity 150ms ease-out',
                    },
                    '& .marker-row-action--pending, &:focus-within .marker-row-action, &.marker-row--hovered .marker-row-action':
                      {
                        opacity: 1,
                        pointerEvents: 'auto',
                      },
                    '@media (width < 900px)': {
                      '& .marker-row-action': {
                        opacity: 1,
                        pointerEvents: 'auto',
                      },
                    },
                  }}
                >
                  <ListItemButton
                    onClick={() => {
                      requestMapNavigation({
                        longitude: marker.coordinate[0],
                        latitude: marker.coordinate[1],
                      });
                      onMarkerSelected?.();
                    }}
                    sx={{
                      minWidth: 0,
                      px: 1.5,
                      py: 1.25,
                      '@media (width < 900px)': { px: 1, py: 0.75 },
                    }}
                  >
                    <Stack
                      direction="row"
                      spacing={{ xs: 0.5, md: 1.25 }}
                      sx={{
                        alignItems: 'center',
                        minWidth: 0,
                      }}
                    >
                      <Box
                        aria-hidden
                        sx={{
                          width: 36,
                          height: 36,
                          flex: '0 0 36px',
                          display: 'grid',
                          placeItems: 'center',
                          '@media (width < 900px)': {
                            width: 32,
                            flexBasis: 32,
                            transform:
                              weatherPreferences.weekdays.length === 0
                                ? 'none'
                                : 'translateY(-4px)',
                          },
                        }}
                      >
                        <PinheadIcon svg={icon.svg} color={color.value} size={28} />
                      </Box>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography variant="subtitle2" noWrap>
                          {marker.name}
                        </Typography>
                        <Typography variant="body2" color="text.secondary" noWrap>
                          {markerDistanceLabel(marker, mapCenter, i18n)}
                        </Typography>
                      </Box>
                    </Stack>
                  </ListItemButton>
                  {weatherPreferences.weekdays.length === 0 ? null : (
                    <Box
                      data-marker-weather-anchor
                      role={
                        weather === undefined || weather.status === 'loading'
                          ? 'status'
                          : undefined
                      }
                      aria-label={
                        weather === undefined || weather.status === 'loading'
                          ? t`Loading weather for ${marker.name}`
                          : undefined
                      }
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: `repeat(${String(weatherPreferences.weekdays.length)}, ${String(markerWeatherCellWidth)}px)`,
                        alignSelf: 'stretch',
                        borderLeft: 1,
                        borderColor: 'divider',
                        '& > button:first-of-type': { borderLeft: 0 },
                        '@media (width < 900px)': {
                          minWidth: 0,
                          gridTemplateColumns: `repeat(${String(weatherPreferences.weekdays.length)}, ${String(markerWeatherPhoneCellWidth)}px)`,
                          '& > button': { minWidth: 0, width: '100%', px: 0.25 },
                        },
                      }}
                    >
                      {weather?.status === 'ready' ? (
                        weather.selection.periods.map((selected) => (
                          <MarkerWeatherSummaryButton
                            key={selected.date}
                            markerName={marker.name}
                            selected={selected}
                            onOpen={(triggerElement) => {
                              openWeatherPreview(
                                marker.id,
                                selected.date,
                                triggerElement,
                              );
                            }}
                          />
                        ))
                      ) : weather?.status === 'error' ? (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            gridColumn: '1 / -1',
                            minHeight: markerWeatherCellHeight,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            px: 1,
                          }}
                        >
                          <Trans>Forecast unavailable</Trans>
                        </Typography>
                      ) : (
                        weatherPreferences.weekdays.map((weekday, index) => (
                          <Stack
                            key={weekday}
                            spacing={0.75}
                            sx={{
                              minHeight: markerWeatherCellHeight,
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderLeft: index === 0 ? 0 : 1,
                              borderColor: 'divider',
                            }}
                          >
                            <CircularProgress size={14} />
                            <Typography variant="caption" color="text.secondary">
                              <Trans>Loading</Trans>
                            </Typography>
                          </Stack>
                        ))
                      )}
                    </Box>
                  )}
                  <Stack
                    direction="row"
                    spacing={0.5}
                    sx={{
                      position: 'absolute',
                      top: '50%',
                      right:
                        weatherPreferences.weekdays.length === 0
                          ? 4
                          : weatherPreferences.weekdays.length *
                              markerWeatherCellWidth +
                            4,
                      zIndex: 1,
                      alignItems: 'center',
                      px: 0.5,
                      transform: 'translateY(-50%)',
                      '@media (width < 900px)': {
                        ...(weatherPreferences.weekdays.length === 0
                          ? {
                              right: 4,
                              flexDirection: 'row',
                              gap: 0.5,
                              px: 0.25,
                            }
                          : {
                              top: 'auto',
                              right: 'auto',
                              bottom: 2,
                              left: 7,
                              flexDirection: 'row',
                              gap: 0,
                              px: 0,
                              transform: 'none',
                            }),
                      },
                    }}
                  >
                    <Tooltip
                      disableHoverListener={markerHoverSuppressed}
                      title={t`Marker actions`}
                    >
                      <IconButton
                        className="marker-row-action"
                        size="small"
                        aria-label={t`Marker actions for ${marker.name}`}
                        onClick={(event) => {
                          if (event.detail > 0) {
                            setMarkerHoverSuppressed(true);
                            setHoveredMarkerId(null);
                          }
                          setActionAnchor(event.currentTarget);
                          setActionMarker(marker);
                        }}
                      >
                        <MoreVertIcon
                          sx={{
                            '@media (width < 900px)': {
                              transform:
                                weatherPreferences.weekdays.length === 0
                                  ? 'none'
                                  : 'rotate(90deg)',
                            },
                          }}
                        />
                      </IconButton>
                    </Tooltip>
                    <Tooltip
                      disableHoverListener={markerHoverSuppressed}
                      title={pending ? t`Confirm deletion` : t`Delete marker`}
                    >
                      <IconButton
                        className={deleteActionClassName}
                        size="small"
                        aria-label={
                          pending
                            ? t`Confirm deletion of ${marker.name}`
                            : t`Delete ${marker.name}`
                        }
                        color={pending ? 'error' : 'default'}
                        disabled={deleting}
                        sx={{
                          '@media (width < 900px)': {
                            display:
                              weatherPreferences.weekdays.length === 0
                                ? 'inline-flex'
                                : 'none',
                          },
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && deletingId !== marker.id) {
                            setPendingDeleteId(null);
                            event.currentTarget.blur();
                          }
                        }}
                        onClick={() => {
                          requestDelete(marker);
                        }}
                      >
                        {pending ? (
                          <DeleteForeverOutlinedIcon fontSize="small" />
                        ) : (
                          <DeleteOutlineIcon fontSize="small" />
                        )}
                      </IconButton>
                    </Tooltip>
                  </Stack>
                </Paper>
              </ClickAwayListener>
            );
          })}
        </List>
      ) : null}
      <Menu
        anchorEl={actionAnchor}
        open={actionMarker !== null}
        onClose={() => {
          if (actionMarker !== null && deletingId !== actionMarker.id) {
            setPendingDeleteId((current) =>
              current === actionMarker.id ? null : current,
            );
          }
          setActionAnchor(null);
          setActionMarker(null);
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MenuItem
          onClick={() => {
            if (actionMarker !== null) startRename(actionMarker);
          }}
        >
          <EditIcon fontSize="small" sx={{ mr: 1 }} /> <Trans>Rename</Trans>
        </MenuItem>
        <MenuItem
          onClick={() => {
            if (actionMarker !== null) openAppearanceEditor(actionMarker);
            setActionAnchor(null);
            setActionMarker(null);
          }}
        >
          <PaletteIcon fontSize="small" sx={{ mr: 1 }} />{' '}
          <Trans>Change icon and color</Trans>
        </MenuItem>
        <MenuItem
          disabled={actionMarker !== null && deletingId === actionMarker.id}
          sx={{
            display: 'none',
            '@media (width < 900px)': {
              display: weatherPreferences.weekdays.length === 0 ? 'none' : 'flex',
            },
            color:
              actionMarker !== null && pendingDeleteId === actionMarker.id
                ? 'error.main'
                : 'inherit',
          }}
          onClick={() => {
            if (actionMarker !== null) requestDelete(actionMarker);
          }}
        >
          {actionMarker !== null && pendingDeleteId === actionMarker.id ? (
            <DeleteForeverOutlinedIcon fontSize="small" sx={{ mr: 1 }} />
          ) : (
            <DeleteOutlineIcon fontSize="small" sx={{ mr: 1 }} />
          )}
          {actionMarker !== null && pendingDeleteId === actionMarker.id ? (
            <Trans>Confirm deletion</Trans>
          ) : (
            <Trans>Delete marker</Trans>
          )}
        </MenuItem>
      </Menu>
    </Stack>
  );
}
