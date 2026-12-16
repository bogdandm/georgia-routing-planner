import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import AcUnitOutlinedIcon from '@mui/icons-material/AcUnitOutlined';
import CloseIcon from '@mui/icons-material/Close';
import CompressOutlinedIcon from '@mui/icons-material/CompressOutlined';
import LocationOnOutlinedIcon from '@mui/icons-material/LocationOnOutlined';
import ThermostatOutlinedIcon from '@mui/icons-material/ThermostatOutlined';
import WaterDropOutlinedIcon from '@mui/icons-material/WaterDropOutlined';
import {
  Box,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Typography,
} from '@mui/material';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import type {
  PointSnowpack,
  PointSnowpackDay,
} from '@/application/weather/GetPointWeatherForecast';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import type { MapCoordinate } from '@/presentation/map/mapTypes';
import { appColors } from '@/presentation/theme/appColors';
import {
  formatWeatherMillimetres,
  formatWeatherSnowDepthCentimetres,
  formatWeatherTemperatureRange,
} from '@/presentation/weather/weatherFormatters';

/** Room at the top of each chart panel for its caption, in the theme's caption size. */
const captionHeight = 18;
const monthAxisHeight = 20;
const depthHeight = 160;
// Keep a valid 0 cm IFS dash clear of the panel divider.
const depthBaseline = depthHeight - 2;
const waterHeight = 68;
const temperatureHeight = 68;
const chartHeight = depthHeight + waterHeight + temperatureHeight;
/** The season chart's units from its top through the month axis. */
const chartUnits = chartHeight + monthAxisHeight;

/* eslint-disable lingui/no-unlocalized-strings -- CSS tokens. */
/**
 * Screens with room for a 1200 px report. Its charts draw each unit 1.5 px tall and
 * label them in body text, so overlays position in percent of the chart, never in units.
 */
const largeDialog = '@media (min-width: 1400px) and (min-height: 900px)';
const largeChartScale = 1.5;

function chartRowSx(units: number) {
  return { height: units, [largeDialog]: { height: units * largeChartScale } } as const;
}

/** Captions and legends read as body text in the large report. */
const largeCaptionSx = { [largeDialog]: { fontSize: '0.875rem' } } as const;

/** Chart text centred in a row `units` tall. */
function chartTextSx(units: number) {
  return {
    lineHeight: `${String(units)}px`,
    [largeDialog]: {
      lineHeight: `${String(units * largeChartScale)}px`,
      fontSize: '0.875rem',
    },
  } as const;
}
/* eslint-enable lingui/no-unlocalized-strings */
const gridColor = appColors.text.primary;
const forecastShade = appColors.surface.selected;
const snowfallColor = appColors.brand.blueGreen;
const meltColor = appColors.brand.tigerOrange;
/**
 * Stops of the temperature band's colours: the hourly table's blue,
 * green, amber, and red from 0 to 30 °C, extended to navy at −30 °C for the cold
 * a snow season spends below freezing.
 */
const temperatureScale = [
  { celsius: -30, color: appColors.marker.navy },
  { celsius: -15, color: appColors.brand.sky },
  { celsius: 0, color: appColors.marker.blue },
  { celsius: 10, color: appColors.marker.green },
  { celsius: 20, color: appColors.brand.amber },
  { celsius: 30, color: appColors.marker.red },
] as const;
const coldestCelsius = Math.min(...temperatureScale.map(({ celsius }) => celsius));
const warmestCelsius = Math.max(...temperatureScale.map(({ celsius }) => celsius));
const dash = '4 3';
// Decimal-degree coordinates keep the machine-readable form of the map point popup.
// eslint-disable-next-line lingui/no-unlocalized-strings -- BCP 47 locale token.
const coordinateFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 5,
  maximumFractionDigits: 5,
});

function formatNumber(value: number, i18n: I18n, fractionDigits = 0): string {
  return new Intl.NumberFormat(i18n.locale, {
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

function formatMillimetres(value: number, i18n: I18n): string {
  const millimetres = formatNumber(value, i18n);
  return i18n._(msg`${millimetres} mm`);
}

function formatDensity(value: number, i18n: I18n): string {
  const density = formatNumber(value, i18n);
  return i18n._(msg`${density} kg/m³`);
}

function formatElevation(value: number, i18n: I18n): string {
  const elevation = formatNumber(value, i18n);
  return i18n._(msg`${elevation} m`);
}

/** SVG path data through `x y` points, closed into an area when asked. */
function svgPath(points: readonly string[], close = false): string {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG path commands.
  return `M ${points.join(' L ')}${close ? ' Z' : ''}`;
}

/** SVG path runs through the day centres, broken where a value is missing. */
function linePaths(
  values: readonly (number | null)[],
  y: (value: number) => number,
): readonly string[] {
  const paths: string[] = [];
  let run: string[] = [];
  for (const [index, value] of values.entries()) {
    if (value === null) continue;
    const height = String(y(value));
    const centre = index + 0.5;
    const last = values[index + 1] == null;
    if (last && run.length === 0) {
      // Keep isolated readings within their day and at most 1% of the plot wide.
      const halfWidth = Math.min(0.5, values.length / 200);
      paths.push(
        svgPath([
          `${String(centre - halfWidth)} ${height}`,
          `${String(centre + halfWidth)} ${height}`,
        ]),
      );
      continue;
    }
    run.push(`${String(centre)} ${height}`);
    if (last) {
      paths.push(svgPath(run));
      run = [];
    }
  }
  return paths;
}

function densityShade(densityKgPerM3: number): number {
  return Math.round(63 * Math.min(1, Math.max(0, (densityKgPerM3 - 50) / 500)));
}

// Lighten only the powder end, rejoining the original ramp at 150 kg/m³.
const powderLimit = densityShade(150);
const powderColor = mixColor(appColors.brand.sky, appColors.surface.panel, 0.6);
const settledColor = mixColor(
  appColors.brand.sky,
  appColors.brand.deepSpace,
  powderLimit / 63,
);

function mixColor(from: string, to: string, fraction: number): string {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- CSS colour interpolation.
  return `color-mix(in srgb, ${from}, ${to} ${String(fraction * 100)}%)`;
}

function layerColor(shade: number): string {
  return shade < powderLimit
    ? mixColor(powderColor, settledColor, shade / powderLimit)
    : mixColor(appColors.brand.sky, appColors.brand.deepSpace, shade / 63);
}

/** One strip of the season chart; children draw in day and pixel units. */
function ChartPanel({
  caption,
  aside,
  asideY,
  height,
  dayCount,
  nowX,
  timeGrid,
  children,
}: {
  readonly caption: string;
  readonly aside?: ReactNode;
  readonly asideY?: number;
  readonly height: number;
  readonly dayCount: number;
  readonly nowX: number;
  readonly timeGrid: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Box sx={{ position: 'relative', ...chartRowSx(height) }}>
      <Box
        component="svg"
        aria-hidden="true"
        sx={{ display: 'block', width: '100%', height: '100%' }}
        // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG attribute value.
        preserveAspectRatio="none"
        viewBox={`0 0 ${String(dayCount)} ${String(height)}`}
      >
        <rect
          x={Math.min(nowX, dayCount)}
          y={0}
          width={Math.max(0, dayCount - nowX)}
          height={height}
          fill={forecastShade}
        />
        {children}
        {timeGrid}
        <line
          x1={0}
          x2={dayCount}
          y1={height}
          y2={height}
          stroke={appColors.border.default}
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      </Box>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{
          position: 'absolute',
          top: 0,
          left: 4,
          ...chartTextSx(captionHeight),
          pointerEvents: 'none',
        }}
      >
        {caption}
      </Typography>
      {aside === undefined ? null : (
        <Typography
          variant="caption"
          color="text.secondary"
          component="div"
          sx={{
            position: 'absolute',
            top:
              asideY === undefined
                ? 0
                : `${String((Math.min(height - captionHeight, asideY - captionHeight / 2) / height) * 100)}%`,
            right: 4,
            bgcolor: asideY === undefined ? undefined : 'background.paper',
            px: asideY === undefined ? 0 : 0.25,
            ...chartTextSx(captionHeight),
            pointerEvents: 'none',
          }}
        >
          {aside}
        </Typography>
      )}
    </Box>
  );
}

function LegendSwatch({
  kind,
  color,
}: {
  readonly kind: 'dashed' | 'area';
  readonly color: string;
}): ReactElement {
  return (
    <Box
      component="svg"
      aria-hidden="true"
      viewBox="0 0 16 8"
      sx={{ width: 16, height: 8 }}
    >
      {kind === 'area' ? (
        <rect x={0} y={0} width={16} height={8} fill={color} />
      ) : (
        <line
          x1={0}
          x2={16}
          y1={4}
          y2={4}
          stroke={color}
          strokeWidth={2}
          strokeDasharray={dash}
        />
      )}
    </Box>
  );
}

function LegendItem({ children }: { readonly children: ReactNode }): ReactElement {
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
      {children}
    </Stack>
  );
}

/** Summary rows share one column rhythm, so state and fresh-snow tiles line up. */
function tileRowSx(columns: number) {
  return {
    display: 'grid',
    // eslint-disable-next-line lingui/no-unlocalized-strings -- CSS value.
    gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))`,
    columnGap: 2,
    alignItems: 'start',
  } as const;
}

function StateTile({
  label,
  value,
  note,
}: {
  readonly label: ReactNode;
  readonly value: string;
  readonly note?: string | undefined;
}): ReactElement {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: 'block', ...largeCaptionSx }}
      >
        {label}
      </Typography>
      <Typography
        variant="subtitle1"
        sx={{
          fontWeight: 700,
          lineHeight: 1.25,
          fontVariantNumeric: 'tabular-nums',
          [largeDialog]: { fontSize: '1.25rem' },
        }}
      >
        {value}
      </Typography>
      {note === undefined ? null : (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: 'block', ...largeCaptionSx }}
        >
          {note}
        </Typography>
      )}
    </Box>
  );
}

interface ChartDay extends PointSnowpackDay {
  readonly gridDepthCm: number | null;
}

/** One season day's end-of-day snowpack and what changed it. */
function describeDay(day: ChartDay, i18n: I18n): string {
  const depth = formatWeatherSnowDepthCentimetres(day.depthCm, i18n);
  const water = formatMillimetres(day.waterMm, i18n);
  const snowfall = formatMillimetres(day.snowfallMm, i18n);
  const melt = formatMillimetres(day.meltMm, i18n);
  const parts = [
    day.densityKgPerM3 === null
      ? i18n._(msg`no snow`)
      : (() => {
          const density = formatDensity(day.densityKgPerM3, i18n);
          return i18n._(msg`${depth}, ${water} of water, ${density}`);
        })(),
    i18n._(msg`snowfall ${snowfall}, melt ${melt}`),
    formatWeatherTemperatureRange(
      day.temperatureMinCelsius,
      day.temperatureMaxCelsius,
      i18n,
    ),
  ];
  if (day.gridDepthCm !== null) {
    const grid = formatWeatherSnowDepthCentimetres(day.gridDepthCm, i18n);
    parts.push(i18n._(msg`IFS grid ${grid}`));
  }
  if (day.layers.length > 0) {
    const layers = day.layers
      .map((layer) => {
        const centimetres = formatNumber(layer.thicknessCm, i18n, 1);
        return [
          i18n._(msg`${centimetres} cm`),
          formatDensity(layer.densityKgPerM3, i18n),
        ].join(' · ');
      })
      .join('; ');
    parts.push(i18n._(msg`Layers from ground up: ${layers}`));
  }
  return parts.join(' · ');
}

function ReadoutValue({
  icon,
  children,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Stack
      direction="row"
      spacing={0.5}
      sx={{ alignItems: 'center', whiteSpace: 'nowrap' }}
    >
      {icon}
      <Typography
        variant="caption"
        sx={{ lineHeight: 1.4, fontVariantNumeric: 'tabular-nums' }}
      >
        {children}
      </Typography>
    </Stack>
  );
}

/**
 * The pointed day in two columns of values marked by the chart's own icons and
 * swatches: depth and water, density and temperature, snowfall and melt, the IFS grid.
 */
function DayReadout({
  day,
  date,
  maxWidth,
}: {
  readonly day: ChartDay;
  readonly date: string;
  /** A definite CSS length, so the value grid can count how many columns fit. */
  readonly maxWidth: string;
}): ReactElement {
  const { i18n } = useLingui();
  const iconSx = { fontSize: 14, color: 'text.secondary' } as const;
  const snowIcon = <AcUnitOutlinedIcon aria-hidden="true" sx={iconSx} />;
  return (
    <>
      <Typography
        variant="caption"
        sx={{ display: 'block', fontWeight: 600, lineHeight: 1.4 }}
      >
        {date}
      </Typography>
      <Box
        sx={{
          display: 'grid',
          // Two columns where they fit beside the cursor, one on a narrow side.
          gridTemplateColumns: 'repeat(auto-fit, minmax(7.5rem, max-content))',
          maxWidth,
          columnGap: 1.5,
          rowGap: 0.25,
        }}
      >
        {day.densityKgPerM3 === null ? (
          <Box sx={{ gridColumn: '1 / -1' }}>
            <ReadoutValue icon={snowIcon}>{i18n._(msg`no snow`)}</ReadoutValue>
          </Box>
        ) : (
          <>
            <ReadoutValue icon={snowIcon}>
              {formatWeatherSnowDepthCentimetres(day.depthCm, i18n)}
            </ReadoutValue>
            <ReadoutValue
              icon={<WaterDropOutlinedIcon aria-hidden="true" sx={iconSx} />}
            >
              {formatMillimetres(day.waterMm, i18n)}
            </ReadoutValue>
            <ReadoutValue
              icon={<CompressOutlinedIcon aria-hidden="true" sx={iconSx} />}
            >
              {formatDensity(day.densityKgPerM3, i18n)}
            </ReadoutValue>
          </>
        )}
        <ReadoutValue icon={<ThermostatOutlinedIcon aria-hidden="true" sx={iconSx} />}>
          {formatWeatherTemperatureRange(
            day.temperatureMinCelsius,
            day.temperatureMaxCelsius,
            i18n,
          )}
        </ReadoutValue>
        <ReadoutValue icon={<LegendSwatch kind="area" color={snowfallColor} />}>
          {`+${formatMillimetres(day.snowfallMm, i18n)}`}
        </ReadoutValue>
        <ReadoutValue icon={<LegendSwatch kind="area" color={meltColor} />}>
          {`−${formatMillimetres(day.meltMm, i18n)}`}
        </ReadoutValue>
        {day.gridDepthCm === null ? null : (
          <ReadoutValue icon={<LegendSwatch kind="dashed" color={gridColor} />}>
            {formatWeatherSnowDepthCentimetres(day.gridDepthCm, i18n)}
          </ReadoutValue>
        )}
      </Box>
    </>
  );
}

interface SnowModelDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly snowpack: PointSnowpack;
  /** The point's elevation, where the model runs. */
  readonly elevationMeters: number;
  readonly coordinate: MapCoordinate;
  /** A named place at or near the point; null shows the coordinates alone. */
  readonly placeName: string | null;
  /** The forecast's current local `YYYY-MM-DDTHH:mm`, which splits history and forecast. */
  readonly currentTime: string;
}

/** One tile per window: how much snow fell, and how much of it still lies. */
function FreshSnowTiles({ snowpack }: { readonly snowpack: PointSnowpack }) {
  const { t, i18n } = useLingui();
  if (snowpack.fresh.length === 0) {
    return snowpack.cover === 'seasonal' ? null : (
      <Typography variant="body2">
        <Trans>Not enough weather history to estimate fresh snow.</Trans>
      </Typography>
    );
  }
  return (
    <Box role="group" aria-label={t`Fresh snow`} sx={tileRowSx(snowpack.fresh.length)}>
      {snowpack.fresh.map(({ hours, fallenCm, retainedCm }) => {
        const retained = formatWeatherSnowDepthCentimetres(retainedCm, i18n);
        const windowDays = hours / 24;
        return (
          <StateTile
            key={hours}
            label={
              <Plural
                value={windowDays}
                _1="Fresh snow, last day"
                other="Fresh snow, last # days"
              />
            }
            value={formatWeatherSnowDepthCentimetres(fallenCm, i18n)}
            // Depths show whole centimetres; nothing that rounds to 0 cm can remain.
            note={Math.round(fallenCm) > 0 ? t`${retained} left` : undefined}
          />
        );
      })}
    </Box>
  );
}

const noDays: readonly PointSnowpackDay[] = [];

/** The optional IFS comparison is independent of the point estimate. */
function useSnowGrid(snowpack: PointSnowpack) {
  const { snowGrid } = useRuntimeServices();
  const [result, setResult] = useState<{
    readonly source: PointSnowpack;
    readonly depths: ReadonlyMap<string, number> | null;
  }>();
  useEffect(() => {
    if (snowpack.cover !== 'seasonal') return;
    const startDate = snowpack.days[0]?.endTime.slice(0, 10);
    const endDate = snowpack.days.at(-1)?.endTime.slice(0, 10);
    if (!startDate || !endDate) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      let depths: ReadonlyMap<string, number> | null;
      try {
        ({ depthsCm: depths } = await snowGrid.fetchSnowGrid(
          { coordinate: snowpack.gridCoordinate, startDate, endDate },
          signal,
        ));
      } catch {
        depths = null;
      }
      if (!signal.aborted) setResult({ source: snowpack, depths });
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [snowGrid, snowpack]);
  return result?.source === snowpack ? result.depths : undefined;
}

export function SnowModelDialog(props: SnowModelDialogProps): ReactElement | null {
  return props.open ? <OpenSnowModelDialog {...props} /> : null;
}

function OpenSnowModelDialog({
  onClose,
  snowpack,
  elevationMeters,
  coordinate,
  placeName,
  currentTime,
}: SnowModelDialogProps): ReactElement {
  const { i18n, t } = useLingui();
  const [selection, setSelection] = useState<{
    index: number;
    y: number | null;
  } | null>(null);
  const seasonal = snowpack.cover === 'seasonal';
  const days = seasonal ? snowpack.days : noDays;
  const current = seasonal ? snowpack.current : null;
  const grid = useSnowGrid(snowpack);
  const gridDepths = useMemo(
    () => (grid ? days.map((day) => grid.get(day.endTime) ?? null) : []),
    [days, grid],
  );
  const hasGrid = gridDepths.some((value) => value !== null);
  // A fragment reference; React's IDs carry characters `url(#…)` would need escaped.
  // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG element ID.
  const temperatureGradientId = `snow-temperature-${useId().replace(/[^\w-]/gu, '')}`;
  const dayCount = Math.max(1, days.length);
  const todayIndex = days.findIndex((day) => day.date === currentTime.slice(0, 10));
  const nowX =
    todayIndex < 0 ? dayCount : todayIndex + Number(currentTime.slice(11, 13)) / 24;
  const shownIndex = selection?.index ?? (todayIndex < 0 ? dayCount - 1 : todayIndex);
  const dayAtCursor = days[shownIndex];
  const shownDay = dayAtCursor && {
    ...dayAtCursor,
    gridDepthCm: gridDepths[shownIndex] ?? null,
  };
  const dayFormat = new Intl.DateTimeFormat(i18n.locale, {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option tokens.
    weekday: 'short',
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option tokens.
    day: 'numeric',
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option tokens.
    month: 'short',
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option tokens.
    timeZone: 'UTC',
  });
  const monthFormat = new Intl.DateTimeFormat(i18n.locale, {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option tokens.
    month: 'short',
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option tokens.
    timeZone: 'UTC',
  });
  // eslint-disable-next-line lingui/no-unlocalized-strings -- ISO date-time suffix.
  const utcDate = (date: string) => new Date(`${date}T00:00:00Z`);
  const shownDate =
    shownDay === undefined ? '' : dayFormat.format(utcDate(shownDay.date));
  const shownDetails = shownDay === undefined ? '' : describeDay(shownDay, i18n);
  const ifsStartDate =
    snowpack.ifsStart === null ? '' : dayFormat.format(utcDate(snowpack.ifsStart.date));
  const ifsStartDepth =
    snowpack.ifsStart === null
      ? ''
      : formatWeatherSnowDepthCentimetres(snowpack.ifsStart.depthCm, i18n);
  const cursorFraction = (shownIndex + 0.5) / dayCount;
  const timeGrid = useMemo(
    () =>
      days.map(({ date }, index) => {
        if (index === 0) return null;
        const month = date.endsWith('-01');
        if (!month && new Date(date).getUTCDay() !== 1) return null;
        return (
          <line
            key={date}
            x1={index}
            x2={index}
            y1={0}
            y2="100%"
            stroke={appColors.border.strong}
            strokeOpacity={month ? 0.6 : 0.25}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        );
      }),
    [days],
  );
  const monthLabels = days.flatMap((day, index) =>
    day.date.endsWith('-01')
      ? [{ index, label: monthFormat.format(utcDate(day.date)) }]
      : [],
  );

  /** The scale's top and the first day reaching it, where its guide line starts. */
  const { depthMaximumCm, deepestIndex } = useMemo(
    () =>
      days.reduce(
        (deepest, day, index) => {
          const depthCm = Math.max(day.depthCm, gridDepths[index] ?? 0);
          return depthCm > deepest.depthMaximumCm
            ? { depthMaximumCm: depthCm, deepestIndex: index }
            : deepest;
        },
        { depthMaximumCm: 1, deepestIndex: 0 },
      ),
    [days, gridDepths],
  );
  const depthY = useCallback(
    (centimetres: number) =>
      depthBaseline - (centimetres / depthMaximumCm) * (depthBaseline - captionHeight),
    [depthMaximumCm],
  );
  const depthChart = useMemo(() => {
    if (days.length === 0) return null;
    // Each shade is one compound path; retain actual thickness even for thin layers.
    const stacks = new Map<number, string>();
    for (const [index, day] of days.entries()) {
      let thickness = 0;
      let bottom = depthY(0);
      for (const [j, layer] of day.layers.entries()) {
        thickness += layer.thicknessCm;
        const top = depthY(j === day.layers.length - 1 ? day.depthCm : thickness);
        const shade = densityShade(layer.densityKgPerM3);
        const x = String(index);
        // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG path commands.
        const slice = `M ${x} ${String(bottom)} H ${String(index + 1)} V ${String(top)} H ${x} Z`;
        stacks.set(shade, (stacks.get(shade) ?? '') + slice);
        bottom = top;
      }
    }
    const gridPaths = linePaths(gridDepths, depthY);
    return (
      <>
        {/* Each shade rasterizes on its own; under the dialog's zoom, shared edges
            round apart. A 1 px outline in the fill colour closes those seams. */}
        <g shapeRendering="crispEdges">
          {Array.from(stacks, ([shade, path]) => (
            <path
              key={shade}
              d={path}
              fill={layerColor(shade)}
              stroke={layerColor(shade)}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </g>
        {gridPaths.map((path) => (
          <g key={path} fill="none" strokeDasharray={dash}>
            <path
              d={path}
              stroke={appColors.surface.panel}
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={path}
              stroke={gridColor}
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        ))}
      </>
    );
  }, [days, depthY, gridDepths]);

  const snowfallMaximum = Math.max(0, ...days.map((day) => day.snowfallMm));
  const meltMaximum = Math.max(0, ...days.map((day) => day.meltMm));
  const waterRange = snowfallMaximum + meltMaximum;
  const waterUsable = waterHeight - 2 - captionHeight;
  const waterScale = waterRange > 0 ? waterUsable / waterRange : 0;
  // Snowfall rises from the baseline and melt hangs below it on one scale.
  const waterBaseline =
    captionHeight +
    1 +
    (waterRange > 0 ? snowfallMaximum * waterScale : waterUsable / 2);

  const temperatureLow = Math.min(-5, ...days.map((day) => day.temperatureMinCelsius));
  const temperatureHigh = Math.max(5, ...days.map((day) => day.temperatureMaxCelsius));
  const temperatureY = (celsius: number) =>
    temperatureHeight -
    1 -
    ((celsius - temperatureLow) / (temperatureHigh - temperatureLow)) *
      (temperatureHeight - 1 - captionHeight);
  const temperatureBand = [
    ...days.map(
      (day, index) =>
        `${String(index + 0.5)} ${String(temperatureY(day.temperatureMaxCelsius))}`,
    ),
    ...days
      .map(
        (day, index) =>
          `${String(index + 0.5)} ${String(temperatureY(day.temperatureMinCelsius))}`,
      )
      .reverse(),
  ];

  // Use the same unscaled chart coordinates as the SVG, even when the dialog is zoomed.
  const selectAtPointer = (event: PointerEvent<HTMLElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const fraction = (event.clientX - bounds.left) / bounds.width;
    const index = Math.min(dayCount - 1, Math.max(0, Math.floor(fraction * dayCount)));
    const y = ((event.clientY - bounds.top) / bounds.height) * chartUnits;
    setSelection({ index, y });
  };
  function nearestValue(day: ChartDay, y: number) {
    if (y < depthHeight) {
      // A reference line crossing the pack must not hide a thin layer's density.
      let thickness = 0;
      for (const layer of day.layers) {
        thickness += layer.thicknessCm;
        if (y <= depthBaseline && y >= depthY(thickness)) {
          return { y, label: formatDensity(layer.densityKgPerM3, i18n) };
        }
      }
      const top = depthY(day.depthCm);
      if (
        day.gridDepthCm !== null &&
        Math.abs(y - depthY(day.gridDepthCm)) < Math.abs(top - y)
      ) {
        const grid = formatWeatherSnowDepthCentimetres(day.gridDepthCm, i18n);
        return { y: depthY(day.gridDepthCm), label: i18n._(msg`IFS grid ${grid}`) };
      }
      return { y: top, label: formatWeatherSnowDepthCentimetres(day.depthCm, i18n) };
    }
    if (y < depthHeight + waterHeight) {
      const baseline = depthHeight + waterBaseline;
      const snow = day.snowfallMm;
      const melt = day.meltMm;
      const snowY = baseline - snow * waterScale;
      const meltY = baseline + melt * waterScale;
      if (snow > 0 && (melt === 0 || y <= (snowY + meltY) / 2)) {
        return {
          y: snowY,
          label: `+${formatWeatherMillimetres(snow, i18n)}`,
        };
      }
      return {
        y: meltY,
        label: `${melt > 0 ? '−' : ''}${formatWeatherMillimetres(melt, i18n)}`,
      };
    }
    if (y >= chartHeight) return null;
    const offset = depthHeight + waterHeight;
    const high = day.temperatureMaxCelsius;
    const low = day.temperatureMinCelsius;
    const value =
      y - offset < (temperatureY(high) + temperatureY(low)) / 2 ? high : low;
    return {
      y: offset + temperatureY(value),
      label: formatWeatherTemperatureRange(value, value, i18n),
    };
  }
  const pointerY = selection?.y ?? null;
  const marker =
    shownDay && pointerY !== null ? nearestValue(shownDay, pointerY) : null;
  // The day readout hangs off the labelled marker, beside the cursor on its roomier
  // side: below an upper-half marker and above a lower-half one, so it never covers it.
  const readoutAnchorY = marker?.y ?? pointerY;
  const cursorLeft = cursorFraction < 0.5;
  const chartRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLDivElement>(null);
  // Its height depends on the day and on how many columns fit, so the vertical place
  // is measured after layout and clamped to the chart, which clips overflow. Runs
  // before paint on every render; React never sets `top` itself.
  useLayoutEffect(() => {
    const readout = readoutRef.current;
    const chart = chartRef.current;
    if (!readout || !chart) return;
    const chartPx = chart.getBoundingClientRect().height;
    const readoutPx = readout.getBoundingClientRect().height;
    let wantedPx = 4;
    if (readoutAnchorY !== null) {
      const anchorPx = (readoutAnchorY / chartUnits) * chartPx;
      wantedPx =
        readoutAnchorY < chartHeight / 2 ? anchorPx + 14 : anchorPx - 14 - readoutPx;
    }
    const topPx = Math.min(Math.max(0, wantedPx), Math.max(0, chartPx - readoutPx));
    // eslint-disable-next-line lingui/no-unlocalized-strings -- CSS length.
    readout.style.top = `${String(topPx)}px`;
  });
  // eslint-disable-next-line lingui/no-unlocalized-strings -- CSS length.
  const readoutRoom = `${String(Math.max(cursorFraction, 1 - cursorFraction) * 100)}cqw`;
  const stepWithKeys = (event: KeyboardEvent<HTMLElement>) => {
    const next =
      event.key === 'ArrowLeft'
        ? shownIndex - 1
        : event.key === 'ArrowRight'
          ? shownIndex + 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? dayCount - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    setSelection({ index: Math.min(dayCount - 1, Math.max(0, next)), y: null });
  };

  const cellElevation = formatElevation(snowpack.cellElevationMeters, i18n);
  const pointElevation = formatElevation(elevationMeters, i18n);
  const shiftFormat = new Intl.NumberFormat(i18n.locale, {
    maximumFractionDigits: 1,
    // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option token.
    signDisplay: 'exceptZero',
  });
  // exceptZero also suppresses the sign of a negative value rounded to zero.
  const minimum = shiftFormat.format(snowpack.temperatureShiftMinCelsius);
  const maximum = shiftFormat.format(snowpack.temperatureShiftMaxCelsius);
  const temperatureShift = minimum === maximum ? minimum : `${minimum}…${maximum}`;
  const precipitationFactor = formatNumber(snowpack.precipitationFactor, i18n, 2);
  // Model provenance, not a reading: a footnote that sits beside the chart legend.
  const ifsNote = (
    <Typography
      variant="caption"
      color="text.secondary"
      sx={{ mr: 'auto', fontVariantNumeric: 'tabular-nums', ...largeCaptionSx }}
    >
      {/* The range and its unit never wrap apart. */}
      <Trans>
        IFS grid cell at {cellElevation}, adjusted to this point:{' '}
        <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
          {temperatureShift} °C
        </Box>
        , precipitation ×{precipitationFactor}
      </Trans>
    </Typography>
  );
  const depthMaximum = formatWeatherSnowDepthCentimetres(depthMaximumCm, i18n);

  return (
    <Dialog
      open
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      // A phone keeps 8 px around the dialog instead of MUI's 32 px, for the chart's width.
      slotProps={{
        paper: {
          sx: {
            // Larger screens give the season charts width; text and controls keep
            // the app's size.
            '@media (min-width: 1000px)': { maxWidth: 800 },
            [largeDialog]: { maxWidth: 1200 },
            '@media (max-width: 599.95px)': {
              m: 1,
              width: 'calc(100% - 16px)',
              maxHeight: 'calc(100% - 16px)',
            },
          },
        },
      }}
      aria-labelledby="snow-model-dialog-title"
      // eslint-disable-next-line lingui/no-unlocalized-strings -- DOM element ID.
      aria-describedby="snow-model-dialog-location"
    >
      {/* Before the title: MUI drops the content's top padding only right after it. */}
      <IconButton
        aria-label={t`Close`}
        onClick={onClose}
        sx={{ position: 'absolute', top: 8, right: 8 }}
      >
        <CloseIcon />
      </IconButton>
      {/* MUI gives an unlabelled title the dialog's label ID; the name excludes the place. */}
      <DialogTitle id="snow-model-dialog-heading" sx={{ pr: 6 }}>
        <span id="snow-model-dialog-title">
          <Trans>Snow model at {pointElevation}</Trans>
        </span>
        <Stack
          component="span"
          direction="row"
          spacing={0.5}
          sx={{ alignItems: 'center', minWidth: 0, color: 'text.secondary' }}
        >
          <LocationOnOutlinedIcon aria-hidden="true" sx={{ fontSize: 18 }} />
          <Typography
            id="snow-model-dialog-location"
            variant="body2"
            component="span"
            sx={{ minWidth: 0, color: 'inherit', fontVariantNumeric: 'tabular-nums' }}
          >
            {[
              placeName,
              `${coordinateFormatter.format(coordinate.latitude)}, ${coordinateFormatter.format(coordinate.longitude)}`,
            ]
              .filter((part) => part !== null)
              .join(' · ')}
          </Typography>
        </Stack>
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          {current === null ? null : (
            <Box sx={tileRowSx(3)}>
              <StateTile
                label={t`Snow depth`}
                value={formatWeatherSnowDepthCentimetres(current.depthCm, i18n)}
              />
              <StateTile
                label={t`Water in the snow`}
                value={formatMillimetres(current.waterMm, i18n)}
              />
              <StateTile
                label={t`Density`}
                value={
                  current.densityKgPerM3 === null
                    ? '–'
                    : formatDensity(current.densityKgPerM3, i18n)
                }
              />
            </Box>
          )}
          {!seasonal && (
            <Typography variant="body2">
              {snowpack.cover === 'glacier' ? (
                <Trans>Glacier: only fresh snow is shown.</Trans>
              ) : (
                <Trans>Older snow may remain. Only fresh snow is shown.</Trans>
              )}
            </Typography>
          )}
          {seasonal && snowpack.ifsStart !== null && (
            <Typography variant="body2" color="text.secondary">
              <Trans>
                No melt-out could be confirmed in the past year. The season starts on{' '}
                {ifsStartDate} from the IFS snow depth, adjusted to this height:{' '}
                {ifsStartDepth}.
              </Trans>
            </Typography>
          )}
          <FreshSnowTiles snowpack={snowpack} />
          {days.length === 0 ? null : (
            <Box>
              <Box
                ref={chartRef}
                role="slider"
                tabIndex={0}
                aria-label={t`Day of the snow season`}
                aria-valuemin={0}
                aria-valuemax={dayCount - 1}
                aria-valuenow={shownIndex}
                aria-valuetext={[shownDate, shownDetails].join(' · ')}
                onPointerMove={selectAtPointer}
                onPointerDown={selectAtPointer}
                onPointerLeave={() => {
                  setSelection(null);
                }}
                onBlur={() => {
                  setSelection(null);
                }}
                onKeyDown={stepWithKeys}
                sx={{
                  position: 'relative',
                  cursor: 'crosshair',
                  touchAction: 'pan-y',
                  // Lets the day readout size itself in cqw against the chart's width.
                  containerType: 'inline-size',
                  outline: (theme) => `1px solid ${theme.palette.divider}`,
                  borderRadius: 1.25,
                  overflow: 'hidden',
                  '&:focus-visible': {
                    outline: (theme) => `2px solid ${theme.palette.primary.main}`,
                    outlineOffset: 2,
                  },
                }}
              >
                <ChartPanel
                  caption={t`Snow depth`}
                  aside={depthMaximum}
                  asideY={depthY(depthMaximumCm)}
                  height={depthHeight}
                  dayCount={dayCount}
                  nowX={nowX}
                  timeGrid={timeGrid}
                >
                  {/* Leads from the deepest snow to its label at the right edge. */}
                  <line
                    x1={deepestIndex + 0.5}
                    x2={dayCount}
                    y1={depthY(depthMaximumCm)}
                    y2={depthY(depthMaximumCm)}
                    stroke={appColors.border.strong}
                    strokeWidth={1}
                    strokeDasharray={dash}
                    vectorEffect="non-scaling-stroke"
                  />
                  {depthChart}
                </ChartPanel>
                <ChartPanel
                  caption={t`Water, mm/day`}
                  aside={
                    <Stack direction="row" spacing={1}>
                      <LegendItem>
                        <LegendSwatch kind="area" color={snowfallColor} />
                        <Trans>snowfall</Trans>
                      </LegendItem>
                      <LegendItem>
                        <LegendSwatch kind="area" color={meltColor} />
                        <Trans>melt</Trans>
                      </LegendItem>
                    </Stack>
                  }
                  height={waterHeight}
                  dayCount={dayCount}
                  nowX={nowX}
                  timeGrid={timeGrid}
                >
                  <line
                    x1={0}
                    x2={dayCount}
                    y1={waterBaseline}
                    y2={waterBaseline}
                    stroke={appColors.border.strong}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                  {days.map((day, index) => (
                    <g key={day.date}>
                      {day.snowfallMm > 0 ? (
                        <rect
                          x={index + 0.1}
                          y={waterBaseline - day.snowfallMm * waterScale}
                          width={0.8}
                          height={day.snowfallMm * waterScale}
                          fill={snowfallColor}
                        />
                      ) : null}
                      {day.meltMm > 0 ? (
                        <rect
                          x={index + 0.1}
                          y={waterBaseline}
                          width={0.8}
                          height={day.meltMm * waterScale}
                          fill={meltColor}
                        />
                      ) : null}
                    </g>
                  ))}
                </ChartPanel>
                <ChartPanel
                  caption={t`Temperature, °C`}
                  aside={formatWeatherTemperatureRange(0, 0, i18n)}
                  asideY={temperatureY(0)}
                  height={temperatureHeight}
                  dayCount={dayCount}
                  nowX={nowX}
                  timeGrid={timeGrid}
                >
                  <defs>
                    <linearGradient
                      id={temperatureGradientId}
                      gradientUnits="userSpaceOnUse"
                      x1={0}
                      x2={0}
                      // Upward from the coldest stop, so offsets ascend as SVG requires.
                      y1={temperatureY(coldestCelsius)}
                      y2={temperatureY(warmestCelsius)}
                    >
                      {temperatureScale.map(({ celsius, color }) => (
                        <stop
                          key={celsius}
                          offset={
                            (celsius - coldestCelsius) /
                            (warmestCelsius - coldestCelsius)
                          }
                          stopColor={color}
                        />
                      ))}
                    </linearGradient>
                  </defs>
                  {temperatureBand.length === 0 ? null : (
                    <path
                      d={svgPath(temperatureBand, true)}
                      fill={`url(#${temperatureGradientId})`}
                      fillOpacity={0.75}
                    />
                  )}
                  <line
                    x1={0}
                    x2={dayCount}
                    y1={temperatureY(0)}
                    y2={temperatureY(0)}
                    stroke={appColors.brand.deepSpace}
                    strokeWidth={1}
                    strokeDasharray={dash}
                    vectorEffect="non-scaling-stroke"
                  />
                </ChartPanel>
                <Box sx={{ position: 'relative', ...chartRowSx(monthAxisHeight) }}>
                  {monthLabels.map(({ index, label }) => (
                    <Typography
                      key={index}
                      variant="caption"
                      color="text.secondary"
                      aria-hidden="true"
                      sx={{
                        position: 'absolute',
                        top: 0,
                        left: `${String((index / dayCount) * 100)}%`,
                        px: 0.5,
                        ...chartTextSx(monthAxisHeight),
                        whiteSpace: 'nowrap',
                        pointerEvents: 'none',
                      }}
                    >
                      {label}
                    </Typography>
                  ))}
                </Box>
                {selection === null || shownDay === undefined ? null : (
                  <>
                    <Box
                      aria-hidden="true"
                      sx={{
                        position: 'absolute',
                        top: 0,
                        bottom: `${String((monthAxisHeight / chartUnits) * 100)}%`,
                        left: `${String(cursorFraction * 100)}%`,
                        borderLeft: 1,
                        borderColor: 'text.secondary',
                        pointerEvents: 'none',
                      }}
                    />
                    {marker === null ? null : (
                      <Box
                        aria-hidden="true"
                        style={{ top: `${String((marker.y / chartUnits) * 100)}%` }}
                        sx={{
                          position: 'absolute',
                          left: `${String(cursorFraction * 100)}%`,
                          pointerEvents: 'none',
                        }}
                      >
                        <Box
                          sx={{
                            position: 'absolute',
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            bgcolor: gridColor,
                            border: `2px solid ${appColors.surface.panel}`,
                            transform: 'translate(-50%, -50%)',
                          }}
                        />
                        <Typography
                          component="output"
                          variant="caption"
                          sx={{
                            position: 'absolute',
                            left: cursorLeft ? 8 : undefined,
                            right: cursorLeft ? undefined : 8,
                            transform: 'translateY(-50%)',
                            whiteSpace: 'nowrap',
                            bgcolor: gridColor,
                            color: appColors.text.inverse,
                            px: 0.5,
                            fontWeight: 600,
                            borderRadius: 0.75,
                            ...largeCaptionSx,
                          }}
                        >
                          {marker.label}
                        </Typography>
                      </Box>
                    )}
                    {/* Floats over the chart, so pointing never moves the layout. */}
                    <Box
                      ref={readoutRef}
                      aria-hidden="true"
                      sx={{
                        position: 'absolute',
                        left: cursorLeft
                          ? `calc(${String(cursorFraction * 100)}% + 8px)`
                          : undefined,
                        right: cursorLeft
                          ? undefined
                          : `calc(${String((1 - cursorFraction) * 100)}% + 8px)`,
                        width: 'max-content',
                        '& .MuiTypography-caption': largeCaptionSx,
                        px: 0.75,
                        py: 0.25,
                        borderRadius: 1,
                        bgcolor: 'background.paper',
                        boxShadow: 2,
                        pointerEvents: 'none',
                      }}
                    >
                      <DayReadout
                        day={shownDay}
                        date={shownDate}
                        // The room beside the cursor, less its 8 px gap and 12 px padding.
                        maxWidth={`min(268px, calc(${readoutRoom} - 24px))`}
                      />
                    </Box>
                  </>
                )}
              </Box>
              {/* From 600 px the note and the legend share a line when both fit;
                  otherwise the legend moves below as one group. A phone shows the
                  legend first, the density scale on its own line, then the note. */}
              <Stack
                sx={{
                  flexDirection: { xs: 'column-reverse', sm: 'row' },
                  flexWrap: { sm: 'wrap' },
                  alignItems: { xs: 'flex-start', sm: 'baseline' },
                  columnGap: 1.5,
                  rowGap: { xs: 0.5, sm: 0.25 },
                  mt: 0.75,
                  '& .MuiTypography-caption': largeCaptionSx,
                }}
              >
                {ifsNote}
                <Stack
                  direction="row"
                  sx={{
                    flexWrap: 'wrap',
                    justifyContent: { xs: 'flex-start', sm: 'flex-end' },
                    columnGap: 1.5,
                    rowGap: 0.25,
                    ml: { sm: 'auto' },
                    '@media (max-width: 599.95px)': {
                      '& > :first-of-type': { flexBasis: '100%' },
                    },
                  }}
                >
                  <LegendItem>
                    <Typography variant="caption" color="text.secondary">
                      <Trans>Layer density, kg/m³</Trans>
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {formatNumber(50, i18n)}
                    </Typography>
                    <Box
                      aria-hidden="true"
                      sx={{
                        width: 48,
                        height: 8,
                        background: `linear-gradient(to right, ${powderColor}, ${settledColor} ${String((powderLimit / 63) * 100)}%, ${appColors.brand.deepSpace})`,
                      }}
                    />
                    <Typography variant="caption" color="text.secondary">
                      {formatNumber(550, i18n)}+
                    </Typography>
                  </LegendItem>
                  {hasGrid ? (
                    <LegendItem>
                      <LegendSwatch kind="dashed" color={gridColor} />
                      <Typography variant="caption" color="text.secondary">
                        <Trans>IFS grid</Trans>
                      </Typography>
                    </LegendItem>
                  ) : (
                    <Typography variant="caption" role="status" color="text.secondary">
                      {grid === undefined ? (
                        <Trans>Loading IFS snow depth…</Trans>
                      ) : (
                        <Trans>IFS snow depth unavailable.</Trans>
                      )}
                    </Typography>
                  )}
                  <LegendItem>
                    <LegendSwatch kind="area" color={forecastShade} />
                    <Typography variant="caption" color="text.secondary">
                      <Trans>Forecast</Trans>
                    </Typography>
                  </LegendItem>
                </Stack>
              </Stack>
            </Box>
          )}
          {days.length === 0 ? ifsNote : null}
        </Stack>
      </DialogContent>
    </Dialog>
  );
}
