import { useEffect, useMemo, useRef, useState } from 'react';

import type {
  SnowForcingModel,
  SnowForcingSeries,
} from '@/application/ports/WeatherForecastGateway';
import {
  selectTrackSnowForcingLocations,
  trackWeatherDates,
  type TrackTimingRoute,
  type TrackWeatherLocation,
} from '@/application/weather/TrackWeatherForecast';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import { snowSeasonStartDate } from '@/domain/weather/pointSnowModel';
import { useWeatherRetryOnResume } from '@/presentation/weather/useWeatherRetryOnResume';

/** The snow models whose season weather the track's chart and cards read. */
export const trackSnowForcingModels = [
  'ecmwf_ifs',
  'icon_eu',
] as const satisfies readonly SnowForcingModel[];

type ForcingState =
  | { readonly status: 'ready'; readonly series: readonly SnowForcingSeries[] }
  | { readonly status: 'error' };
type ForcingStates = Partial<Record<SnowForcingModel, ForcingState>>;

const noForcing: ForcingStates = {};

/** The route's season weather per snow model. */
export interface TrackSnowForcing {
  /** Route locations whose model cells supply it; `series[index]` belongs to each. */
  readonly locations: readonly TrackWeatherLocation[];
  /** Undefined while a model loads. */
  readonly models: ForcingStates;
}

/**
 * Loads each snow model's season weather for the route while `active`, once per
 * forecast week. Each model loads on its own, so a failed model retries alone when the
 * app becomes visible again and never restarts a healthy one; collapsing or a new
 * route or week cancels what is still loading.
 */
export function useTrackSnowForcing(
  timingRoute: TrackTimingRoute,
  dates: readonly string[],
  active: boolean,
): TrackSnowForcing {
  const { snowForcing } = useRuntimeServices();
  const locations = useMemo(
    () => selectTrackSnowForcingLocations(timingRoute),
    [timingRoute],
  );
  const firstDate = dates[0] ?? '';
  const lastDate = dates.at(-1) ?? firstDate;
  const startDate = snowSeasonStartDate(firstDate);
  // The day after the last date, which a late passage may reach.
  const endDate = trackWeatherDates(lastDate)[1] ?? lastDate;
  const requestKey = [
    startDate,
    endDate,
    ...locations.map(({ coordinate }) => coordinate.join(',')),
  ].join(';');
  const [forcing, setForcing] = useState<{
    readonly key: string;
    readonly models: ForcingStates;
  }>({ key: '', models: noForcing });
  const current = forcing.key === requestKey ? forcing.models : noForcing;
  const inFlight = useRef(new Map<SnowForcingModel, AbortController>());

  useEffect(() => {
    const requests = inFlight.current;
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, [active, requestKey]);

  useEffect(() => {
    if (!active || locations.length === 0) return;
    const coordinates = locations.map(({ coordinate: [longitude, latitude] }) => ({
      longitude,
      latitude,
    }));
    for (const model of trackSnowForcingModels) {
      if (current[model] !== undefined || inFlight.current.has(model)) continue;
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
      snowForcing
        .fetchSnowForcing({ coordinates, model, startDate, endDate }, controller.signal)
        .then(
          (series) => {
            settle({ status: 'ready', series });
          },
          () => {
            settle({ status: 'error' });
          },
        );
    }
  }, [active, current, endDate, locations, requestKey, snowForcing, startDate]);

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

  return { locations, models: current };
}
