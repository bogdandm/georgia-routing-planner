import { useEffect, useMemo, useRef, useState } from 'react';

import type { SnowForcingModel } from '@/application/ports/WeatherForecastGateway';
import {
  loadSnowHistory,
  snowClearance,
  type SnowHistory,
} from '@/application/weather/snowHistory';
import {
  selectTrackSnowDepthLocations,
  selectTrackSnowForcingLocations,
  simulateTrackSnowDepth,
  trackSnowElevations,
  trackWeatherDates,
  type TrackSnowHistories,
  type TrackTimingRoute,
  type TrackWeatherLocation,
} from '@/application/weather/TrackWeatherForecast';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import { useWeatherRetryOnResume } from '@/presentation/weather/useWeatherRetryOnResume';

/** The snow models whose season weather the track's chart and cards read. */
export const trackSnowForcingModels = [
  'ecmwf_ifs',
  'icon_eu',
] as const satisfies readonly SnowForcingModel[];

type ForcingState =
  | { readonly status: 'ready'; readonly series: readonly SnowHistory[] }
  | { readonly status: 'error' };
type ForcingStates = Partial<Record<SnowForcingModel, ForcingState>>;

const noForcing: ForcingStates = {};

const noGlaciers: readonly boolean[] = [];

export interface TrackSnowForcing {
  readonly chartLocations: readonly TrackWeatherLocation[];
  /** Undefined while loading, null on failure. IFS also covers the forecast cards. */
  readonly models: Readonly<
    Record<SnowForcingModel, TrackSnowHistories | null | undefined>
  >;
}

function useSnowHistories(
  model: ForcingState | undefined,
  locations: readonly TrackWeatherLocation[],
  forcingLocations: readonly TrackWeatherLocation[],
  firstDate: string,
  mask: readonly boolean[] | undefined,
) {
  return useMemo(() => {
    if (model === undefined || mask === undefined) return undefined;
    return model.status === 'error'
      ? null
      : simulateTrackSnowDepth(
          locations,
          forcingLocations,
          model.series,
          firstDate,
          mask,
        );
  }, [firstDate, forcingLocations, locations, mask, model]);
}

/**
 * Loads each snow model's season weather for the route while `active`, once per
 * forecast week. Each model loads on its own, so a failed model retries alone when the
 * app becomes visible again and never restarts a healthy one; collapsing or a new
 * route or week cancels what is still loading.
 */
export function useTrackSnowForcing(
  timingRoute: TrackTimingRoute,
  cardLocations: readonly TrackWeatherLocation[],
  dates: readonly string[],
  active: boolean,
): TrackSnowForcing {
  const { glaciers, snowForcing, snowGrid } = useRuntimeServices();
  const locations = useMemo(
    () => selectTrackSnowForcingLocations(timingRoute),
    [timingRoute],
  );
  const chartLocations = useMemo(
    () => selectTrackSnowDepthLocations(timingRoute),
    [timingRoute],
  );
  // Chart locations lead so the same mask also applies to ICON's chart-only runs.
  const samples = useMemo(
    () => [...chartLocations, ...cardLocations],
    [cardLocations, chartLocations],
  );
  const maskKey = samples.map(({ coordinate }) => coordinate.join(',')).join(';');
  const [surface, setSurface] = useState<{
    readonly key: string;
    readonly mask: readonly boolean[];
  }>();
  const mask =
    glaciers === null
      ? noGlaciers
      : surface?.key === maskKey
        ? surface.mask
        : undefined;
  useEffect(() => {
    if (!active || locations.length === 0 || glaciers === null || mask !== undefined)
      return;
    const controller = new AbortController();
    const coordinates = samples.map(({ coordinate: [longitude, latitude] }) => ({
      longitude,
      latitude,
    }));
    glaciers.glacierMask(coordinates, controller.signal).then(
      (values) => {
        if (!controller.signal.aborted) setSurface({ key: maskKey, mask: values });
      },
      () => {
        if (!controller.signal.aborted) setSurface({ key: maskKey, mask: noGlaciers });
      },
    );
    return () => {
      controller.abort();
    };
  }, [active, glaciers, locations.length, mask, maskKey, samples]);

  const firstDate = dates[0] ?? '';
  const lastDate = dates.at(-1) ?? firstDate;
  // The day after the last date, which a late passage may reach.
  const endDate = trackWeatherDates(lastDate)[1] ?? lastDate;
  // Replanning may move the card samples, not the cells or their forecast week.
  const requestKey = [
    firstDate,
    endDate,
    ...locations.map(({ coordinate }) => coordinate.join(',')),
  ].join(';');
  const [forcing, setForcing] = useState<{
    readonly key: string;
    readonly models: ForcingStates;
  }>({ key: '', models: noForcing });
  const current = forcing.key === requestKey ? forcing.models : noForcing;
  // A new pace can move a checkpoint hour off ice or higher up its cell. Keep the
  // week's observations unless that cell now needs a longer history. An unresolved
  // land cell already exhausted the available archive.
  const pending = useMemo(() => {
    const result: Partial<Record<SnowForcingModel, typeof cells>> = {};
    if (mask === undefined || locations.length === 0) return result;
    const elevations = trackSnowElevations(samples, locations, mask);
    const cells = locations.map(({ coordinate: [longitude, latitude] }, index) => ({
      index,
      coordinate: { longitude, latitude },
      elevation: elevations[index] ?? null,
    }));
    for (const model of trackSnowForcingModels) {
      const loaded = current[model];
      if (loaded === undefined) result[model] = cells;
      else if (loaded.status === 'ready') {
        const changed = cells.filter(({ index, elevation }) => {
          if (elevation === null) return false;
          const cell = loaded.series[index];
          if (cell?.checkedElevation == null) return true;
          return (
            elevation > cell.checkedElevation &&
            cell.cover === 'seasonal' &&
            snowClearance(cell, elevation, firstDate, false).cover === 'unknown'
          );
        });
        if (changed.length > 0) result[model] = changed;
      }
    }
    return result;
  }, [current, firstDate, locations, mask, samples]);
  const inFlight = useRef(new Map<SnowForcingModel, AbortController>());

  useEffect(() => {
    const requests = inFlight.current;
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, [active, requestKey]);

  useEffect(() => {
    if (!active) return;
    for (const model of trackSnowForcingModels) {
      const cells = pending[model];
      if (cells === undefined || inFlight.current.has(model)) continue;
      const coordinates = cells.map((cell) => cell.coordinate);
      const elevations = cells.map((cell) => cell.elevation);
      const loaded = current[model];
      const controller = new AbortController();
      inFlight.current.set(model, controller);
      const settle = (state: ForcingState) => {
        if (controller.signal.aborted) return;
        inFlight.current.delete(model);
        setForcing((existing) => ({
          key: requestKey,
          models: {
            ...(existing.key === requestKey ? existing.models : noForcing),
            [model]: state,
          },
        }));
      };
      loadSnowHistory(
        snowForcing,
        snowGrid,
        { coordinates, model, firstDate, endDate, elevations },
        controller.signal,
      ).then(
        (series) => {
          if (controller.signal.aborted) return;
          if (loaded?.status !== 'ready') {
            settle({ status: 'ready', series });
            return;
          }
          const updated = loaded.series.slice();
          for (const [row, value] of series.entries()) {
            const cell = cells[row];
            if (cell !== undefined) updated[cell.index] = value;
          }
          settle({ status: 'ready', series: updated });
        },
        () => {
          if (loaded?.status !== 'ready') {
            settle({ status: 'error' });
            return;
          }
          // A failed refinement keeps the week's cells; the raised samples show fresh
          // snow only.
          const updated = loaded.series.slice();
          for (const cell of cells) {
            const old = updated[cell.index];
            if (cell.elevation === null || old === undefined) continue;
            updated[cell.index] = {
              ...old,
              checkedElevation: cell.elevation,
              cover: 'unknown',
              start: null,
            };
          }
          settle({ status: 'ready', series: updated });
        },
      );
    }
  }, [active, current, endDate, firstDate, pending, requestKey, snowForcing, snowGrid]);

  useWeatherRetryOnResume(
    active &&
      trackSnowForcingModels.some((model) => current[model]?.status === 'error'),
    () => {
      // Clearing a failed model lets the loader request it again.
      setForcing((existing) => {
        if (existing.key !== requestKey) return existing;
        const models: Partial<Record<SnowForcingModel, ForcingState>> = {};
        for (const model of trackSnowForcingModels) {
          const state = existing.models[model];
          if (state?.status === 'ready') models[model] = state;
        }
        return { key: requestKey, models };
      });
    },
  );

  const ifs = useSnowHistories(
    pending.ecmwf_ifs ? undefined : current.ecmwf_ifs,
    samples,
    locations,
    firstDate,
    mask,
  );
  const icon = useSnowHistories(
    pending.icon_eu ? undefined : current.icon_eu,
    chartLocations,
    locations,
    firstDate,
    mask,
  );
  return { chartLocations, models: { ecmwf_ifs: ifs, icon_eu: icon } };
}
