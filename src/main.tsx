import { I18nProvider } from '@lingui/react';
import { CssBaseline, ThemeProvider } from '@mui/material';
import { setWorkerUrl } from 'maplibre-gl';
import mapLibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'maplibre-gl/dist/maplibre-gl.css';
import { runApplicationBootstrap } from '@/bootstrap/runApplicationBootstrap';
import { registerPageLifecycleDisposal } from '@/bootstrap/registerPageLifecycleDisposal';
import { RuntimeServicesProvider } from '@/bootstrap/RuntimeServicesProvider';
import { WorkspaceErrorBoundary } from '@/presentation/shell/WorkspaceErrorBoundary';
import { WorkspaceShell } from '@/presentation/shell/WorkspaceShell';
import { TrackVideoRecorderPage } from '@/presentation/map/TrackVideoRecorderPage';
import { trackVideoRecorderJobId } from '@/presentation/map/trackVideoWindow';
import { activateAppLocale, appI18n } from '@/presentation/localization/appI18n';
import { resolveAppLocale } from '@/domain/localization/appLocale';
import { builtInBorderZoneSettings } from '@/domain/borders/borderZones';
import type { MarkerSort } from '@/domain/markers/savedMarker';
import {
  defaultHikingTimePresetSettings,
  type HikingTimePresetSettings,
} from '@/domain/tracks/hikingTime';
import type { KomootElevationPreference, TrackSort } from '@/domain/tracks/localTrack';
import { useUiStore } from '@/presentation/shell/uiStore';
import '@/presentation/styles/global.css';
import { createAppTheme } from '@/presentation/theme/createAppTheme';

setWorkerUrl(mapLibreWorkerUrl);

/** Set in the popup window that records a track video; null in the workspace. */
const trackVideoJobId = trackVideoRecorderJobId(window.location.search);

void runApplicationBootstrap(async (rootElement, services) => {
  const developerModeFromUrl =
    new URLSearchParams(window.location.search).get('developer') === '1';
  let developerMode = developerModeFromUrl;
  let navigationCollapsed = false;
  let elevationGradeLegendDismissed = false;
  let markerSort: MarkerSort = 'created';
  let trackSort: TrackSort = 'created';
  let trackSectionExpanded: Readonly<Record<string, boolean>> = {};
  let komootElevation: KomootElevationPreference = 'ask';
  let hikingTimePresets: HikingTimePresetSettings = defaultHikingTimePresetSettings;
  let borderZoneSettings = builtInBorderZoneSettings;
  // Unreadable settings must not reopen the tour on every visit.
  let onboardingCompleted = true;
  let locale = resolveAppLocale(null, navigator.languages);

  try {
    const preferences = await services.database.loadUiPreferences();
    developerMode = developerModeFromUrl || preferences.developerMode;
    navigationCollapsed = preferences.navigationCollapsed;
    elevationGradeLegendDismissed = preferences.elevationGradeLegendDismissed;
    markerSort = preferences.markerSort;
    trackSort = preferences.trackSort;
    trackSectionExpanded = preferences.trackSectionExpanded;
    komootElevation = preferences.komootElevation;
    onboardingCompleted = preferences.onboardingCompleted;
    locale = resolveAppLocale(preferences.locale, navigator.languages);
  } catch {
    services.logger.log({ level: 'warn', name: 'storage.settings.load-failed' });
  }
  try {
    hikingTimePresets = await services.database.loadHikingTimePresets();
  } catch {
    services.logger.log({ level: 'warn', name: 'storage.settings.load-failed' });
  }
  try {
    borderZoneSettings = await services.database.loadBorderZoneSettings();
  } catch {
    services.logger.log({ level: 'warn', name: 'storage.settings.load-failed' });
  }

  activateAppLocale(locale);

  useUiStore.setState({
    developerMode,
    navigationCollapsed,
    elevationGradeLegendDismissed,
    markerSort,
    trackSort,
    trackSectionExpanded,
    komootElevation,
    hikingTimePresets,
    borderZoneSettings,
    onboardingCompleted,
  });
  const root = createRoot(rootElement);
  const dispose = registerPageLifecycleDisposal(() => {
    root.unmount();
    services.dispose();
  });
  import.meta.hot?.dispose(dispose);
  root.render(
    <StrictMode>
      <I18nProvider i18n={appI18n}>
        <RuntimeServicesProvider services={services}>
          <ThemeProvider theme={createAppTheme()}>
            <CssBaseline />
            <WorkspaceErrorBoundary
              diagnostics={services.diagnostics}
              logger={services.logger}
            >
              {trackVideoJobId === null ? (
                <WorkspaceShell />
              ) : (
                <TrackVideoRecorderPage jobId={trackVideoJobId} />
              )}
            </WorkspaceErrorBoundary>
          </ThemeProvider>
        </RuntimeServicesProvider>
      </I18nProvider>
    </StrictMode>,
  );
});
