import AcUnitOutlinedIcon from '@mui/icons-material/AcUnitOutlined';
import { useLingui } from '@lingui/react/macro';
import { Box, Paper, Typography } from '@mui/material';
import { useState, type ReactElement } from 'react';

import type { TrackSnowDepthSample } from '@/application/weather/TrackWeatherForecast';
import { appColors } from '@/presentation/theme/appColors';
import { formatTrackDistance } from '@/presentation/tracks/trackFormatters';
import { formatWeatherSnowDepthCentimetres } from '@/presentation/weather/weatherFormatters';

/** Outer height of a stacked forecast card, which the chart matches. */
const chartHeight = 58;
/** The plot fills the card inside its 1 px border. */
const plotHeight = chartHeight - 2;
/** Line height of the 10 px depth and distance labels. */
const labelHeight = 14;
/** Room above the deepest snow, which holds its label. */
const topGap = labelHeight;
/** Grid steps in kilometres; tenths keep a scale on routes of a kilometre or less. */
const kilometreSteps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500] as const;
const maximumTicks = 6;

/** Linear between samples, which are ordered by distance; clamped to their ends. */
function snowDepthAt(
  samples: readonly TrackSnowDepthSample[],
  distanceMeters: number,
): number {
  const afterIndex = samples.findIndex(
    (sample) => sample.distanceMeters >= distanceMeters,
  );
  const after = samples[afterIndex < 0 ? samples.length - 1 : afterIndex];
  const before = samples[afterIndex - 1];
  if (after === undefined) return 0;
  if (afterIndex <= 0 || before === undefined) return after.snowDepthCm;
  const span = after.distanceMeters - before.distanceMeters;
  const fraction = span <= 0 ? 1 : (distanceMeters - before.distanceMeters) / span;
  return before.snowDepthCm + (after.snowDepthCm - before.snowDepthCm) * fraction;
}

/**
 * Snow depth along the route by distance, edge to edge inside a forecast-card frame,
 * with whole-kilometre grid lines, the deepest snow labelled in a gap above it, and a
 * hover readout. Hovering traces the route distance on the map and a click goes to it.
 */
export function TrackSnowDepthChart({
  samples,
  routeDistanceMeters,
  onHoverDistance,
  onSelectDistance,
}: {
  /** At least two samples ordered by distance. */
  readonly samples: readonly TrackSnowDepthSample[];
  readonly routeDistanceMeters: number;
  readonly onHoverDistance: (distanceMeters: number | null) => void;
  readonly onSelectDistance: (distanceMeters: number) => void;
}): ReactElement {
  const { i18n, t } = useLingui();
  const [hoverDistance, setHoverDistance] = useState<number | null>(null);
  const first = samples[0]?.distanceMeters ?? 0;
  const last = samples.at(-1)?.distanceMeters ?? routeDistanceMeters;
  const depths = samples.map((sample) => sample.snowDepthCm);
  const maximumCm = Math.max(...depths);
  const minimumCm = Math.min(...depths);
  /** The deepest snow sits `topGap` below the top; zero is the bottom edge. */
  const depthY = (snowDepthCm: number) =>
    plotHeight - (snowDepthCm / maximumCm) * (plotHeight - topGap);
  const line = samples
    .map(
      (sample) =>
        `${String(sample.distanceMeters)} ${String(depthY(sample.snowDepthCm))}`,
    )
    // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG path command.
    .join(' L ');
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
          <path
            d={`M ${String(first)} ${String(plotHeight)} L ${line} L ${String(last)} ${String(plotHeight)} Z`}
            fill={appColors.brand.sky}
            fillOpacity={0.45}
          />
          <line
            x1={0}
            x2={routeDistanceMeters}
            y1={topGap}
            y2={topGap}
            stroke={appColors.border.strong}
            strokeWidth={1}
            strokeDasharray="3 3"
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
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          <path
            d={`M ${line}`}
            fill="none"
            stroke={appColors.brand.blueGreen}
            strokeWidth={1.5}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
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
          {[
            formatTrackDistance(hoverDistance, i18n),
            formatWeatherSnowDepthCentimetres(
              snowDepthAt(samples, hoverDistance),
              i18n,
            ),
          ].join(' · ')}
        </Typography>
      )}
    </Box>
  );
}
