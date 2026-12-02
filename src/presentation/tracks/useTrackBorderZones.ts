import { useEffect, useState } from 'react';
import { useStore } from 'zustand';

import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import {
  borderZoneCrossings,
  borderZoneProximityMeters,
  buildBorderZones,
  densifyTrack,
  isNearBorder,
  largestBorderZoneKilometers,
  type BorderZoneCollection,
  type BorderZoneSettings,
} from '@/domain/borders/borderZones';
import type { TrackCoordinate } from '@/domain/tracks/gpx';
import { mapLayerStore } from '@/presentation/map/mapLayerStore';
import { useUiStore } from '@/presentation/shell/uiStore';

/** The active track against state border zones; `entered` lists zone countries in order. */
export type TrackBorderZoneCheck =
  | { readonly status: 'off' }
  | { readonly status: 'checking' }
  | { readonly status: 'clear' }
  | { readonly status: 'near'; readonly entered: readonly (string | null)[] }
  | { readonly status: 'failed' };

type TrackSegments = readonly (readonly TrackCoordinate[])[];

interface ComputedBorderZones {
  readonly segments: TrackSegments;
  readonly settings: BorderZoneSettings;
  readonly check: TrackBorderZoneCheck;
  readonly zones: BorderZoneCollection | null;
}

const sampleSpacingMeters = 50;
/** Route planning edits the path on every click; wait until it settles. */
const checkDelayMs = 300;

/**
 * Checks the active track against the border zones it comes near and pushes those zones
 * to the map while Layers › Border zones is on. The entry warning ignores that toggle.
 * A cheap z8 pass rules out tracks farther than 15 km (or the widest zone) from any
 * border before the z10 zones are built.
 */
export function useTrackBorderZones(
  segments: TrackSegments | null,
): TrackBorderZoneCheck {
  const { borderLines, logger, mapLayers } = useRuntimeServices();
  const settings = useUiStore((state) => state.borderZoneSettings);
  const showOnMap = useStore(mapLayerStore, (state) => state.borderZones);
  const [computed, setComputed] = useState<ComputedBorderZones | null>(null);
  const active =
    segments !== null &&
    borderLines !== null &&
    segments.some((segment) => segment.length > 0);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const settle = (
      check: TrackBorderZoneCheck,
      zones: BorderZoneCollection | null,
    ) => {
      setComputed({ segments, settings, check, zones });
    };
    const timeout = setTimeout(() => {
      const samples = densifyTrack(segments, sampleSpacingMeters);
      const marginMeters = Math.max(
        borderZoneProximityMeters,
        largestBorderZoneKilometers(settings) * 1_000,
      );
      void (async () => {
        try {
          const coarse = await borderLines.linesNearSamples(
            samples,
            marginMeters,
            8,
            controller.signal,
          );
          if (!isNearBorder(samples, coarse, settings)) {
            settle({ status: 'clear' }, null);
            return;
          }
          const fine = await borderLines.linesNearSamples(
            samples,
            marginMeters,
            10,
            controller.signal,
          );
          const zones = buildBorderZones(fine, settings);
          const { entered, entries } = borderZoneCrossings(samples, zones);
          // Entry points ride in the zone collection: the map marks them with a
          // warning triangle that reveals the entry alert.
          settle(
            { status: 'near', entered },
            {
              type: 'FeatureCollection',
              features: [
                ...zones.features,
                ...entries.map((coordinate) => ({
                  type: 'Feature' as const,
                  geometry: { type: 'Point' as const, coordinates: [...coordinate] },
                  properties: { country: null },
                })),
              ],
            },
          );
        } catch {
          if (controller.signal.aborted) return;
          logger.log({ level: 'warn', name: 'tracks.border-zones.failed' });
          settle({ status: 'failed' }, null);
        }
      })();
    }, checkDelayMs);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [active, borderLines, logger, segments, settings]);

  // While a changed track is rechecked the map keeps its previous zones, so planning
  // edits do not make them flicker.
  const zones = active ? (computed?.zones ?? null) : null;
  useEffect(() => {
    mapLayers?.setBorderZones('track', showOnMap ? zones : null);
    return () => {
      mapLayers?.setBorderZones('track', null);
    };
  }, [mapLayers, showOnMap, zones]);

  if (!active) return { status: 'off' };
  return computed !== null &&
    computed.segments === segments &&
    computed.settings === settings
    ? computed.check
    : { status: 'checking' };
}
