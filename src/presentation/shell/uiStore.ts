import { create } from 'zustand';

import {
  builtInBorderZoneSettings,
  type BorderZoneSettings,
} from '@/domain/borders/borderZones';
import type { MarkerSort } from '@/domain/markers/savedMarker';
import {
  defaultHikingTimePresetSettings,
  type HikingTimePresetSettings,
} from '@/domain/tracks/hikingTime';
import type { KomootElevationPreference, TrackSort } from '@/domain/tracks/localTrack';

import type { MapDebugOptions } from '@/presentation/map/mapTypes';

export type WorkspaceTab =
  'tracks' | 'satellite' | 'weather' | 'markers' | 'layers' | 'user';

export type TrackSection =
  'summary' | 'elevation' | 'climbs' | 'markers' | 'timing' | 'points' | 'metadata';

interface UiState {
  /** Hydrated by `main.tsx`; the shell saves every change. */
  readonly borderZoneSettings: BorderZoneSettings;
  readonly activeTab: WorkspaceTab;
  readonly developerDrawerOpen: boolean;
  readonly developerMode: boolean;
  readonly elevationGradeLegendDismissed: boolean;
  /** Hydrated by `main.tsx`; the shell saves every change. */
  readonly hikingTimePresets: HikingTimePresetSettings;
  readonly komootElevation: KomootElevationPreference;
  readonly mapDebugOptions: MapDebugOptions;
  readonly markerSort: MarkerSort;
  readonly trackSort: TrackSort;
  readonly trackSectionExpanded: Readonly<Partial<Record<TrackSection, boolean>>>;
  readonly mobileWorkspaceOpen: boolean;
  readonly navigationCollapsed: boolean;
  /** Defaults to true so the tour only auto-starts after `main.tsx` hydrates it. */
  readonly onboardingCompleted: boolean;
  readonly settingsOpen: boolean;
  readonly setBorderZoneSettings: (value: BorderZoneSettings) => void;
  readonly setActiveTab: (value: WorkspaceTab) => void;
  readonly setDeveloperDrawerOpen: (value: boolean) => void;
  readonly setDeveloperMode: (value: boolean) => void;
  readonly setElevationGradeLegendDismissed: (value: boolean) => void;
  readonly setHikingTimePresets: (value: HikingTimePresetSettings) => void;
  readonly setKomootElevation: (value: KomootElevationPreference) => void;
  readonly setMapDebugOptions: (value: MapDebugOptions) => void;
  readonly setMarkerSort: (value: MarkerSort) => void;
  readonly setTrackSort: (value: TrackSort) => void;
  readonly setTrackSectionExpanded: (section: TrackSection, expanded: boolean) => void;
  readonly setMobileWorkspaceOpen: (value: boolean) => void;
  readonly setNavigationCollapsed: (value: boolean) => void;
  readonly setOnboardingCompleted: (value: boolean) => void;
  readonly setSettingsOpen: (value: boolean) => void;
}

export const useUiStore = create<UiState>()((set) => ({
  borderZoneSettings: builtInBorderZoneSettings,
  activeTab: 'satellite',
  developerDrawerOpen: false,
  developerMode: false,
  elevationGradeLegendDismissed: false,
  hikingTimePresets: defaultHikingTimePresetSettings,
  komootElevation: 'ask',
  mapDebugOptions: {
    showCollisionBoxes: false,
    showTileBoundaries: false,
    showRouteSearch: false,
  },
  markerSort: 'created',
  trackSort: 'created',
  trackSectionExpanded: {},
  mobileWorkspaceOpen: false,
  navigationCollapsed: false,
  onboardingCompleted: true,
  settingsOpen: false,
  setBorderZoneSettings: (borderZoneSettings) => {
    set({ borderZoneSettings });
  },
  setActiveTab: (activeTab) => {
    set({ activeTab });
  },
  setDeveloperDrawerOpen: (developerDrawerOpen) => {
    set({ developerDrawerOpen });
  },
  setDeveloperMode: (developerMode) => {
    set({ developerMode });
  },
  setElevationGradeLegendDismissed: (elevationGradeLegendDismissed) => {
    set({ elevationGradeLegendDismissed });
  },
  setHikingTimePresets: (hikingTimePresets) => {
    set({ hikingTimePresets });
  },
  setKomootElevation: (komootElevation) => {
    set({ komootElevation });
  },
  setMapDebugOptions: (mapDebugOptions) => {
    set({ mapDebugOptions });
  },
  setMarkerSort: (markerSort) => {
    set({ markerSort });
  },
  setTrackSort: (trackSort) => {
    set({ trackSort });
  },
  setTrackSectionExpanded: (section, expanded) => {
    set((state) => ({
      trackSectionExpanded: { ...state.trackSectionExpanded, [section]: expanded },
    }));
  },
  setMobileWorkspaceOpen: (mobileWorkspaceOpen) => {
    set({ mobileWorkspaceOpen });
  },
  setNavigationCollapsed: (navigationCollapsed) => {
    set({ navigationCollapsed });
  },
  setOnboardingCompleted: (onboardingCompleted) => {
    set({ onboardingCompleted });
  },
  setSettingsOpen: (settingsOpen) => {
    set({ settingsOpen });
  },
}));
