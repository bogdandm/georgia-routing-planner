import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import AddLocationAltIcon from '@mui/icons-material/AddLocationAlt';
import AddIcon from '@mui/icons-material/Add';
import AltRouteOutlinedIcon from '@mui/icons-material/AltRouteOutlined';
import ChevronLeftOutlinedIcon from '@mui/icons-material/ChevronLeftOutlined';
import GridViewOutlinedIcon from '@mui/icons-material/GridViewOutlined';
import LocationOnOutlinedIcon from '@mui/icons-material/LocationOnOutlined';
import MapOutlinedIcon from '@mui/icons-material/MapOutlined';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PlaylistAddCheckOutlinedIcon from '@mui/icons-material/PlaylistAddCheckOutlined';
import RefreshOutlinedIcon from '@mui/icons-material/RefreshOutlined';
import WbCloudyOutlinedIcon from '@mui/icons-material/WbCloudyOutlined';
import {
  Box,
  Button,
  ButtonBase,
  IconButton,
  Menu,
  MenuItem,
  Stack,
  ToggleButton,
  Tooltip,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';

import type { MarkerSort } from '@/domain/markers/savedMarker';
import type { TrackSort } from '@/domain/tracks/localTrack';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import { ShortcutTooltipTitle } from '@/presentation/KeyboardShortcutKeys';
import { LayersPanel } from '@/presentation/layers/LayersPanel';
import {
  cancelWeatherPointSelection,
  mapInteractionStore,
  refreshWeatherForecast,
  requestMapNavigation,
  requestMarkerPlacement,
  startWeatherPointSelection,
} from '@/presentation/map/mapInteractionStore';
import { mapLayerStore } from '@/presentation/map/mapLayerStore';
import { defaultGeorgiaCamera } from '@/presentation/map/mapTypes';
import {
  MarkersPanel,
  MarkerSortControl,
  useMarkersWorkspace,
} from '@/presentation/markers/MarkersWorkspace';
import { SatelliteBrowser } from '@/presentation/satellite-browser/SatelliteBrowser';
import { SatelliteMosaicBrowser } from '@/presentation/satellite-browser/SatelliteMosaicBrowser';
import {
  SatelliteComparisonPanel,
  SatelliteComparisonShortcut,
} from '@/presentation/satellite-browser/SatelliteComparison';
import {
  isComparisonOpen,
  satelliteCompareStore,
} from '@/presentation/satellite-browser/satelliteCompareStore';
import {
  useSatelliteMode,
  useSatelliteMosaic,
} from '@/presentation/satellite-browser/SatelliteMosaicProvider';
import type { WorkspaceTab } from '@/presentation/shell/uiStore';
import { appColors } from '@/presentation/theme/appColors';
import { TracksPanel, useTracksWorkspace } from '@/presentation/tracks/TracksWorkspace';
import { UserPanel } from '@/presentation/user/UserPanel';
import {
  WeatherPanel,
  type WeatherHeaderPoint,
} from '@/presentation/weather/WeatherPanel';
import {
  meteoblueForecastUrl,
  windyForecastUrl,
} from '@/presentation/weather/weatherForecastLinks';

interface WorkspaceSidebarProps {
  readonly activeTab: WorkspaceTab;
  readonly auxiliaryOverlay: boolean;
  readonly collapsed: boolean;
  readonly fullWidth: boolean;
  readonly onMarkerSortChange: (sort: MarkerSort) => Promise<boolean>;
  readonly onTrackSortChange: (sort: TrackSort) => Promise<boolean>;
  readonly onSatellitePaneOpenChange: (open: boolean) => void;
  readonly onShowMap: () => void;
  readonly onOpenActiveTrackDetails: () => void;
}

const sidebarTitles: Readonly<Record<WorkspaceTab, MessageDescriptor>> = {
  tracks: msg`Tracks`,
  satellite: msg`Satellite imagery`,
  weather: msg`Weather`,
  markers: msg`Markers`,
  layers: msg`Layers`,
  user: msg`User`,
};

const markerWeatherDates = [
  new Date(Date.UTC(2024, 0, 7)),
  new Date(Date.UTC(2024, 0, 8)),
  new Date(Date.UTC(2024, 0, 9)),
  new Date(Date.UTC(2024, 0, 10)),
  new Date(Date.UTC(2024, 0, 11)),
  new Date(Date.UTC(2024, 0, 12)),
  new Date(Date.UTC(2024, 0, 13)),
] as const;

/* eslint-disable -- Stable DOM and ARIA control tokens. */
const weatherForecastLinksMenuId = 'weather-forecast-links-menu';
const menuPopupType = 'menu' as const;
/* eslint-enable */

function WeatherLocationHeader({
  point,
  onShowMap,
}: {
  readonly point: WeatherHeaderPoint;
  readonly onShowMap: (() => void) | undefined;
}) {
  const { i18n, t } = useLingui();
  /* eslint-disable -- Intl option values are locale-independent formatting tokens. */
  const coordinateFormatter = useMemo(
    () =>
      new Intl.NumberFormat(i18n.locale, {
        minimumFractionDigits: 5,
        maximumFractionDigits: 5,
      }),
    [i18n.locale],
  );
  const elevationFormatter = useMemo(
    () =>
      new Intl.NumberFormat(i18n.locale, {
        style: 'unit',
        unit: 'meter',
        unitDisplay: 'short',
        maximumFractionDigits: 0,
      }),
    [i18n.locale],
  );
  /* eslint-enable */
  return (
    <ButtonBase
      aria-label={t`Center map on forecast location`}
      onClick={() => {
        requestMapNavigation(point.coordinate);
        onShowMap?.();
      }}
      sx={{
        minWidth: 0,
        px: 0.5,
        py: 0.25,
        borderRadius: 1,
        textAlign: 'left',
        transition: (theme) => theme.transitions.create('background-color'),
        '&:hover': { bgcolor: 'action.hover' },
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
      }}
    >
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', minWidth: 0 }}>
        <LocationOnOutlinedIcon
          aria-hidden
          sx={{ flexShrink: 0, fontSize: 18, color: 'text.secondary' }}
        />
        <Stack spacing={0} sx={{ minWidth: 0 }}>
          <Typography
            variant="body2"
            color={point.placeLabel === undefined ? 'text.secondary' : 'text.primary'}
            noWrap
            sx={{
              fontWeight: point.placeLabel === undefined ? 400 : 600,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {point.placeLabel ??
              `${coordinateFormatter.format(point.coordinate.latitude)}, ${coordinateFormatter.format(point.coordinate.longitude)}`}
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            noWrap
            aria-hidden={point.elevationMeters === undefined}
            sx={{
              visibility: point.elevationMeters === undefined ? 'hidden' : 'visible',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {point.elevationMeters === undefined
              ? '\u00a0'
              : elevationFormatter.format(Math.round(point.elevationMeters))}
          </Typography>
        </Stack>
      </Stack>
    </ButtonBase>
  );
}

export function WorkspaceSidebar({
  activeTab,
  auxiliaryOverlay,
  collapsed,
  fullWidth,
  onMarkerSortChange,
  onTrackSortChange,
  onSatellitePaneOpenChange,
  onOpenActiveTrackDetails,
  onShowMap,
}: WorkspaceSidebarProps) {
  const { i18n, t } = useLingui();
  const { mapDiagnostics, mapLayers, mapViewport, trailRouter } = useRuntimeServices();
  const subscribeToMap = useCallback(
    (listener: () => void) => mapDiagnostics.subscribe(listener),
    [mapDiagnostics],
  );
  const getMapSnapshot = useCallback(
    () => mapDiagnostics.getSnapshot(),
    [mapDiagnostics],
  );
  const mapSnapshot = useSyncExternalStore(
    subscribeToMap,
    getMapSnapshot,
    getMapSnapshot,
  );
  const subscribeToViewport = useCallback(
    (listener: () => void) => mapViewport.subscribe(listener),
    [mapViewport],
  );
  const getViewportSnapshot = useCallback(
    () => mapViewport.getViewportSnapshot(),
    [mapViewport],
  );
  const mapViewportSnapshot = useSyncExternalStore(
    subscribeToViewport,
    getViewportSnapshot,
    getViewportSnapshot,
  );
  const sidebarTitle = i18n._(sidebarTitles[activeTab]);
  const camera = mapSnapshot?.camera ?? defaultGeorgiaCamera;
  const searchAreaCoordinates = `${camera.latitude.toFixed(4)}, ${camera.longitude.toFixed(4)}`;
  const showSmartphoneMap = fullWidth ? onShowMap : undefined;
  const {
    loadState,
    openWeatherSettings,
    refreshWeather,
    weatherByMarkerId,
    weatherPreferences,
    weatherPreferencesReady,
    weatherWeekdays,
  } = useMarkersWorkspace();
  const markerWeatherLoading = [...weatherByMarkerId.values()].some(
    (weather) => weather.status === 'loading',
  );
  /* eslint-disable -- Intl options and punctuation are locale-independent tokens. */
  const markerWeatherWeekdayFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.locale, {
        weekday: 'short',
        timeZone: 'UTC',
      }),
    [i18n.locale],
  );
  const markerWeatherWeekdayLabel = weatherWeekdays
    .map((weekday) => markerWeatherWeekdayFormatter.format(markerWeatherDates[weekday]))
    .join(', ');
  /* eslint-enable */
  const markerWeatherSettingsLabel = !weatherPreferencesReady
    ? t`Loading marker weather settings`
    : weatherPreferences.weekdays.length === 0
      ? t`Marker weather settings. Forecast disabled`
      : t`Marker weather settings. Forecast days: ${markerWeatherWeekdayLabel}`;
  const { multiTrackMode, startRoutePlan, toggleMultiTrackMode } = useTracksWorkspace();
  const satelliteMode = useSatelliteMode();
  const { toggleMosaicMode } = useSatelliteMosaic();
  const comparisonActive =
    useStore(satelliteCompareStore, isComparisonOpen) && !fullWidth;
  const [weatherHeaderPoint, setWeatherHeaderPoint] =
    useState<WeatherHeaderPoint | null>(null);
  const [weatherForecastMenuAnchor, setWeatherForecastMenuAnchor] =
    useState<HTMLElement | null>(null);
  const weatherForecastMenuOpen =
    activeTab === 'weather' && weatherForecastMenuAnchor?.isConnected === true;
  const weatherPointSelectionActive = useStore(
    mapInteractionStore,
    (state) => state.weatherPointSelectionActive,
  );
  const weatherPointSelected = useStore(
    mapInteractionStore,
    (state) => state.selectedWeatherForecastPoint !== null,
  );
  const weatherMap = useStore(mapLayerStore, (state) => state.weatherMap);
  useEffect(() => {
    if (activeTab !== 'weather') cancelWeatherPointSelection();
  }, [activeTab]);
  const canCreateMarkers = mapViewportSnapshot !== null && loadState === 'ready';
  const markerCreationMessage =
    mapViewportSnapshot === null
      ? t`Map is unavailable`
      : loadState === 'failed'
        ? t`Saved markers are unavailable`
        : t`Saved markers are loading`;
  const startMarkerPlacement = () => {
    if (fullWidth) onShowMap();
    requestMarkerPlacement({ kind: 'saved-marker' });
  };
  const toggleWeatherPointSelection = () => {
    if (weatherPointSelectionActive) {
      cancelWeatherPointSelection();
      return;
    }
    startWeatherPointSelection();
    if (fullWidth) onShowMap();
  };
  const compactMarkersHeader = fullWidth && activeTab === 'markers';

  return (
    <Box
      component="aside"
      aria-label={t`${sidebarTitle} tools`}
      sx={{
        position: 'relative',
        // While comparing, the shell narrows the column; the sidebar fills it.
        width: fullWidth || comparisonActive ? '100%' : { xs: 420, xl: 464 },
        height: '100%',
        flexGrow: fullWidth ? 1 : 0,
        flexShrink: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.paper',
        borderRight: 1,
        borderColor: 'divider',
        borderRadius: 0,
        overflow: 'hidden',
        boxShadow: 'none',
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        sx={{
          display: compactMarkersHeader ? 'grid' : 'flex',
          gridTemplateColumns: compactMarkersHeader ? 'minmax(0, 1fr) auto' : undefined,
          gridTemplateRows: compactMarkersHeader ? 'auto auto' : undefined,
          columnGap: compactMarkersHeader ? 1 : undefined,
          rowGap: compactMarkersHeader ? 0.5 : undefined,
          alignItems: 'center',
          minHeight: 64,
          px: compactMarkersHeader ? 1 : 2,
          py: compactMarkersHeader ? 1 : 0,
          bgcolor: appColors.surface.subtle,
          borderBottom: `1px solid ${appColors.brand.sky}`,
          // Header actions use the primary ink; MUI icon and toggle buttons default to grey.
          '& .MuiIconButton-root:not(.Mui-disabled), & .MuiToggleButton-root:not(.Mui-disabled)':
            { color: 'primary.main' },
        }}
      >
        <Box
          sx={{
            minWidth: 0,
            gridColumn: compactMarkersHeader ? 1 : undefined,
            gridRow: compactMarkersHeader ? 1 : undefined,
          }}
        >
          <Typography component="h1" variant="h6" noWrap>
            {sidebarTitle}
          </Typography>
        </Box>
        {activeTab === 'weather' && weatherHeaderPoint !== null ? (
          <WeatherLocationHeader
            point={weatherHeaderPoint}
            onShowMap={showSmartphoneMap}
          />
        ) : null}
        <Box sx={{ display: compactMarkersHeader ? 'none' : undefined, flex: 1 }} />
        {activeTab === 'weather' ? (
          <Tooltip
            title={
              weatherMap.status === 'loading'
                ? t`Loading weather map`
                : weatherMap.enabled
                  ? t`Hide weather map`
                  : weatherMap.status === 'error'
                    ? t`Weather map is unavailable`
                    : t`Show weather map`
            }
          >
            <span>
              <ToggleButton
                size="small"
                value="weather-map"
                data-tour="weather-map-toggle"
                selected={weatherMap.enabled}
                disabled={mapLayers === null || weatherMap.status === 'loading'}
                aria-label={
                  weatherMap.enabled ? t`Hide weather map` : t`Show weather map`
                }
                onClick={() => {
                  void mapLayers?.setWeatherEnabled(!weatherMap.enabled);
                }}
              >
                <MapOutlinedIcon sx={{ fontSize: 20 }} />
              </ToggleButton>
            </span>
          </Tooltip>
        ) : null}
        {activeTab === 'weather' ? (
          <>
            <Tooltip
              describeChild
              title={
                <ShortcutTooltipTitle
                  label={
                    weatherPointSelectionActive
                      ? t`Cancel forecast point selection`
                      : t`Select a forecast point on the map`
                  }
                  shortcut={{ action: 'select-forecast-point' }}
                />
              }
            >
              <ToggleButton
                size="small"
                value="weather-point"
                data-tour="weather-point-toggle"
                selected={weatherPointSelectionActive}
                aria-label={
                  weatherPointSelectionActive
                    ? t`Cancel forecast point selection`
                    : t`Select forecast point`
                }
                onClick={toggleWeatherPointSelection}
              >
                <AddLocationAltIcon sx={{ fontSize: 20 }} />
              </ToggleButton>
            </Tooltip>
            <Tooltip title={t`Refresh forecast`}>
              <span>
                <IconButton
                  size="small"
                  aria-label={t`Refresh forecast`}
                  disabled={!weatherPointSelected}
                  onClick={refreshWeatherForecast}
                  // Matches the adjacent map and point-selection toggles.
                  sx={{ p: '7px', border: 1, borderColor: 'divider', borderRadius: 1 }}
                >
                  <RefreshOutlinedIcon sx={{ fontSize: 20 }} />
                </IconButton>
              </span>
            </Tooltip>
            <IconButton
              size="small"
              aria-controls={
                weatherForecastMenuOpen ? weatherForecastLinksMenuId : undefined
              }
              aria-expanded={weatherForecastMenuOpen}
              aria-haspopup={menuPopupType}
              aria-label={t`More weather actions`}
              data-tour="weather-more-actions"
              disabled={weatherHeaderPoint === null}
              onClick={(event) => {
                setWeatherForecastMenuAnchor(event.currentTarget);
              }}
            >
              <MoreVertIcon sx={{ fontSize: 20 }} />
            </IconButton>
            <Menu
              anchorEl={weatherForecastMenuOpen ? weatherForecastMenuAnchor : null}
              id={weatherForecastLinksMenuId}
              open={weatherForecastMenuOpen}
              onClose={() => {
                setWeatherForecastMenuAnchor(null);
              }}
            >
              {weatherHeaderPoint === null ? null : (
                <>
                  <MenuItem
                    component="a"
                    href={meteoblueForecastUrl(weatherHeaderPoint.coordinate)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      setWeatherForecastMenuAnchor(null);
                    }}
                  >
                    <Trans>Open meteoblue.com</Trans>
                    <OpenInNewIcon sx={{ ml: 1, fontSize: 20 }} />
                  </MenuItem>
                  <MenuItem
                    component="a"
                    href={windyForecastUrl(weatherHeaderPoint.coordinate)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      setWeatherForecastMenuAnchor(null);
                    }}
                  >
                    <Trans>Open windy.com</Trans>
                    <OpenInNewIcon sx={{ ml: 1, fontSize: 20 }} />
                  </MenuItem>
                </>
              )}
            </Menu>
          </>
        ) : null}
        {activeTab === 'satellite' && !comparisonActive && !fullWidth ? (
          <SatelliteComparisonShortcut />
        ) : null}
        {activeTab === 'satellite' && !comparisonActive ? (
          <Tooltip
            title={
              satelliteMode === 'mosaic'
                ? t`Return to individual Sentinel scenes`
                : t`Switch to Sentinel Mosaic`
            }
          >
            <ToggleButton
              size="small"
              value="mosaic"
              data-tour="satellite-mosaic"
              selected={satelliteMode === 'mosaic'}
              aria-label={t`Mosaic`}
              aria-pressed={satelliteMode === 'mosaic'}
              sx={{ gap: 0.75 }}
              onClick={() => {
                if (satelliteMode === 'scene') onSatellitePaneOpenChange(false);
                toggleMosaicMode();
              }}
            >
              <GridViewOutlinedIcon
                sx={{ fontSize: 20, transform: 'translateY(-1px)' }}
              />
              <Trans>Mosaic</Trans>
            </ToggleButton>
          </Tooltip>
        ) : null}
        {activeTab === 'markers' ? (
          <Stack
            direction="row"
            spacing={compactMarkersHeader ? 0.5 : 1}
            data-tour="markers-header-actions"
            sx={{
              alignItems: 'center',
              minWidth: 0,
              gridColumn: compactMarkersHeader ? '1 / -1' : undefined,
              gridRow: compactMarkersHeader ? 2 : undefined,
              ml: compactMarkersHeader ? '0 !important' : undefined,
            }}
          >
            {/* Refresh belongs to marker weather, so it hugs the weekday button and keeps
                a wider gap before the marker actions. */}
            <Stack
              direction="row"
              sx={{ alignItems: 'center', pr: compactMarkersHeader ? 0 : 1 }}
            >
              <Tooltip
                title={
                  !weatherPreferencesReady
                    ? t`Loading marker weather settings`
                    : weatherPreferences.weekdays.length === 0
                      ? t`Marker weather is disabled`
                      : t`Marker weather settings`
                }
              >
                <Button
                  size="small"
                  color={
                    weatherPreferences.weekdays.length === 0 ? 'inherit' : 'primary'
                  }
                  disabled={!weatherPreferencesReady}
                  aria-label={markerWeatherSettingsLabel}
                  startIcon={<WbCloudyOutlinedIcon sx={{ fontSize: 20 }} />}
                  sx={{
                    minWidth: 0,
                    px: compactMarkersHeader ? 0 : 1,
                    whiteSpace: 'nowrap',
                    '& .MuiButton-startIcon': compactMarkersHeader
                      ? { ml: 0, mr: 0.75 }
                      : undefined,
                  }}
                  onClick={openWeatherSettings}
                >
                  {weatherPreferencesReady ? markerWeatherWeekdayLabel : ''}
                </Button>
              </Tooltip>
              {weatherPreferencesReady && weatherWeekdays.length > 0 ? (
                <Tooltip title={t`Refresh marker weather`}>
                  <span>
                    <IconButton
                      size="small"
                      aria-label={t`Refresh marker weather`}
                      disabled={loadState !== 'ready' || markerWeatherLoading}
                      onClick={refreshWeather}
                    >
                      <RefreshOutlinedIcon sx={{ fontSize: 20 }} />
                    </IconButton>
                  </span>
                </Tooltip>
              ) : null}
            </Stack>
            {compactMarkersHeader ? <Box aria-hidden sx={{ flex: 1 }} /> : null}
            <Tooltip
              describeChild
              title={
                canCreateMarkers ? (
                  <ShortcutTooltipTitle
                    label={t`Place a marker on the map`}
                    shortcut={{ action: 'place-marker' }}
                  />
                ) : (
                  markerCreationMessage
                )
              }
            >
              <span>
                <Button
                  disabled={!canCreateMarkers}
                  size="small"
                  variant="contained"
                  startIcon={<AddIcon />}
                  onClick={startMarkerPlacement}
                >
                  <Trans>New marker</Trans>
                </Button>
              </span>
            </Tooltip>
            <MarkerSortControl onMarkerSortChange={onMarkerSortChange} />
          </Stack>
        ) : activeTab === 'tracks' ? (
          <>
            <Tooltip
              title={
                multiTrackMode
                  ? t`Exit multi-track selection`
                  : t`Select multiple tracks`
              }
            >
              <ToggleButton
                size="small"
                value="multi-track"
                data-tour="multi-track-toggle"
                aria-label={t`Select multiple tracks`}
                selected={multiTrackMode}
                onClick={() => {
                  void toggleMultiTrackMode();
                }}
              >
                <PlaylistAddCheckOutlinedIcon sx={{ fontSize: 20 }} />
              </ToggleButton>
            </Tooltip>
            <Tooltip
              describeChild
              title={
                trailRouter === null ? (
                  t`Route planning is unavailable because map routing data is not configured`
                ) : (
                  <ShortcutTooltipTitle
                    label={t`Plan a route on the map`}
                    shortcut={{ action: 'new-track' }}
                  />
                )
              }
            >
              <span data-tour="plan-route">
                <Button
                  disabled={trailRouter === null}
                  size="small"
                  variant="contained"
                  startIcon={<AltRouteOutlinedIcon />}
                  onClick={() => {
                    startRoutePlan();
                  }}
                >
                  <Trans>Plan route</Trans>
                </Button>
              </span>
            </Tooltip>
          </>
        ) : null}
        {fullWidth ? (
          <IconButton
            aria-label={t`Show map`}
            sx={{
              gridColumn: compactMarkersHeader ? 2 : undefined,
              gridRow: compactMarkersHeader ? 1 : undefined,
            }}
            onClick={onShowMap}
          >
            <ChevronLeftOutlinedIcon />
          </IconButton>
        ) : null}
      </Stack>
      <Box
        data-tour="sidebar-content"
        sx={{
          minHeight: 0,
          flex: 1,
          overflowX: 'hidden',
          overflowY:
            activeTab === 'tracks' || activeTab === 'weather' ? 'hidden' : 'auto',
        }}
      >
        <Box
          sx={{
            display: activeTab === 'tracks' ? 'block' : 'none',
            height: '100%',
          }}
        >
          <TracksPanel
            onOpenActiveDetails={onOpenActiveTrackDetails}
            onTrackSortChange={onTrackSortChange}
          />
        </Box>
        <Box sx={{ display: activeTab === 'satellite' ? 'block' : 'none' }}>
          {comparisonActive ? <SatelliteComparisonPanel /> : null}
          {/* The search session stays mounted under the comparison panel. */}
          <Box sx={{ display: comparisonActive ? 'none' : 'block' }}>
            {satelliteMode === 'mosaic' ? (
              <SatelliteMosaicBrowser onShowMap={showSmartphoneMap} />
            ) : (
              <SatelliteBrowser
                active={activeTab === 'satellite'}
                auxiliaryOverlay={auxiliaryOverlay}
                fallbackCoordinates={searchAreaCoordinates}
                onPaneOpenChange={onSatellitePaneOpenChange}
                onShowMap={showSmartphoneMap}
              />
            )}
          </Box>
        </Box>
        <Box
          sx={{
            display: activeTab === 'weather' ? 'block' : 'none',
            height: '100%',
          }}
        >
          <WeatherPanel
            sidebarCollapsed={collapsed}
            onSelectedPointChange={setWeatherHeaderPoint}
          />
        </Box>
        <Box sx={{ display: activeTab === 'markers' ? 'block' : 'none' }}>
          <MarkersPanel
            {...(showSmartphoneMap === undefined
              ? {}
              : { onMarkerSelected: showSmartphoneMap })}
          />
        </Box>
        <Box sx={{ display: activeTab === 'layers' ? 'block' : 'none' }}>
          <LayersPanel />
        </Box>
        {activeTab === 'user' ? (
          <Box data-tour="user-panel">
            <UserPanel />
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
