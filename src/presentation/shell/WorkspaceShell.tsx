import { Trans, useLingui } from '@lingui/react/macro';
import ChevronLeftOutlinedIcon from '@mui/icons-material/ChevronLeftOutlined';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import MenuOutlinedIcon from '@mui/icons-material/MenuOutlined';
import {
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  IconButton,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useStore } from 'zustand';

import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import type { MarkerSort } from '@/domain/markers/savedMarker';
import type { TrackSort } from '@/domain/tracks/localTrack';
import {
  sameHikingTimePresetSettings,
  type HikingTimePresetSettings,
} from '@/domain/tracks/hikingTime';
import { resolveAppLocale, type AppLocale } from '@/domain/localization/appLocale';
import { AboutDialog } from '@/presentation/shell/AboutDialog';
import { activateAppLocale } from '@/presentation/localization/appI18n';
import { DeveloperDrawer } from '@/presentation/developer-tools/DeveloperDrawer';
import { MapShareDialog } from '@/presentation/map/MapShareDialog';
import { MapWorkspace } from '@/presentation/map/MapWorkspace';
import { SatelliteCompareMaps } from '@/presentation/map/SatelliteCompareMaps';
import {
  cancelMarkerPlacement,
  cancelWeatherPointSelection,
  mapInteractionStore,
  openMapShare,
  requestMarkerPlacement,
  requestSatelliteSearch,
  startWeatherPointSelection,
} from '@/presentation/map/mapInteractionStore';
import { ShortcutTooltipTitle } from '@/presentation/KeyboardShortcutKeys';
import { matchKeyboardShortcut } from '@/presentation/keyboardShortcuts';
import { MapSearchPlaceholder } from '@/presentation/shell/MapSearchPlaceholder';
import {
  MarkersWorkspaceProvider,
  useMarkersWorkspace,
} from '@/presentation/markers/MarkersWorkspace';
import { OperationalStatus } from '@/presentation/shell/OperationalStatus';
import {
  firstOnboardingTourStep,
  OnboardingTour,
  type OnboardingTourStepId,
} from '@/presentation/shell/OnboardingTour';
import { HelpDialog } from '@/presentation/shell/HelpScreen';
import { SettingsDialog } from '@/presentation/shell/SettingsDialog';
import { RemoteDeletionDialog } from '@/presentation/user/RemoteDeletionDialog';
import {
  SatelliteMosaicProvider,
  useSatelliteMode,
  useSatelliteMosaic,
} from '@/presentation/satellite-browser/SatelliteMosaicProvider';
import {
  closeComparison,
  isComparisonOpen,
  reportComparisonDirectFallback,
  satelliteCompareStore,
  setComparisonCamera,
} from '@/presentation/satellite-browser/satelliteCompareStore';
import { useUiStore, type WorkspaceTab } from '@/presentation/shell/uiStore';
import { WorkspaceRail } from '@/presentation/shell/WorkspaceRail';
import { WorkspaceSidebar } from '@/presentation/shell/WorkspaceSidebar';
import {
  workspaceHashForTab,
  workspaceTabFromHash,
} from '@/presentation/shell/workspaceTabLocation';
import { appColors } from '@/presentation/theme/appColors';
import type { MapFitPadding } from '@/presentation/map/mapTypes';
import {
  TrackDetailsPane,
  trackFileAccept,
  TracksWorkspaceProvider,
  useTracksWorkspace,
} from '@/presentation/tracks/TracksWorkspace';
import {
  RoutePlanQuickControls,
  RoutePlanStatus,
} from '@/presentation/tracks/RoutePlanControls';
import { setTrackPathInsertionMode } from '@/presentation/tracks/trackPathEditor';
import { parseTrackShareLocation } from '@/presentation/tracks/trackShareUrl';
import { CompactTrackSummary } from '@/presentation/tracks/TrackSummary';
import { formatPercent } from '@/presentation/formatPercent';

/* eslint-disable -- CSS queries, identifiers, events, and diagnostics are machine data. */
const smartphoneViewportQuery = '(width < 900px)';
const auxiliaryOverlayViewportQuery = '(width < 1900px)';
const desktopBreakpoint = 'xl' as const;
const hashChangeEvent = 'hashchange';
const popStateEvent = 'popstate';
const mobileWorkspaceId = 'mobile-workspace';
const contextualSidebarWidths = { xs: 420, xl: 464 } as const;
/** While comparing, the rail is hidden and only the short comparison list remains. */
const comparisonSidebarWidth = 300;

interface WorkspaceShellProps {
  readonly mapSurface?: ReactNode;
}

interface UiPreferenceValues {
  readonly developerMode: boolean;
  readonly elevationGradeLegendDismissed: boolean;
  readonly locale: AppLocale;
  readonly markerSort: MarkerSort;
  readonly navigationCollapsed: boolean;
  readonly trackSort: TrackSort;
  readonly onboardingCompleted: boolean;
}

const mapCameraMargin = 56;

function ControlledFailure(): never {
  throw new Error('Controlled Phase 0 component failure.');
}
/* eslint-enable */

function WorkspaceShellContent({ mapSurface }: WorkspaceShellProps) {
  const { i18n, t } = useLingui();
  const locale = resolveAppLocale(null, [i18n.locale]);
  const {
    database,
    geocodingProviderConfiguration,
    logger,
    mapLayers,
    mapProviderConfiguration,
    mapViewport,
    storageUsage,
    trailRouter,
    userData,
  } = useRuntimeServices();
  const activeTab = useUiStore((state) => state.activeTab);
  const developerDrawerOpen = useUiStore((state) => state.developerDrawerOpen);
  const developerMode = useUiStore((state) => state.developerMode);
  const elevationGradeLegendDismissed = useUiStore(
    (state) => state.elevationGradeLegendDismissed,
  );
  const komootElevation = useUiStore((state) => state.komootElevation);
  const setKomootElevation = useUiStore((state) => state.setKomootElevation);
  const markerSort = useUiStore((state) => state.markerSort);
  const trackSort = useUiStore((state) => state.trackSort);
  const navigationCollapsed = useUiStore((state) => state.navigationCollapsed);
  const mobileWorkspaceOpen = useUiStore((state) => state.mobileWorkspaceOpen);
  const settingsOpen = useUiStore((state) => state.settingsOpen);
  const onboardingCompleted = useUiStore((state) => state.onboardingCompleted);
  const setActiveTab = useUiStore((state) => state.setActiveTab);
  const setDeveloperDrawerOpen = useUiStore((state) => state.setDeveloperDrawerOpen);
  const setDeveloperMode = useUiStore((state) => state.setDeveloperMode);
  const setElevationGradeLegendDismissed = useUiStore(
    (state) => state.setElevationGradeLegendDismissed,
  );
  const setMapDebugOptions = useUiStore((state) => state.setMapDebugOptions);
  const setMarkerSort = useUiStore((state) => state.setMarkerSort);
  const setTrackSort = useUiStore((state) => state.setTrackSort);
  const setNavigationCollapsed = useUiStore((state) => state.setNavigationCollapsed);
  const setMobileWorkspaceOpen = useUiStore((state) => state.setMobileWorkspaceOpen);
  const setSettingsOpen = useUiStore((state) => state.setSettingsOpen);
  const setOnboardingCompleted = useUiStore((state) => state.setOnboardingCompleted);
  const [controlledFailure, setControlledFailure] = useState(false);
  // The first desktop visit opens the tour unless it starts from a shared-track link.
  const [tourStep, setTourStep] = useState<OnboardingTourStepId | null>(() =>
    !onboardingCompleted &&
    !window.matchMedia(smartphoneViewportQuery).matches &&
    parseTrackShareLocation(window.location.hash).kind === 'none'
      ? firstOnboardingTourStep
      : null,
  );
  const smartphoneViewport = useMediaQuery(smartphoneViewportQuery);
  const auxiliaryOverlayViewport = useMediaQuery(auxiliaryOverlayViewportQuery);
  const workspaceShellRef = useRef<HTMLDivElement>(null);
  const navigationRef = useRef<HTMLDivElement>(null);
  const contextualSidebarRef = useRef<HTMLDivElement>(null);
  const aboutTriggerRef = useRef<HTMLButtonElement>(null);
  const theme = useTheme();
  const contextualSidebarWidth = useMediaQuery(theme.breakpoints.up(desktopBreakpoint))
    ? contextualSidebarWidths.xl
    : contextualSidebarWidths.xs;
  const getNavigationPadding = useCallback((): MapFitPadding | undefined => {
    if (smartphoneViewport) return undefined;
    const workspaceShell = workspaceShellRef.current;
    const navigation = navigationRef.current;
    if (workspaceShell === null || navigation === null) return undefined;
    const workspaceBounds = workspaceShell.getBoundingClientRect();
    const navigationBounds = navigation.getBoundingClientRect();
    const contextualSidebar = contextualSidebarRef.current;
    const sidebarWidthShortfall =
      !navigationCollapsed && contextualSidebar !== null
        ? Math.max(
            contextualSidebarWidth - contextualSidebar.getBoundingClientRect().width,
            0,
          )
        : 0;
    const top = Math.min(mapCameraMargin, workspaceBounds.height / 2);
    const left = Math.min(
      Math.max(
        navigationBounds.right -
          workspaceBounds.left +
          sidebarWidthShortfall +
          mapCameraMargin,
        mapCameraMargin,
      ),
      Math.max(workspaceBounds.width - mapCameraMargin, 0),
    );
    if (left === 0) return undefined;
    return { top, right: mapCameraMargin, bottom: top, left };
  }, [contextualSidebarWidth, navigationCollapsed, smartphoneViewport]);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [satellitePaneOpen, setSatellitePaneOpen] = useState(false);
  const [mobileTrackDetailsExpanded, setMobileTrackDetailsExpanded] = useState(false);
  const [multiTrackDetailsDismissed, setMultiTrackDetailsDismissed] = useState(false);
  const importPreparingRef = useRef(false);
  const previousMultiTrackMode = useRef(false);
  const {
    active: activeTrack,
    activeStatsMetrics,
    activeProfile,
    downloadActiveTrackGpx,
    elevationProgress,
    importFiles,
    importState,
    multiTrackMode,
    multiTrackSelections,
    multiTrackStatsMetrics,
    recalculationState,
    refocusActiveTrack,
    savePreview,
    saveRoutePlan,
    saveTrackEdit,
    setActiveName,
    startRoutePlan,
    startTrackEdit,
    editActivePath,
    undoPathEdit,
    borderZoneWarningReveals,
  } = useTracksWorkspace();
  // A map border-zone triangle asks for the entry alert; on smartphones that also needs
  // the collapsed details expanded, adjusted while rendering like the reset below.
  const [seenBorderZoneWarningReveals, setSeenBorderZoneWarningReveals] = useState(
    borderZoneWarningReveals,
  );
  const { loadState: markersLoadState } = useMarkersWorkspace();
  const satelliteMode = useSatelliteMode();
  const { toggleMosaicMode } = useSatelliteMosaic();
  const weatherPointSelectionActive = useStore(
    mapInteractionStore,
    (state) => state.weatherPointSelectionActive,
  );
  useEffect(() => {
    void mapLayers?.restorePersistedState();
  }, [mapLayers]);
  const activeTrackPreparing =
    !multiTrackMode &&
    (activeTrack?.kind === 'preview' || activeTrack?.kind === 'shared') &&
    activeTrack.preparationStatus === 'preparing';
  const preparationFraction =
    elevationProgress !== null && elevationProgress.totalSamples > 0
      ? elevationProgress.completedSamples / elevationProgress.totalSamples
      : null;
  const preparationPercent =
    preparationFraction === null
      ? null
      : formatPercent(Math.floor(preparationFraction * 100) / 100, i18n.locale);
  const preparationLabel =
    preparationPercent === null
      ? t`Preparing elevation…`
      : t`Loading elevation: ${preparationPercent}`;
  const activeTrackMetrics = multiTrackMode
    ? multiTrackStatsMetrics
    : activeStatsMetrics;
  const multiTrackDetailsExist = multiTrackMode && multiTrackSelections.length > 0;
  const summaryProfile = multiTrackMode ? null : activeProfile;
  useEffect(() => {
    const enteredMultiTrackMode = multiTrackMode && !previousMultiTrackMode.current;
    if (enteredMultiTrackMode || multiTrackSelections.length === 0) {
      setMultiTrackDetailsDismissed(false);
    }
    previousMultiTrackMode.current = multiTrackMode;
  }, [multiTrackMode, multiTrackSelections.length]);

  useEffect(() => {
    if (activeTab !== 'markers') cancelMarkerPlacement();
  }, [activeTab]);

  // The comparison grid replaces the map only in the desktop Satellite section.
  const comparisonOpen = useStore(satelliteCompareStore, isComparisonOpen);
  const comparisonSlots = useStore(satelliteCompareStore, (state) => state.slots);
  const comparisonCamera = useStore(satelliteCompareStore, (state) => state.camera);
  const comparisonActive =
    comparisonOpen && activeTab === 'satellite' && !smartphoneViewport;
  useEffect(() => {
    if (activeTab !== 'satellite' || smartphoneViewport) closeComparison();
  }, [activeTab, smartphoneViewport]);

  useEffect(() => {
    const restoreTabFromUrl = () => {
      const tab = workspaceTabFromHash(window.location.hash);
      if (tab !== null) setActiveTab(tab);
    };
    restoreTabFromUrl();
    window.addEventListener(hashChangeEvent, restoreTabFromUrl);
    window.addEventListener(popStateEvent, restoreTabFromUrl);
    return () => {
      window.removeEventListener(hashChangeEvent, restoreTabFromUrl);
      window.removeEventListener(popStateEvent, restoreTabFromUrl);
    };
  }, [setActiveTab]);

  // Track disclosures and the Komoot elevation choice are written from the store by
  // their own features, so every save reads them there.
  const persistUiPreferences = useCallback(
    async (nextPreferences: UiPreferenceValues): Promise<boolean> => {
      const { trackSectionExpanded, komootElevation } = useUiStore.getState();
      try {
        await database.saveUiPreferences({
          ...nextPreferences,
          trackSectionExpanded,
          komootElevation,
        });
        return true;
      } catch {
        logger.log({ level: 'warn', name: 'storage.settings.save-failed' });
        return false;
      }
    },
    [database, logger],
  );

  useEffect(
    () =>
      useUiStore.subscribe((state, previous) => {
        if (
          state.trackSectionExpanded === previous.trackSectionExpanded &&
          state.komootElevation === previous.komootElevation
        ) {
          return;
        }
        void persistUiPreferences({
          developerMode: state.developerMode,
          navigationCollapsed: state.navigationCollapsed,
          elevationGradeLegendDismissed: state.elevationGradeLegendDismissed,
          markerSort: state.markerSort,
          trackSort: state.trackSort,
          onboardingCompleted: state.onboardingCompleted,
          locale,
        });
      }),
    [locale, persistUiPreferences],
  );

  // Presets this browser received from synchronization are already stored and
  // synchronized, so writing them back would only start another run.
  const remoteHikingTimePresets = useRef<HikingTimePresetSettings | null>(null);
  useEffect(
    () =>
      useUiStore.subscribe((state, previous) => {
        if (state.hikingTimePresets === previous.hikingTimePresets) return;
        if (state.hikingTimePresets === remoteHikingTimePresets.current) return;
        database
          .saveHikingTimePresets(state.hikingTimePresets)
          .then(() => userData.hikingTimePresetsChanged())
          .catch(() => {
            logger.log({ level: 'warn', name: 'storage.settings.save-failed' });
          });
      }),
    [database, logger, userData],
  );

  // Startup synchronization can apply remote presets before this effect subscribes, and
  // the change event is not replayed, so the stored presets are also read once here.
  useEffect(() => {
    const reload = () => {
      database
        .loadHikingTimePresets()
        .then((hikingTimePresets) => {
          const current = useUiStore.getState().hikingTimePresets;
          if (sameHikingTimePresetSettings(current, hikingTimePresets)) return;
          remoteHikingTimePresets.current = hikingTimePresets;
          useUiStore.setState({ hikingTimePresets });
        })
        .catch(() => {
          logger.log({ level: 'warn', name: 'storage.settings.load-failed' });
        });
    };
    const unsubscribe = userData.subscribeHikingTimePresetsChanged(reload);
    reload();
    return unsubscribe;
  }, [database, logger, userData]);

  useEffect(
    () =>
      useUiStore.subscribe((state, previous) => {
        if (state.borderZoneSettings === previous.borderZoneSettings) return;
        database.saveBorderZoneSettings(state.borderZoneSettings).catch(() => {
          logger.log({ level: 'warn', name: 'storage.settings.save-failed' });
        });
      }),
    [database, logger],
  );

  const handleSectionChange = useCallback(
    (section: WorkspaceTab) => {
      setActiveTab(section);
      const nextUrl = new URL(window.location.href);
      nextUrl.hash = workspaceHashForTab(section);
      window.history.pushState(window.history.state, '', nextUrl);
    },
    [setActiveTab],
  );

  const handleNavigationCollapsedChange = useCallback(
    (value: boolean) => {
      setNavigationCollapsed(value);
      void persistUiPreferences({
        developerMode,
        navigationCollapsed: value,
        elevationGradeLegendDismissed,
        locale,
        markerSort,
        trackSort,
        onboardingCompleted,
      });
    },
    [
      developerMode,
      elevationGradeLegendDismissed,
      markerSort,
      locale,
      trackSort,
      onboardingCompleted,
      persistUiPreferences,
      setNavigationCollapsed,
    ],
  );

  const handleDeveloperModeChange = (value: boolean) => {
    setDeveloperMode(value);
    if (!value) {
      setDeveloperDrawerOpen(false);
      setMapDebugOptions({
        showCollisionBoxes: false,
        showTileBoundaries: false,
        showRouteSearch: false,
      });
    }
    void persistUiPreferences({
      developerMode: value,
      navigationCollapsed,
      elevationGradeLegendDismissed,
      locale,
      markerSort,
      trackSort,
      onboardingCompleted,
    });
  };

  const handleElevationGradeLegendDismissedChange = (value: boolean) => {
    setElevationGradeLegendDismissed(value);
    void persistUiPreferences({
      developerMode,
      navigationCollapsed,
      elevationGradeLegendDismissed: value,
      locale,
      markerSort,
      trackSort,
      onboardingCompleted,
    });
  };

  const handleMarkerSortChange = async (value: MarkerSort): Promise<boolean> => {
    setMarkerSort(value);
    return persistUiPreferences({
      developerMode,
      navigationCollapsed,
      elevationGradeLegendDismissed,
      locale,
      markerSort: value,
      trackSort,
      onboardingCompleted,
    });
  };

  const handleTrackSortChange = async (value: TrackSort): Promise<boolean> => {
    setTrackSort(value);
    return persistUiPreferences({
      developerMode,
      navigationCollapsed,
      elevationGradeLegendDismissed,
      locale,
      markerSort,
      trackSort: value,
      onboardingCompleted,
    });
  };

  const handleLocaleChange = (nextLocale: AppLocale) => {
    activateAppLocale(nextLocale);
    void persistUiPreferences({
      developerMode,
      navigationCollapsed,
      elevationGradeLegendDismissed,
      locale: nextLocale,
      markerSort,
      trackSort,
      onboardingCompleted,
    });
  };

  const finishTour = (completed: boolean) => {
    setTourStep(null);
    if (!completed) return;
    setOnboardingCompleted(true);
    void persistUiPreferences({
      developerMode,
      navigationCollapsed,
      elevationGradeLegendDismissed,
      locale,
      markerSort,
      trackSort,
      onboardingCompleted: true,
    });
  };
  useEffect(() => {
    if (importState !== 'preparing') {
      importPreparingRef.current = false;
      return;
    }
    if (importPreparingRef.current) return;
    importPreparingRef.current = true;

    if (activeTab !== 'tracks') handleSectionChange('tracks');
    if (smartphoneViewport) {
      setMobileWorkspaceOpen(true);
    } else if (navigationCollapsed && tourStep === null) {
      handleNavigationCollapsedChange(false);
    }
  }, [
    activeTab,
    handleNavigationCollapsedChange,
    handleSectionChange,
    importState,
    navigationCollapsed,
    tourStep,
    setMobileWorkspaceOpen,
    smartphoneViewport,
  ]);

  // Workspace shortcuts; map, search, and undo shortcuts belong to their own owners.
  const handleWorkspaceShortcut = useEffectEvent((event: KeyboardEvent) => {
    const shortcut = matchKeyboardShortcut(event);
    if (shortcut === null) return;
    const openSection = (tab: WorkspaceTab) => {
      if (activeTab !== tab) handleSectionChange(tab);
    };
    switch (shortcut.action) {
      case 'toggle-navigation':
        if (smartphoneViewport) {
          setMobileWorkspaceOpen(!mobileWorkspaceOpen);
        } else {
          handleNavigationCollapsedChange(!navigationCollapsed);
        }
        break;
      case 'new-track':
        if (trailRouter === null) return;
        openSection('tracks');
        // Asks before replacing unsaved work and closes the phone workspace itself.
        startRoutePlan();
        break;
      case 'place-marker':
        // The same gate as the New marker button.
        if (
          mapViewport.getViewportSnapshot() === null ||
          markersLoadState !== 'ready'
        ) {
          return;
        }
        // Placement outside Markers is cancelled, so the section switches first.
        openSection('markers');
        if (smartphoneViewport) setMobileWorkspaceOpen(false);
        requestMarkerPlacement({ kind: 'saved-marker' });
        break;
      case 'select-forecast-point':
        openSection('weather');
        if (weatherPointSelectionActive) {
          cancelWeatherPointSelection();
        } else {
          startWeatherPointSelection();
          if (smartphoneViewport) setMobileWorkspaceOpen(false);
        }
        break;
      case 'search-satellite':
        if (satelliteMode === 'mosaic') toggleMosaicMode();
        requestSatelliteSearch(null);
        openSection('satellite');
        // The queued search runs once Satellite is visible to show its results.
        if (smartphoneViewport) {
          setMobileWorkspaceOpen(true);
        } else if (navigationCollapsed) {
          handleNavigationCollapsedChange(false);
        }
        break;
      case 'fit-track':
        refocusActiveTrack();
        break;
      case 'edit-track':
        // Point editing is desktop-only, like the Edit points action.
        if (smartphoneViewport || !startTrackEdit()) return;
        // The editor and its Save and Cancel controls live in the track details.
        openSection('tracks');
        if (navigationCollapsed) handleNavigationCollapsedChange(false);
        break;
      case 'save':
        // Never the browser's Save page, even when nothing can be saved.
        event.preventDefault();
        if (activeTrack?.kind === 'route-plan') {
          void saveRoutePlan();
        } else if (activeTrack?.kind === 'preview' || activeTrack?.kind === 'shared') {
          void savePreview();
        } else if (activeTrack?.kind === 'saved' && activeTrack.edit !== null) {
          void saveTrackEdit();
        }
        return;
      case 'import-track': {
        event.preventDefault();
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = trackFileAccept;
        input.addEventListener(
          'change',
          () => {
            if (input.files !== null) void importFiles(input.files);
          },
          { once: true },
        );
        input.click();
        return;
      }
      case 'download-gpx':
        if (!downloadActiveTrackGpx()) return;
        break;
      default:
        return;
    }
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      handleWorkspaceShortcut(event);
    };
    window.addEventListener('keydown', listener);
    return () => {
      window.removeEventListener('keydown', listener);
    };
  }, []);

  if (controlledFailure) {
    return <ControlledFailure />;
  }

  const renderedMapSurface = mapSurface ?? (
    <MapWorkspace
      getNavigationPadding={getNavigationPadding}
      onElevationGradeLegendDismissedChange={handleElevationGradeLegendDismissedChange}
    />
  );

  const handleOpenActiveTrackDetails = () => {
    if (multiTrackDetailsExist) {
      if (!smartphoneViewport) setMultiTrackDetailsDismissed(false);
      return;
    }
    if (!smartphoneViewport || activeTrack === null) return;
    setMobileTrackDetailsExpanded(true);
    setMobileWorkspaceOpen(true);
  };
  if (seenBorderZoneWarningReveals !== borderZoneWarningReveals) {
    setSeenBorderZoneWarningReveals(borderZoneWarningReveals);
    if (smartphoneViewport && activeTrack !== null) setMobileTrackDetailsExpanded(true);
  }
  const auxiliaryOverlay = smartphoneViewport || auxiliaryOverlayViewport;
  const trackDetailsExist = multiTrackMode
    ? multiTrackSelections.length > 0
    : activeTrack !== null;
  // Smartphone track details stay expanded only while they can be shown. Actions
  // that reveal the map close the workspace explicitly; this render-time reset
  // (React's "adjust state while rendering" pattern, not an effect) then forgets
  // the expansion so the next track, tab, or workspace opening starts collapsed.
  // Saving a preview or route plan keeps an active track, so the pane stays open.
  if (
    mobileTrackDetailsExpanded &&
    !(
      smartphoneViewport &&
      mobileWorkspaceOpen &&
      activeTab === 'tracks' &&
      trackDetailsExist
    )
  ) {
    setMobileTrackDetailsExpanded(false);
  }
  const activeTrackOpen = activeTab === 'tracks' && trackDetailsExist;
  // Tour steps that point at sidebar controls keep detail panes closed; the tour
  // never changes the stored pane or navigation state, so they return afterwards.
  const trackDetailsOpen =
    activeTrackOpen &&
    tourStep !== 'library' &&
    (smartphoneViewport
      ? mobileTrackDetailsExpanded
      : !multiTrackDetailsExist ||
        !auxiliaryOverlayViewport ||
        !multiTrackDetailsDismissed);
  const satelliteResultsOpen =
    activeTab === 'satellite' &&
    satellitePaneOpen &&
    tourStep !== 'satellite' &&
    !comparisonActive;
  const auxiliaryOpen = trackDetailsOpen || satelliteResultsOpen;
  const mobileTrackDisclosureOpen =
    smartphoneViewport && trackDetailsExist && !mobileWorkspaceOpen;
  const desktopNavigationCollapsed =
    !smartphoneViewport &&
    navigationCollapsed &&
    tourStep === null &&
    !comparisonActive;
  const mapHidden = (smartphoneViewport && mobileWorkspaceOpen) || comparisonActive;
  const collapsedTrackSummary =
    desktopNavigationCollapsed && activeTrackMetrics !== null ? (
      <CompactTrackSummary metrics={activeTrackMetrics} profile={summaryProfile} />
    ) : null;
  // Route plans and multi-track mode are exclusive: each closes the other on entry.
  const activeRoutePlan = activeTrack?.kind === 'route-plan' ? activeTrack : null;
  const collapsedRoutePlanControls =
    desktopNavigationCollapsed && activeRoutePlan !== null ? (
      <Paper elevation={0} sx={{ p: 0.75, borderRadius: 1.25 }}>
        <RoutePlanQuickControls
          draft={activeRoutePlan}
          onNextSegmentModeChange={(mode) => {
            editActivePath((draft) => setTrackPathInsertionMode(draft, mode));
          }}
          onUndo={undoPathEdit}
        />
      </Paper>
    ) : null;

  return (
    <Box
      ref={workspaceShellRef}
      data-testid="workspace-shell"
      sx={{
        height: '100dvh',
        position: 'relative',
        overflow: 'hidden',
        bgcolor: 'background.default',
      }}
    >
      <Box
        component="main"
        aria-hidden={mapHidden}
        sx={{
          position: 'absolute',
          inset: 0,
          visibility: mapHidden ? 'hidden' : 'visible',
          pointerEvents: mapHidden ? 'none' : 'auto',
        }}
      >
        <Box sx={{ width: '100%', height: '100%', position: 'relative' }}>
          {renderedMapSurface}
          <MapSearchPlaceholder />
          <OperationalStatus />
        </Box>
      </Box>
      {/* The main map stays mounted underneath; the grid takes the area beside the
          navigation, which is laid out next to it instead of floating over it. */}
      {comparisonActive && comparisonCamera !== null ? (
        <Box
          sx={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: comparisonSidebarWidth,
          }}
        >
          <SatelliteCompareMaps
            slots={comparisonSlots}
            initialCamera={comparisonCamera}
            onCameraSettled={setComparisonCamera}
            onDirectFallback={reportComparisonDirectFallback}
          />
        </Box>
      ) : null}

      <IconButton
        aria-controls={mobileWorkspaceId}
        aria-expanded={mobileWorkspaceOpen}
        aria-label={t`Open workspace`}
        onClick={() => {
          setMobileWorkspaceOpen(true);
        }}
        sx={{
          position: 'absolute',
          top: 6,
          left: 6,
          zIndex: 4,
          width: 52,
          height: 52,
          display: smartphoneViewport && !mobileWorkspaceOpen ? 'inline-flex' : 'none',
          bgcolor: appColors.brand.deepSpace,
          color: appColors.text.inverse,
        }}
      >
        <MenuOutlinedIcon />
      </IconButton>

      {mobileTrackDisclosureOpen ? (
        <Paper
          elevation={4}
          sx={{
            position: 'absolute',
            zIndex: 5,
            right: 12,
            bottom: 'max(12px, env(safe-area-inset-bottom))',
            left: 12,
            height:
              (!multiTrackDetailsExist && activeTrack?.kind === 'preview') ||
              activeRoutePlan !== null
                ? 120
                : 56,
            bgcolor: 'background.paper',
            overflow: 'hidden',
          }}
        >
          {!multiTrackDetailsExist && activeTrack?.kind === 'preview' ? (
            <Stack
              direction="row"
              spacing={1}
              sx={{ height: 64, px: 1.5, py: 1.5, alignItems: 'center' }}
            >
              <TextField
                fullWidth
                size="small"
                label={t`Track name`}
                value={activeTrack.name}
                slotProps={{ htmlInput: { maxLength: 200 } }}
                onChange={(event) => {
                  setActiveName(event.target.value);
                }}
                sx={{ minWidth: 0, flex: 1 }}
              />
              <Button
                variant="contained"
                disabled={
                  activeTrack.preparationStatus !== 'ready' ||
                  recalculationState === 'recalculating' ||
                  activeTrack.name.trim().length === 0
                }
                onClick={() => void savePreview()}
                sx={{ flexShrink: 0 }}
              >
                <Trans>Save</Trans>
              </Button>
            </Stack>
          ) : null}
          {activeRoutePlan !== null ? (
            <Stack sx={{ height: 64, px: 1.5, justifyContent: 'center' }}>
              <RoutePlanQuickControls
                fullWidth
                draft={activeRoutePlan}
                onNextSegmentModeChange={(mode) => {
                  editActivePath((draft) => setTrackPathInsertionMode(draft, mode));
                }}
                onUndo={undoPathEdit}
              />
            </Stack>
          ) : null}
          <ButtonBase
            aria-label={
              multiTrackDetailsExist
                ? t`Expand multiple track details`
                : activeTrack?.kind === 'preview'
                  ? t`Expand unsaved track details`
                  : t`Expand track details`
            }
            onClick={() => {
              setMobileTrackDetailsExpanded(true);
              if (activeTab !== 'tracks') handleSectionChange('tracks');
              setMobileWorkspaceOpen(true);
            }}
            sx={{
              position: 'relative',
              width: '100%',
              height: 56,
              minHeight: 56,
              overflow: 'hidden',
              borderRadius: 'inherit',
            }}
          >
            {activeTrackPreparing ? (
              <Stack
                role="status"
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center' }}
              >
                <CircularProgress
                  size={18}
                  aria-label={preparationLabel}
                  variant={
                    preparationFraction === null ? 'indeterminate' : 'determinate'
                  }
                  value={
                    preparationFraction === null ? undefined : preparationFraction * 100
                  }
                />
                <Typography variant="body2">{preparationLabel}</Typography>
              </Stack>
            ) : activeTrack?.kind === 'route-plan' &&
              (activeTrack.status === 'calculating' ||
                activeTrack.status === 'elevation-enriching' ||
                activeTrack.status === 'saving') ? (
              <Box sx={{ width: '100%', px: 2 }}>
                <RoutePlanStatus
                  draft={activeTrack}
                  elevationProgress={elevationProgress}
                />
              </Box>
            ) : activeTrack?.kind === 'route-plan' &&
              (activeTrack.path.anchors.length < 2 || activeTrackMetrics === null) ? (
              <Stack
                direction="row"
                sx={{
                  width: '100%',
                  height: '100%',
                  alignItems: 'center',
                  textAlign: 'left',
                }}
              >
                <Box
                  aria-hidden
                  sx={{
                    width: 30,
                    height: 30,
                    ml: 0.5,
                    mr: 1,
                    flexShrink: 0,
                    display: 'grid',
                    placeItems: 'center',
                    color: 'action.active',
                  }}
                >
                  <KeyboardArrowUpIcon sx={{ fontSize: 20 }} />
                </Box>
                <Typography variant="body2" color="text.secondary">
                  <Trans>
                    Click the map to choose the route start and destination.
                  </Trans>
                </Typography>
              </Stack>
            ) : activeTrackMetrics !== null ? (
              <CompactTrackSummary
                showExpandIndicator
                metrics={activeTrackMetrics}
                profile={summaryProfile}
              />
            ) : null}
          </ButtonBase>
        </Paper>
      ) : null}

      <Box
        ref={navigationRef}
        id={smartphoneViewport ? mobileWorkspaceId : undefined}
        aria-hidden={smartphoneViewport && !mobileWorkspaceOpen}
        sx={{
          position: 'absolute',
          inset: smartphoneViewport ? 0 : undefined,
          // While comparing, the navigation is docked beside the grid, not floating.
          top: smartphoneViewport ? undefined : comparisonActive ? 0 : 6,
          left: smartphoneViewport ? undefined : comparisonActive ? 0 : 6,
          width: smartphoneViewport ? '100%' : undefined,
          height:
            smartphoneViewport || comparisonActive
              ? '100dvh'
              : desktopNavigationCollapsed
                ? 64
                : 'calc(100dvh - 12px)',
          zIndex: smartphoneViewport && !mobileWorkspaceOpen ? 3 : 4,
          display: 'flex',
          gap: 0,
          bgcolor: smartphoneViewport ? 'background.paper' : 'transparent',
          borderRight: comparisonActive ? 1 : 0,
          borderColor: 'divider',
          filter:
            smartphoneViewport || comparisonActive
              ? 'none'
              : desktopNavigationCollapsed
                ? 'drop-shadow(0 6px 9px rgba(0, 0, 0, 0.18))'
                : 'drop-shadow(0 8px 14px rgba(2, 48, 71, 0.2))',
          visibility: smartphoneViewport && !mobileWorkspaceOpen ? 'hidden' : 'visible',
          opacity: smartphoneViewport && !mobileWorkspaceOpen ? 0 : 1,
          pointerEvents: smartphoneViewport && !mobileWorkspaceOpen ? 'none' : 'auto',
          ...(smartphoneViewport && !mobileWorkspaceOpen
            ? {
                '& *': {
                  visibility: 'hidden',
                  pointerEvents: 'none',
                },
              }
            : {}),
          transition: (theme) =>
            theme.transitions.create(['height', 'filter', 'opacity'], {
              duration: theme.transitions.duration.short,
            }),
        }}
      >
        <Box
          aria-hidden={smartphoneViewport && auxiliaryOpen}
          sx={{
            display:
              (smartphoneViewport && !mobileWorkspaceOpen) || comparisonActive
                ? 'none'
                : 'block',
            visibility:
              smartphoneViewport && (!mobileWorkspaceOpen || auxiliaryOpen)
                ? 'hidden'
                : 'visible',
            pointerEvents:
              smartphoneViewport && (!mobileWorkspaceOpen || auxiliaryOpen)
                ? 'none'
                : 'auto',
          }}
        >
          <WorkspaceRail
            collapsed={desktopNavigationCollapsed}
            collapsedSummary={collapsedTrackSummary}
            collapsedControls={collapsedRoutePlanControls}
            squareEdges={smartphoneViewport}
            activeTab={activeTab}
            developerToolsOpen={developerDrawerOpen}
            developerMode={developerMode}
            aboutButtonRef={aboutTriggerRef}
            onOpenTracks={() => {
              handleSectionChange('tracks');
              handleNavigationCollapsedChange(false);
            }}
            onSectionChange={handleSectionChange}
            onActiveTabClick={() => {
              if (smartphoneViewport) {
                setMobileWorkspaceOpen(false);
                return;
              }
              handleNavigationCollapsedChange(true);
            }}
            onToggleDeveloperTools={() => {
              setDeveloperDrawerOpen(!developerDrawerOpen);
            }}
            onOpenAbout={() => {
              setAboutOpen(true);
            }}
            onOpenSettings={() => {
              setSettingsOpen(true);
            }}
            onOpenHelp={() => {
              setHelpOpen(true);
            }}
            onShare={() => {
              openMapShare(window.location.href, null);
            }}
            onToggleNavigation={() => {
              if (smartphoneViewport) {
                setMobileWorkspaceOpen(false);
                return;
              }
              handleNavigationCollapsedChange(!navigationCollapsed);
            }}
          />
        </Box>
        <Box
          ref={contextualSidebarRef}
          aria-hidden={auxiliaryOverlay && auxiliaryOpen}
          sx={{
            minWidth: 0,
            width: smartphoneViewport
              ? 'auto'
              : comparisonActive
                ? comparisonSidebarWidth
                : contextualSidebarWidths,
            maxWidth: desktopNavigationCollapsed
              ? 0
              : smartphoneViewport
                ? 'none'
                : comparisonActive
                  ? comparisonSidebarWidth
                  : contextualSidebarWidths,
            height: '100%',
            flex: smartphoneViewport ? 1 : '0 0 auto',
            opacity: desktopNavigationCollapsed ? 0 : 1,
            transform: desktopNavigationCollapsed
              ? 'translateX(-16px)'
              : 'translateX(0)',
            display: smartphoneViewport && !mobileWorkspaceOpen ? 'none' : 'block',
            pointerEvents:
              smartphoneViewport && !mobileWorkspaceOpen
                ? 'none'
                : desktopNavigationCollapsed || (auxiliaryOverlay && auxiliaryOpen)
                  ? 'none'
                  : 'auto',
            visibility:
              smartphoneViewport && !mobileWorkspaceOpen
                ? 'hidden'
                : desktopNavigationCollapsed || (auxiliaryOverlay && auxiliaryOpen)
                  ? 'hidden'
                  : 'visible',
            overflow: 'hidden',
            borderRadius: smartphoneViewport || comparisonActive ? 0 : '0 0 8px 0',
            transition: (theme) =>
              `${theme.transitions.create(['opacity', 'transform', 'max-width'], {
                duration: theme.transitions.duration.short,
              })}, visibility 0s linear ${desktopNavigationCollapsed ? '250ms' : '0ms'}`,
          }}
        >
          <WorkspaceSidebar
            activeTab={activeTab}
            auxiliaryOverlay={auxiliaryOverlay}
            collapsed={
              desktopNavigationCollapsed || (smartphoneViewport && !mobileWorkspaceOpen)
            }
            fullWidth={smartphoneViewport}
            onMarkerSortChange={handleMarkerSortChange}
            onTrackSortChange={handleTrackSortChange}
            onSatellitePaneOpenChange={setSatellitePaneOpen}
            onOpenActiveTrackDetails={handleOpenActiveTrackDetails}
            onShowMap={() => {
              setMobileWorkspaceOpen(false);
            }}
          />
        </Box>
        <Box
          sx={
            smartphoneViewport
              ? {
                  position: 'absolute',
                  inset: 0,
                  zIndex: 6,
                  display: !mobileWorkspaceOpen || !auxiliaryOpen ? 'none' : 'flex',
                  pointerEvents: mobileWorkspaceOpen && auxiliaryOpen ? 'auto' : 'none',
                  width: '100%',
                  height: '100%',
                }
              : auxiliaryOverlayViewport
                ? {
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: 64,
                    zIndex: 5,
                    display:
                      auxiliaryOpen && !desktopNavigationCollapsed ? 'flex' : 'none',
                    width: contextualSidebarWidths,
                  }
                : {
                    position: 'relative',
                    display:
                      auxiliaryOpen && !desktopNavigationCollapsed ? 'flex' : 'none',
                    height: '100%',
                    minHeight: 0,
                    flexShrink: 0,
                  }
          }
        >
          {trackDetailsOpen ? (
            <TrackDetailsPane
              mode={
                smartphoneViewport
                  ? 'mobile'
                  : auxiliaryOverlayViewport
                    ? 'overlay'
                    : 'adjacent'
              }
              onCollapse={() => {
                if (multiTrackDetailsExist && !smartphoneViewport) {
                  setMultiTrackDetailsDismissed(true);
                  return;
                }
                setMobileWorkspaceOpen(false);
              }}
              onClosed={() => {
                setMobileWorkspaceOpen(false);
              }}
            />
          ) : null}
          <Box
            id="satellite-results-pane"
            aria-hidden={!satelliteResultsOpen}
            sx={{
              display: satelliteResultsOpen ? 'flex' : 'none',
              height: '100%',
              minHeight: 0,
              overflow: 'hidden',
              width: auxiliaryOverlay ? '100%' : 'auto',
            }}
          />
        </Box>
        {!desktopNavigationCollapsed && !smartphoneViewport && !comparisonActive ? (
          <Tooltip
            describeChild
            title={
              <ShortcutTooltipTitle
                label={t`Hide navigation`}
                shortcut={{ action: 'toggle-navigation' }}
              />
            }
            placement="right"
          >
            <IconButton
              aria-label={t`Hide navigation`}
              data-testid="navigation-collapse-toggle"
              onClick={() => {
                handleNavigationCollapsedChange(true);
              }}
              size="small"
              sx={{
                position: 'absolute',
                zIndex: 5,
                top: 0,
                right: -35,
                width: 36,
                height: 64,
                bgcolor: appColors.surface.subtle,
                borderStyle: 'solid',
                borderWidth: 0,
                borderBottomWidth: 1,
                borderBottomColor: appColors.brand.sky,
                borderRadius: '0 8px 8px 0',
                boxShadow: 0,
                overflow: 'hidden',
                transition: (theme) =>
                  theme.transitions.create(['background-color', 'border-radius'], {
                    duration: theme.transitions.duration.short,
                    easing: theme.transitions.easing.easeInOut,
                  }),
                '&::after': {
                  content: '""',
                  position: 'absolute',
                  inset: 0,
                  zIndex: 1,
                  bgcolor: appColors.interaction.navigationHoverOverlay,
                  opacity: 0,
                  pointerEvents: 'none',
                  transition: (theme) =>
                    theme.transitions.create('opacity', {
                      duration: theme.transitions.duration.shorter,
                    }),
                },
                '&:hover': {
                  bgcolor: appColors.surface.subtle,
                  boxShadow: 0,
                  '&::after': { opacity: 1 },
                },
                '&.Mui-focusVisible': {
                  outline: `2px solid ${appColors.brand.amber}`,
                  outlineOffset: -2,
                },
                '& .MuiSvgIcon-root': {
                  position: 'relative',
                  zIndex: 2,
                },
                '@media (prefers-reduced-motion: reduce)': {
                  transition: 'none',
                  '&::after': { transition: 'none' },
                },
              }}
            >
              <ChevronLeftOutlinedIcon sx={{ fontSize: 20 }} />
            </IconButton>
          </Tooltip>
        ) : null}
      </Box>

      <AboutDialog
        geocodingProviderConfiguration={geocodingProviderConfiguration}
        mapProviderConfiguration={mapProviderConfiguration}
        open={aboutOpen}
        onClose={() => {
          setAboutOpen(false);
        }}
        triggerRef={aboutTriggerRef}
      />
      <HelpDialog
        open={helpOpen}
        smartphoneViewport={smartphoneViewport}
        onClose={() => {
          setHelpOpen(false);
        }}
        onStartTour={() => {
          setHelpOpen(false);
          setSettingsOpen(false);
          setTourStep(firstOnboardingTourStep);
        }}
      />
      <SettingsDialog
        developerMode={developerMode}
        komootElevation={komootElevation}
        locale={locale}
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
        }}
        onDeveloperModeChange={handleDeveloperModeChange}
        onKomootElevationChange={setKomootElevation}
        onLocaleChange={handleLocaleChange}
        storageUsage={storageUsage}
      />
      <MapShareDialog />
      <RemoteDeletionDialog />
      {tourStep === null ? null : (
        <OnboardingTour
          step={tourStep}
          smartphoneViewport={smartphoneViewport}
          onStepChange={setTourStep}
          onClose={finishTour}
        />
      )}
      {developerMode ? (
        <DeveloperDrawer
          open={developerDrawerOpen}
          onClose={() => {
            setDeveloperDrawerOpen(false);
          }}
          onTriggerFailure={() => {
            setControlledFailure(true);
          }}
        />
      ) : null}
    </Box>
  );
}

export function WorkspaceShell(props: WorkspaceShellProps) {
  return (
    <TracksWorkspaceProvider>
      <MarkersWorkspaceProvider>
        <SatelliteMosaicProvider>
          <WorkspaceShellContent {...props} />
        </SatelliteMosaicProvider>
      </MarkersWorkspaceProvider>
    </TracksWorkspaceProvider>
  );
}
