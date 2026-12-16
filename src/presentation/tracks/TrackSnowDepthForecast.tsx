import AcUnitOutlinedIcon from '@mui/icons-material/AcUnitOutlined';
import { Trans, useLingui } from '@lingui/react/macro';
import { Box, Paper, Skeleton, Stack, Typography } from '@mui/material';
import {
  useEffect,
  useEffectEvent,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import type { SnowForcingModel } from '@/application/ports/WeatherForecastGateway';
import {
  trackRouteLocationAt,
  trackSnowDepthAlongRoute,
  type TrackSnowDepthSample,
  type TrackTimingRoute,
} from '@/application/weather/TrackWeatherForecast';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import { requestMapNavigation } from '@/presentation/map/mapInteractionStore';
import { FreshSnowIcon } from '@/presentation/weather/SnowIcons';
import { appColors } from '@/presentation/theme/appColors';
import { formatTrackDistance } from '@/presentation/tracks/trackFormatters';
import {
  trackSnowForcingModels,
  type TrackSnowForcing,
} from '@/presentation/tracks/useTrackSnowForcing';
import {
  formatWeatherSnowDepthCentimetres,
  hasVisibleWeatherSnowDepth,
} from '@/presentation/weather/weatherFormatters';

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

interface SnowDepthLine {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  /** One sample per chart location, ordered by distance; gaps are null. */
  readonly samples: readonly TrackSnowDepthSample[];
}

interface KnownSample {
  readonly distanceMeters: number;
  readonly snowDepthCm: number;
}

/** Runs of consecutive samples with a depth, which lines and shading never bridge. */
function knownRuns(
  samples: readonly TrackSnowDepthSample[],
  quantity: 'snowDepthCm' | 'freshWeekCm',
): readonly KnownSample[][] {
  const runs: KnownSample[][] = [];
  let run: KnownSample[] = [];
  for (const sample of samples) {
    const { distanceMeters } = sample;
    const snowDepthCm = sample[quantity];
    if (snowDepthCm === null) {
      if (run.length > 0) runs.push(run);
      run = [];
    } else {
      run.push({ distanceMeters, snowDepthCm });
    }
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/** Never interpolate total depth into fresh snow. The surface changes halfway. */
function snowDepthAt(samples: readonly TrackSnowDepthSample[], distanceMeters: number) {
  const afterIndex = samples.findIndex(
    (sample) => sample.distanceMeters >= distanceMeters,
  );
  const after = samples[afterIndex];
  if (after === undefined) return null;
  const before = samples[afterIndex - 1];
  const afterDepth = after.snowDepthCm ?? after.freshWeekCm;
  if (after.distanceMeters === distanceMeters) {
    return { cover: after.cover, depth: afterDepth };
  }
  if (before === undefined) return null;
  const beforeDepth = before.snowDepthCm ?? before.freshWeekCm;
  const fraction =
    (distanceMeters - before.distanceMeters) /
    (after.distanceMeters - before.distanceMeters);
  if (before.cover !== after.cover) {
    return fraction < 0.5
      ? { cover: before.cover, depth: beforeDepth }
      : { cover: after.cover, depth: afterDepth };
  }
  if (beforeDepth === null || afterDepth === null) return null;
  return {
    cover: before.cover,
    depth: beforeDepth + (afterDepth - beforeDepth) * fraction,
  };
}

/**
 * Snow depth along the route by distance, edge to edge inside a forecast-card frame:
 * solid seasonal depth, separate fresh snow runs, glacier shading, whole-
 * kilometre grid lines, the deepest and shallowest snow labelled, a legend, and a
 * readout. Pointing at it or moving along it with the arrow keys traces the route
 * distance on the map; a click or Enter goes to it.
 */
function SnowDepthChart({
  lines,
  hasFresh,
  hasSeasonal,
  routeDistanceMeters,
  onHoverDistance,
  onSelectDistance,
}: {
  readonly lines: readonly SnowDepthLine[];
  readonly hasFresh: boolean;
  readonly hasSeasonal: boolean;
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
  const runs = lines.flatMap((line) =>
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Numeric sample field names.
    (['snowDepthCm', 'freshWeekCm'] as const).flatMap((quantity) =>
      knownRuns(line.samples, quantity).map((run) => ({ line, quantity, run })),
    ),
  );
  const known = runs.flatMap(({ run }) => run);
  const depths = known.map((sample) => sample.snowDepthCm);
  const maximumCm = Math.max(...depths);
  const minimumCm = Math.min(...depths);
  // On a mixed route the maximum can be retained fresh snow, not a total depth.
  const maximumIsTotal = runs.some(
    ({ quantity, run }) =>
      quantity === 'snowDepthCm' &&
      run.some((sample) => sample.snowDepthCm === maximumCm),
  );
  /** Distances with a depth on some line, which the arrow keys step through. */
  const stops = [...new Set(known.map((sample) => sample.distanceMeters))].sort(
    (left, right) => left - right,
  );
  const first = stops[0] ?? 0;
  const last = stops.at(-1) ?? 0;
  /** Leave the baseline visible even when all the fresh readings are zero. */
  const baseline = plotHeight - 2;
  const depthY = (snowDepthCm: number) =>
    baseline - (snowDepthCm / (maximumCm || 1)) * (baseline - topGap);
  const point = (distanceMeters: number, snowDepthCm: number) =>
    `${String(distanceMeters)} ${String(depthY(snowDepthCm))}`;
  const path = (points: readonly string[], close: boolean) =>
    // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG path commands.
    `M ${points.join(' L ')}${close ? ' Z' : ''}`;
  // Two models shade the band between them, one model the area under it, wherever
  // both have a depth. The outline runs forward along one model and back along the
  // other, so where the lines cross the outline crosses too and the shading pinches.
  const [primary, secondary] = lines;
  const samples = primary?.samples ?? [];
  const hasGlacier = samples.some((sample) => sample.cover === 'glacier');
  const bands: string[] = [];
  let bandRun: { distanceMeters: number; top: number; bottom: number }[] = [];
  const closeBand = () => {
    if (bandRun.length >= 2) {
      bands.push(
        path(
          [
            ...bandRun.map((value) => point(value.distanceMeters, value.top)),
            ...bandRun
              .map((value) => point(value.distanceMeters, value.bottom))
              .reverse(),
          ],
          true,
        ),
      );
    }
    bandRun = [];
  };
  // Both model lines hold one sample per chart location, so indexes pair them.
  for (const [index, sample] of samples.entries()) {
    const bottom =
      secondary === undefined ? 0 : (secondary.samples[index]?.snowDepthCm ?? null);
    if (sample.snowDepthCm === null || bottom === null) {
      closeBand();
      continue;
    }
    bandRun.push({
      distanceMeters: sample.distanceMeters,
      top: sample.snowDepthCm,
      bottom,
    });
  }
  closeBand();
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
  const hover = (distanceMeters: number | null) => {
    setHoverDistance(distanceMeters);
    onHoverDistance(distanceMeters);
  };
  const stepWithKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelectDistance(hoverDistance ?? first);
      return;
    }
    const currentIndex =
      hoverDistance === null ? -1 : stops.findIndex((stop) => stop >= hoverDistance);
    const nextIndex =
      event.key === 'ArrowRight'
        ? currentIndex < 0
          ? 0
          : stops[currentIndex] === hoverDistance
            ? currentIndex + 1
            : currentIndex
        : event.key === 'ArrowLeft'
          ? currentIndex < 0
            ? 0
            : currentIndex - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? stops.length - 1
              : null;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = stops[Math.min(stops.length - 1, Math.max(0, nextIndex))];
    if (next !== undefined) hover(next);
  };
  const label = !hasFresh
    ? t`Snow depth along the route: ${minimumLabel} to ${maximumLabel}`
    : hasSeasonal
      ? t`Snow depth and fresh snow remaining from the last 7 days along the route`
      : t`Fresh snow remaining from the last 7 days along the route: ${minimumLabel} to ${maximumLabel}`;
  const hoverParts: string[] = [];
  if (hoverDistance !== null) {
    hoverParts.push(formatTrackDistance(hoverDistance, i18n));
    const totals: string[] = [];
    const fresh: string[] = [];
    let glacier = false;
    for (const line of lines) {
      const reading = snowDepthAt(line.samples, hoverDistance);
      if (reading?.depth == null) continue;
      const group = reading.cover === 'seasonal' ? totals : fresh;
      group.push(
        `${line.label} ${formatWeatherSnowDepthCentimetres(reading.depth, i18n)}`,
      );
      if (reading.cover === 'glacier') glacier = true;
    }
    if (totals.length > 0 && fresh.length > 0) hoverParts.push(t`Snow depth`);
    hoverParts.push(...totals);
    if (fresh.length > 0) {
      hoverParts.push(glacier ? t`Glacier` : t`Old snow cover unknown`);
      hoverParts.push(t`Fresh snow remaining (7 days)`, ...fresh);
    }
  }
  const readout = hoverParts.join(' · ');
  // Dotted guides at the deepest and shallowest snow.
  const guideDash = '1 3';

  return (
    <Box sx={{ position: 'relative' }}>
      <Paper
        variant="outlined"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={routeDistanceMeters}
        aria-valuenow={hoverDistance ?? first}
        aria-valuetext={
          readout === '' ? formatTrackDistance(hoverDistance ?? first, i18n) : readout
        }
        sx={{
          position: 'relative',
          height: chartHeight,
          borderColor: 'divider',
          borderRadius: 1.25,
          overflow: 'hidden',
          cursor: 'crosshair',
          touchAction: 'pan-y',
          '&:focus-visible': {
            outline: (theme) => `2px solid ${theme.palette.primary.main}`,
            outlineOffset: 2,
          },
        }}
        onPointerMove={(event) => {
          const distance = distanceAtPointer(event);
          if (distance !== null) hover(distance);
        }}
        onClick={(event) => {
          const distance = distanceAtPointer(event);
          if (distance !== null) onSelectDistance(distance);
        }}
        onPointerLeave={() => {
          hover(null);
        }}
        onBlur={() => {
          hover(null);
        }}
        onKeyDown={stepWithKeys}
      >
        <Box
          aria-hidden
          component="svg"
          sx={{ display: 'block', width: '100%', height: '100%' }}
          // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG attribute value.
          preserveAspectRatio="none"
          viewBox={`0 0 ${String(routeDistanceMeters)} ${String(plotHeight)}`}
        >
          {hasGlacier &&
            samples.map(({ cover, distanceMeters }, index) => {
              if (cover !== 'glacier') return null;
              const previous = samples[index - 1]?.distanceMeters ?? distanceMeters;
              const next = samples[index + 1]?.distanceMeters ?? distanceMeters;
              return (
                <rect
                  key={distanceMeters}
                  x={(previous + distanceMeters) / 2}
                  width={(next - previous) / 2}
                  height={plotHeight}
                  fill={appColors.brand.sky}
                  fillOpacity={0.35}
                />
              );
            })}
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
          {bands.map((band) => (
            <path key={band} d={band} fill={appColors.brand.sky} fillOpacity={0.45} />
          ))}
          <line
            x1={0}
            x2={routeDistanceMeters}
            y1={depthY(maximumCm)}
            y2={depthY(maximumCm)}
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
          {runs.map(({ line, quantity, run }) => {
            const points = run.map((sample) =>
              point(sample.distanceMeters, sample.snowDepthCm),
            );
            // A lone sample (e.g. the summit glacier) is a round dot, not a bridge.
            const single = points.length === 1;
            if (single) points.push(points[0] ?? '');
            return (
              <path
                key={`${line.key}-${String(run[0]?.distanceMeters)}`}
                d={path(points, false)}
                fill="none"
                stroke={line.color}
                strokeWidth={single ? 4 : 1.5}
                strokeDasharray={
                  hasSeasonal && quantity === 'freshWeekCm' ? '4 3' : undefined
                }
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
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
          {maximumIsTotal ? (
            <AcUnitOutlinedIcon sx={{ fontSize: 10 }} />
          ) : (
            <FreshSnowIcon sx={{ fontSize: 10 }} />
          )}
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
                />
              </Box>
              {line.label}
            </Typography>
          ))}
          {hasFresh && hasSeasonal ? (
            // Dashed runs carry only the fresh snow of the last 7 days.
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.25,
                fontSize: 10,
                lineHeight: `${String(labelHeight)}px`,
              }}
            >
              <Box component="svg" sx={{ width: 12, height: 4 }} viewBox="0 0 12 4">
                <line
                  x1={0}
                  x2={12}
                  y1={2}
                  y2={2}
                  stroke="currentColor"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                />
              </Box>
              <FreshSnowIcon sx={{ fontSize: 10 }} />
            </Typography>
          ) : null}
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
      {hasGlacier || (hasSeasonal && hasFresh) ? (
        <Stack
          direction="row"
          useFlexGap
          sx={{ flexWrap: 'wrap', columnGap: 1.5, mt: 0.5 }}
        >
          {hasGlacier ? (
            <Typography variant="caption" color="text.secondary">
              <Box
                component="span"
                sx={{
                  display: 'inline-block',
                  width: 10,
                  height: 10,
                  bgcolor: appColors.brand.sky,
                  mr: 0.5,
                }}
              />
              <Trans>Glacier</Trans>
            </Typography>
          ) : null}
          {hasSeasonal && hasFresh ? (
            <Typography variant="caption" color="text.secondary">
              <Trans>Dashed or dotted: fresh snow remaining (7 days)</Trans>
            </Typography>
          ) : null}
        </Stack>
      ) : null}
      {hoverDistance === null ? null : (
        <Typography
          aria-hidden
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
            width: 'max-content',
            maxWidth: '100%',
            pointerEvents: 'none',
            zIndex: 1,
          }}
        >
          {readout}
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
  const total = trackSnowForcingModels.length;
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
        {t`Loading season weather (${settled} of ${total} models)`}
      </Typography>
    </Paper>
  );
}

/**
 * Read both models in the hour the hiker passes each location. Keep the chart's
 * room while loading when the cards already show snow. A failed model drops its
 * line; an entirely snow-free seasonal route needs no chart.
 */
export function TrackSnowDepthForecast({
  forcing,
  timingRoute,
  elapsed,
  date,
  startHour,
  snowExpected,
  reportLink,
  highestFreshOnly,
}: {
  readonly forcing: TrackSnowForcing;
  readonly timingRoute: TrackTimingRoute;
  /** The route's elapsed seconds per timing point under the current route timing. */
  readonly elapsed: readonly number[];
  readonly date: string;
  readonly startHour: number;
  /** Forecast cards already show snow, so the chart's room is kept while it loads. */
  readonly snowExpected: boolean;
  readonly reportLink: ReactNode;
  readonly highestFreshOnly: boolean;
}): ReactElement | null {
  const { t } = useLingui();
  const { mapLayers } = useRuntimeServices();
  const locations = forcing.chartLocations;
  const titled = (title: string, body: ReactNode) => (
    <Stack spacing={1}>
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          columnGap: 1,
        }}
      >
        <Typography component="h4" variant="subtitle2">
          {title}
        </Typography>
        {reportLink}
      </Box>
      {body}
    </Stack>
  );
  if (locations.length === 0) return null;
  const settledModels = trackSnowForcingModels.filter(
    (model) => forcing.models[model] !== undefined,
  ).length;
  if (settledModels < trackSnowForcingModels.length) {
    return snowExpected
      ? titled(t`Snow`, <SnowDepthSkeleton settled={settledModels} />)
      : null;
  }
  const read = (model: SnowForcingModel) => {
    const histories = forcing.models[model];
    return histories == null
      ? []
      : trackSnowDepthAlongRoute(
          date,
          startHour,
          timingRoute,
          elapsed,
          locations,
          histories,
        );
  };
  const lines = [
    {
      key: 'ecmwf_ifs',
      // eslint-disable-next-line lingui/no-unlocalized-strings -- Model name.
      label: 'IFS',
      color: appColors.brand.blueGreen,
      samples: read('ecmwf_ifs'),
    },
    {
      key: 'icon_eu',
      // eslint-disable-next-line lingui/no-unlocalized-strings -- Model name.
      label: 'ICON-EU',
      color: appColors.marker.purple,
      samples: read('icon_eu'),
    },
  ].filter((line) =>
    line.samples.some(
      (sample) => sample.snowDepthCm !== null || sample.freshWeekCm !== null,
    ),
  );
  const hasFresh = lines.some((line) =>
    line.samples.some((sample) => sample.freshWeekCm !== null),
  );
  const hasSeasonal = lines.some((line) =>
    line.samples.some((sample) => sample.snowDepthCm !== null),
  );
  if (
    !hasFresh &&
    !lines.some((line) =>
      line.samples.some((sample) => hasVisibleWeatherSnowDepth(sample.snowDepthCm)),
    )
  ) {
    // The highest point need not coincide with a chart sample.
    return highestFreshOnly && reportLink != null ? titled(t`Snow`, null) : null;
  }

  return titled(
    !hasFresh
      ? t`Snow depth`
      : hasSeasonal
        ? t`Snow`
        : t`Fresh snow remaining (7 days)`,
    <SnowDepthChart
      lines={lines}
      hasFresh={hasFresh}
      hasSeasonal={hasSeasonal}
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
    />,
  );
}
