import { useEffect, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';

import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import {
  buildBorderZones,
  largestBorderZoneKilometers,
} from '@/domain/borders/borderZones';
import { mapLayerStore } from '@/presentation/map/mapLayerStore';
import { useUiStore } from '@/presentation/shell/uiStore';

/** Below this zoom the viewport would need too many z10 border tiles. */
const minimumViewportZoom = 10;
const viewportSettleMs = 300;

/**
 * Draws border zones across the visible map while Layers › Border zones › Always show is
 * on, independent of any track. Track zones have their own owner in the layer controller.
 */
export function useViewportBorderZones(): void {
  const { borderLines, logger, mapLayers, mapViewport } = useRuntimeServices();
  const viewport = useSyncExternalStore(
    (listener) => mapViewport.subscribe(listener),
    () => mapViewport.getViewportSnapshot(),
  );
  const alwaysShow = useStore(
    mapLayerStore,
    (state) => state.borderZones && state.alwaysShowBorderZones,
  );
  const settings = useUiStore((state) => state.borderZoneSettings);

  useEffect(() => {
    if (
      !alwaysShow ||
      viewport === null ||
      viewport.zoom < minimumViewportZoom ||
      borderLines === null
    ) {
      mapLayers?.setBorderZones('viewport', null);
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      borderLines
        .linesInBounds(
          viewport.bounds,
          largestBorderZoneKilometers(settings) * 1_000,
          10,
          controller.signal,
        )
        .then((lines) => {
          // Lines come from the margin around the view. Zones are built only where they
          // reach the view grown by half its size, so a pan shows no missing zone pieces
          // before the next rebuild.
          const { west, south, east, north } = viewport.bounds;
          const halfWidth = (east - west) / 2;
          const halfHeight = (north - south) / 2;
          mapLayers?.setBorderZones(
            'viewport',
            buildBorderZones(lines, settings, {
              west: west - halfWidth,
              south: south - halfHeight,
              east: east + halfWidth,
              north: north + halfHeight,
            }),
          );
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          logger.log({ level: 'warn', name: 'map.border-zones.viewport-failed' });
          mapLayers?.setBorderZones('viewport', null);
        });
    }, viewportSettleMs);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [alwaysShow, borderLines, logger, mapLayers, settings, viewport]);

  useEffect(() => () => mapLayers?.setBorderZones('viewport', null), [mapLayers]);
}
