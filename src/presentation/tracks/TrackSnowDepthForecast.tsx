import AcUnitOutlinedIcon from '@mui/icons-material/AcUnitOutlined';
import { useLingui } from '@lingui/react/macro';
import { Box, Paper, Skeleton, Typography } from '@mui/material';
import { useEffect, useEffectEvent, useMemo, useState, type ReactElement } from 'react';

import type {
  SnowForcingModel,
  SnowForcingSeries,
} from '@/application/ports/WeatherForecastGateway';
import {
  selectTrackSnowDepthLocations,
  selectTrackSnowForcingLocations,
  simulateTrackSnowDepth,
  snowSeasonStartDate,
  trackRouteLocationAt,
  trackSnowDepthAlongRoute,
  trackWeatherDates,
  type TrackSnowDepthHistory,
  type TrackSnowDepthSample,
  type TrackTimingRoute,
} from '@/application/weather/TrackWeatherForecast';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import { requestMapNavigation } from '@/presentation/map/mapInteractionStore';
import { appColors } from '@/presentation/theme/appColors';
import { formatTrackDistance } from '@/presentation/tracks/trackFormatters';
import {
  formatWeatherSnowDepthCentimetres,
  hasVisibleWeatherSnowDepth,
} from '@/presentation/weather/weatherFormatters';
import { useWeatherRetryOnResume } from '@/presentation/weather/useWeatherRetryOnResume';

/** Outer height of a stacked forecast card, which the chart matches. */
const chartHeight = 58;
/** The plot fills the card inside its 1 px border. */
const plotHeight = chartHeight - 2;
/** Line height of the 10 px depth, distance, and legend labels. */
const labelHeight = 14;
/** Room above the deepest snow, which holds its label and the legend. */
const topGap = labelHeight;
/** Grid steps in kilometres; tenths keep a scale on routes of a kilometre or less. */
const kilometreSteps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500] as const;
const maximumTicks = 6;

const snowForcingModels = [
  'ecmwf_ifs',
  'icon_eu',
] as const satisfies readonly SnowForcingModel[];

type ForcingState =
  | { readonly status: 'ready'; readonly series: readonly SnowForcingSeries[] }
  | { readonly status: 'error' };
type ForcingStates = Partial<Record<SnowForcingModel, ForcingState>>;

const noForcing: ForcingStates = {};

interface SnowDepthLine {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  /** A dashed reference is drawn over the chart but outside the models' spread. */
  readonly dashed: boolean;
  /** At least two samples ordered by distance. */
  readonly samples: readonly TrackSnowDepthSample[];
}

/** Linear between samples, which are ordered by distance; null outside them. */
function snowDepthAt(
  samples: readonly TrackSnowDepthSample[],
  distanceMeters: number,
): number | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (
    first === undefined ||
    last === undefined ||
    distanceMeters < first.distanceMeters ||
    distanceMeters > last.distanceMeters
  ) {
    return null;
  }
  const afterIndex = samples.findIndex(
    (sample) => sample.distanceMeters >= distanceMeters,
  );
  const after = samples[afterIndex];
  const before = samples[afterIndex - 1] ?? after;
  if (after === undefined || before === undefined) return null;
  const span = after.distanceMeters - before.distanceMeters;
  const fraction = span <= 0 ? 1 : (distanceMeters - before.distanceMeters) / span;
  return before.snowDepthCm + (after.snowDepthCm - before.snowDepthCm) * fraction;
}

/**
 * Snow depth along the route by distance, edge to edge inside a forecast-card frame:
 * one solid line per model with their spread shaded, a dashed reference, whole-
 * kilometre grid lines, the deepest and shallowest snow labelled, a legend, and a
 * hover readout. Hovering traces the route distance on the map and a click goes to it.
 */
function SnowDepthChart({
  lines,
  routeDistanceMeters,
  onHoverDistance,
  onSelectDistance,
}: {
  readonly lines: readonly SnowDepthLine[];
  readonly routeDistanceMeters: number;
  readonly onHoverDistance: (distanceMeters: number | null) => void;
  readonly onSelectDistance: (distanceMeters: number) => void;
}): ReactElement {
  const { i18n, t } = useLingui();
  const [hoverDistance, setHoverDistance] = useState<number | null>(null);
  // A chart that disappears under the pointer, such as on a snow-free date chosen by
  // keyboard, gets no pointer leave, so its trace is cleared as it unmounts.
  const clearHoverTrace = useEffectEvent(() => {
    if (hoverDistance !== null) onHoverDistance(null);
  });
  useEffect(
    () => () => {
      clearHoverTrace();
    },
    [],
  );
  const allSamples = lines.flatMap((line) => line.samples);
  const depths = allSamples.map((sample) => sample.snowDepthCm);
  const maximumCm = Math.max(...depths);
  const minimumCm = Math.min(...depths);
  const first = Math.min(...allSamples.map((sample) => sample.distanceMeters));
  const last = Math.max(...allSamples.map((sample) => sample.distanceMeters));
  /** The deepest snow sits `topGap` below the top; zero is the bottom edge. */
  const depthY = (snowDepthCm: number) =>
    plotHeight - (snowDepthCm / maximumCm) * (plotHeight - topGap);
  const point = (distanceMeters: number, snowDepthCm: number) =>
    `${String(distanceMeters)} ${String(depthY(snowDepthCm))}`;
  const solid = lines.filter((line) => !line.dashed);
  // Two models shade the band between them, one model the area under it, over the
  // distance both cover. The outline runs forward along one model and back along the
  // other, so where the lines cross the outline crosses too and the shading pinches.
  const [primary, secondary] = solid;
  const bandLength = Math.min(
    primary?.samples.length ?? 0,
    secondary?.samples.length ?? primary?.samples.length ?? 0,
  );
  const band: string[] = [];
  if (primary !== undefined && bandLength >= 2) {
    const along = primary.samples.slice(0, bandLength);
    const back = [
      ...(secondary?.samples.slice(0, bandLength) ??
        along.map((sample) => ({ ...sample, snowDepthCm: 0 }))),
    ].reverse();
    for (const sample of [...along, ...back]) {
      band.push(point(sample.distanceMeters, sample.snowDepthCm));
    }
  }
  const minimumY = depthY(minimumCm);
  const kilometres = routeDistanceMeters / 1_000;
  // Very long routes fall back to a step that still keeps about `maximumTicks` lines.
  const step =
    kilometreSteps.find((value) => kilometres / value <= maximumTicks) ??
    Math.ceil(kilometres / maximumTicks);
  const kilometreFormat = new Intl.NumberFormat(i18n.locale, {
    maximumFractionDigits: 1,
  });
  const ticks: { readonly meters: number; readonly label: string }[] = [];
  // Multiples rather than a running sum, so tenths do not accumulate rounding error.
  for (let index = 1; index * step < kilometres; index += 1) {
    const distance = kilometreFormat.format(index * step);
    ticks.push({ meters: index * step * 1_000, label: t`${distance} km` });
  }
  const maximumLabel = formatWeatherSnowDepthCentimetres(maximumCm, i18n);
  const minimumLabel = formatWeatherSnowDepthCentimetres(minimumCm, i18n);
  // Even snow needs one label only.
  const showMinimum = minimumLabel !== maximumLabel;
  // Shifting by the same share as the position keeps a label inside the chart's width.
  const anchoredAt = (distanceMeters: number) => {
    const fraction = distanceMeters / routeDistanceMeters;
    return {
      left: `${String(fraction * 100)}%`,
      // eslint-disable-next-line lingui/no-unlocalized-strings -- CSS value.
      transform: `translateX(${String(-fraction * 100)}%)`,
    };
  };
  /** The sampled route distance under the pointer; null for an unlaid-out chart. */
  const distanceAtPointer = (event: {
    readonly clientX: number;
    readonly currentTarget: Element;
  }) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return null;
    const distance =
      ((event.clientX - bounds.left) / bounds.width) * routeDistanceMeters;
    return Math.min(last, Math.max(first, distance));
  };
  const hoverParts: string[] = [];
  if (hoverDistance !== null) {
    hoverParts.push(formatTrackDistance(hoverDistance, i18n));
    for (const line of lines) {
      const depth = snowDepthAt(line.samples, hoverDistance);
      if (depth !== null) {
        hoverParts.push(
          `${line.label} ${formatWeatherSnowDepthCentimetres(depth, i18n)}`,
        );
      }
    }
  }
  // Dotted guides at the deepest and shallowest snow, unlike the dashed reference line.
  const guideDash = '1 3';

  return (
    <Box sx={{ position: 'relative' }}>
      <Paper
        variant="outlined"
        sx={{
          position: 'relative',
          height: chartHeight,
          borderColor: 'divider',
          borderRadius: 1.25,
          overflow: 'hidden',
          cursor: 'crosshair',
          touchAction: 'pan-y',
        }}
        onPointerMove={(event) => {
          const distance = distanceAtPointer(event);
          if (distance === null) return;
          setHoverDistance(distance);
          onHoverDistance(distance);
        }}
        onClick={(event) => {
          const distance = distanceAtPointer(event);
          if (distance !== null) onSelectDistance(distance);
        }}
        onPointerLeave={() => {
          setHoverDistance(null);
          onHoverDistance(null);
        }}
      >
        <Box
          role="img"
          aria-label={t`Snow depth along the route: ${minimumLabel} to ${maximumLabel}`}
          component="svg"
          sx={{ display: 'block', width: '100%', height: '100%' }}
          // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG attribute value.
          preserveAspectRatio="none"
          viewBox={`0 0 ${String(routeDistanceMeters)} ${String(plotHeight)}`}
        >
          {ticks.map(({ meters }) => (
            <line
              key={meters}
              x1={meters}
              x2={meters}
              y1={0}
              y2={plotHeight}
              stroke={appColors.border.default}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {band.length === 0 ? null : (
            <path
              d={`M ${band.join(' L ')} Z`}
              fill={appColors.brand.sky}
              fillOpacity={0.45}
            />
          )}
          <line
            x1={0}
            x2={routeDistanceMeters}
            y1={topGap}
            y2={topGap}
            stroke={appColors.border.strong}
            strokeWidth={1}
            strokeDasharray={guideDash}
            vectorEffect="non-scaling-stroke"
          />
          {showMinimum ? (
            <line
              x1={0}
              x2={routeDistanceMeters}
              y1={minimumY}
              y2={minimumY}
              stroke={appColors.border.strong}
              strokeWidth={1}
              strokeDasharray={guideDash}
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {lines.map((line) => (
            <path
              key={line.key}
              d={`M ${line.samples
                .map((sample) => point(sample.distanceMeters, sample.snowDepthCm))
                .join(' L ')}`}
              fill="none"
              stroke={line.color}
              strokeWidth={1.5}
              strokeDasharray={line.dashed ? '4 3' : undefined}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </Box>
        <Typography
          aria-hidden
          variant="caption"
          color="text.secondary"
          sx={{
            position: 'absolute',
            top: 0,
            left: 4,
            display: 'flex',
            alignItems: 'center',
            gap: 0.25,
            fontSize: 10,
            lineHeight: `${String(labelHeight)}px`,
            pointerEvents: 'none',
          }}
        >
          <AcUnitOutlinedIcon sx={{ fontSize: 10 }} />
          {maximumLabel}
        </Typography>
        <Box
          aria-hidden
          sx={{
            position: 'absolute',
            top: 0,
            right: 4,
            display: 'flex',
            gap: 1,
            pointerEvents: 'none',
          }}
        >
          {lines.map((line) => (
            <Typography
              key={line.key}
              variant="caption"
              color="text.secondary"
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.5,
                fontSize: 10,
                lineHeight: `${String(labelHeight)}px`,
                whiteSpace: 'nowrap',
              }}
            >
              <Box component="svg" sx={{ width: 12, height: 4 }} viewBox="0 0 12 4">
                <line
                  x1={0}
                  x2={12}
                  y1={2}
                  y2={2}
                  stroke={line.color}
                  strokeWidth={1.5}
                  strokeDasharray={line.dashed ? '3 2' : undefined}
                />
              </Box>
              {line.label}
            </Typography>
          ))}
        </Box>
        {showMinimum ? (
          <Typography
            aria-hidden
            variant="caption"
            color="text.secondary"
            sx={{
              position: 'absolute',
              // Just below its line, kept inside the frame.
              top: Math.min(minimumY, plotHeight - labelHeight),
              left: 4,
              fontSize: 10,
              lineHeight: `${String(labelHeight)}px`,
              pointerEvents: 'none',
            }}
          >
            {minimumLabel}
          </Typography>
        ) : null}
        {ticks.map(({ meters, label }) => (
          <Typography
            key={meters}
            aria-hidden
            variant="caption"
            color="text.secondary"
            sx={{
              position: 'absolute',
              bottom: 0,
              ...anchoredAt(meters),
              px: 0.25,
              fontSize: 10,
              lineHeight: `${String(labelHeight)}px`,
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
            }}
          >
            {label}
          </Typography>
        ))}
        {hoverDistance === null ? null : (
          <Box
            aria-hidden
            sx={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: `${String((hoverDistance / routeDistanceMeters) * 100)}%`,
              width: 2,
              ml: '-1px',
              bgcolor: 'text.primary',
              pointerEvents: 'none',
            }}
          />
        )}
      </Paper>
      {hoverDistance === null ? null : (
        <Typography
          variant="caption"
          sx={{
            position: 'absolute',
            bottom: 'calc(100% + 6px)',
            ...anchoredAt(hoverDistance),
            px: 0.75,
            py: 0.25,
            borderRadius: 1,
            bgcolor: 'background.paper',
            boxShadow: 2,
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
            zIndex: 1,
          }}
        >
          {hoverParts.join(' · ')}
        </Typography>
      )}
    </Box>
  );
}

/**
 * The chart's frame while the models' season weather loads: the same outlined card
 * with a pulsing snow-profile silhouette where the lines will be, and the progress.
 */
function SnowDepthSkeleton({ settled }: { readonly settled: number }): ReactElement {
  const { t } = useLingui();
  const total = snowForcingModels.length;
  return (
    <Paper
      variant="outlined"
      sx={{
        position: 'relative',
        height: chartHeight,
        borderColor: 'divider',
        borderRadius: 1.25,
        overflow: 'hidden',
      }}
    >
      <Skeleton
        variant="rectangular"
        sx={{
          position: 'absolute',
          top: topGap,
          right: 0,
          bottom: 0,
          left: 0,
          height: 'auto',
          // A snow profile's outline, which the chart replaces.
          clipPath:
            'polygon(0 75%, 18% 62%, 35% 25%, 50% 8%, 65% 15%, 80% 55%, 100% 70%, 100% 100%, 0 100%)',
        }}
      />
      <Typography
        role="status"
        variant="caption"
        color="text.secondary"
        sx={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 0.5,
        }}
      >
        <AcUnitOutlinedIcon aria-hidden sx={{ fontSize: 14 }} />
        {t`Snow depth: loading season weather (${settled} of ${total} models)`}
      </Typography>
    </Paper>
  );
}

/**
 * Loads each snow model's season weather for the route once per forecast week, runs
 * the point snow model at every chart location, and charts the depth in the hour the
 * hiker passes it on the chosen date, with the IFS grid's own depth as a reference.
 * While the models load, a skeleton keeps the chart's room only when `snowExpected`;
 * otherwise nothing renders until both settle. Without snow on any line it renders
 * nothing; a failed model drops its line and retries when the app becomes visible.
 */
export function TrackSnowDepthForecast({
  timingRoute,
  elapsed,
  date,
  startHour,
  dates,
  snowExpected,
}: {
  readonly timingRoute: TrackTimingRoute;
  /** The route's elapsed seconds per timing point under the current route timing. */
  readonly elapsed: readonly number[];
  readonly date: string;
  readonly startHour: number;
  /** The selectable forecast dates; one request covers all of them. */
  readonly dates: readonly string[];
  /** Other forecasts already show snow, so the chart's room is kept while it loads. */
  readonly snowExpected: boolean;
}): ReactElement | null {
  const { t } = useLingui();
  const { mapLayers, snowForcing } = useRuntimeServices();
  const locations = useMemo(
    () => selectTrackSnowDepthLocations(timingRoute),
    [timingRoute],
  );
  const forcingLocations = useMemo(
    () => selectTrackSnowForcingLocations(timingRoute),
    [timingRoute],
  );
  const lastDate = dates.at(-1) ?? date;
  const startDate = snowSeasonStartDate(dates[0] ?? date);
  // The day after the last date, which a late passage may reach.
  const endDate = trackWeatherDates(lastDate)[1] ?? lastDate;
  const requestKey = [
    startDate,
    endDate,
    ...forcingLocations.map(({ coordinate }) => coordinate.join(',')),
  ].join(';');
  const [forcing, setForcing] = useState<{
    readonly key: string;
    readonly models: ForcingStates;
  }>({ key: '', models: noForcing });
  const current = forcing.key === requestKey ? forcing.models : noForcing;
  const [retryRevision, setRetryRevision] = useState(0);
  const unloadedModels = useEffectEvent(() =>
    snowForcingModels.filter((model) => current[model]?.status !== 'ready'),
  );

  useEffect(() => {
    if (forcingLocations.length === 0) return undefined;
    const controller = new AbortController();
    const coordinates = forcingLocations.map(
      ({ coordinate: [longitude, latitude] }) => ({
        longitude,
        latitude,
      }),
    );
    const settle = (model: SnowForcingModel, state: ForcingState) => {
      if (controller.signal.aborted) return;
      setForcing((existing) => ({
        key: requestKey,
        models: {
          ...(existing.key === requestKey ? existing.models : noForcing),
          [model]: state,
        },
      }));
    };
    for (const model of unloadedModels()) {
      snowForcing
        .fetchSnowForcing({ coordinates, model, startDate, endDate }, controller.signal)
        .then(
          (series) => {
            settle(model, { status: 'ready', series });
          },
          () => {
            settle(model, { status: 'error' });
          },
        );
    }
    return () => {
      controller.abort();
    };
  }, [endDate, forcingLocations, requestKey, retryRevision, snowForcing, startDate]);

  useWeatherRetryOnResume(
    snowForcingModels.some((model) => current[model]?.status === 'error'),
    () => {
      setRetryRevision((revision) => revision + 1);
    },
  );

  const histories = useMemo(() => {
    const result: Partial<Record<SnowForcingModel, readonly TrackSnowDepthHistory[]>> =
      {};
    for (const model of snowForcingModels) {
      const state = current[model];
      if (state?.status === 'ready') {
        result[model] = simulateTrackSnowDepth(
          locations,
          forcingLocations,
          state.series,
        );
      }
    }
    return result;
  }, [current, forcingLocations, locations]);

  if (forcingLocations.length === 0) return null;
  const settledModels = snowForcingModels.filter(
    (model) => current[model] !== undefined,
  ).length;
  if (settledModels < snowForcingModels.length) {
    return snowExpected ? <SnowDepthSkeleton settled={settledModels} /> : null;
  }
  const read = (model: SnowForcingModel, depth: 'modelledCm' | 'gridCm') => {
    const modelHistories = histories[model];
    return modelHistories === undefined
      ? []
      : trackSnowDepthAlongRoute(
          date,
          startHour,
          timingRoute,
          elapsed,
          locations,
          modelHistories,
          depth,
        );
  };
  const lines = [
    {
      key: 'ecmwf_ifs',
      // eslint-disable-next-line lingui/no-unlocalized-strings -- Model name.
      label: 'IFS',
      color: appColors.brand.blueGreen,
      dashed: false,
      samples: read('ecmwf_ifs', 'modelledCm'),
    },
    {
      key: 'icon_eu',
      // eslint-disable-next-line lingui/no-unlocalized-strings -- Model name.
      label: 'ICON-EU',
      color: appColors.marker.purple,
      dashed: false,
      samples: read('icon_eu', 'modelledCm'),
    },
    {
      key: 'ecmwf_ifs_grid',
      label: t`IFS grid`,
      color: appColors.text.secondary,
      dashed: true,
      samples: read('ecmwf_ifs', 'gridCm'),
    },
  ].filter((line) => line.samples.length >= 2);
  if (
    !lines.some((line) =>
      line.samples.some((sample) => hasVisibleWeatherSnowDepth(sample.snowDepthCm)),
    )
  ) {
    return null;
  }

  return (
    <SnowDepthChart
      lines={lines}
      routeDistanceMeters={timingRoute.points.at(-1)?.distanceMeters ?? 0}
      // Chart distances are along the full route, as its samples are.
      onHoverDistance={(distanceMeters) => {
        mapLayers?.setImportedTrackTracePoint(
          distanceMeters === null
            ? null
            : trackRouteLocationAt(timingRoute, distanceMeters).coordinate,
        );
      }}
      onSelectDistance={(distanceMeters) => {
        const [longitude, latitude] = trackRouteLocationAt(
          timingRoute,
          distanceMeters,
        ).coordinate;
        requestMapNavigation({ longitude, latitude, zoom: 13 });
      }}
    />
  );
}
