import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import AcUnitOutlinedIcon from '@mui/icons-material/AcUnitOutlined';
import CloseIcon from '@mui/icons-material/Close';
import CompressOutlinedIcon from '@mui/icons-material/CompressOutlined';
import EastIcon from '@mui/icons-material/East';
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
  useId,
  useMemo,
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
import type { MapCoordinate } from '@/presentation/map/mapTypes';
import { appColors } from '@/presentation/theme/appColors';
import {
  formatWeatherSnowDepthCentimetres,
  formatWeatherTemperatureRange,
} from '@/presentation/weather/weatherFormatters';

/** Room at the top of each chart panel for its caption. */
const captionHeight = 14;
const monthAxisHeight = 16;
const depthHeight = 136;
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

/** One strip of the season chart; children draw in day and pixel units. */
function ChartPanel({
  caption,
  aside,
  height,
  dayCount,
  nowX,
  monthStarts,
  children,
}: {
  readonly caption: string;
  readonly aside?: ReactNode;
  readonly height: number;
  readonly dayCount: number;
  readonly nowX: number;
  readonly monthStarts: readonly number[];
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Box sx={{ position: 'relative', height, borderBottom: 1, borderColor: 'divider' }}>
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
        {monthStarts.map((index) => (
          <line
            key={index}
            x1={index}
            x2={index}
            y1={0}
            y2={height}
            stroke={appColors.border.default}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {children}
      </Box>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{
          position: 'absolute',
          top: 0,
          left: 4,
          fontSize: 10,
          lineHeight: `${String(captionHeight)}px`,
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
            top: 0,
            right: 4,
            fontSize: 10,
            lineHeight: `${String(captionHeight)}px`,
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

function StateTile({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): ReactElement {
  return (
    <Box
      sx={{
        flex: 1,
        minWidth: 0,
        px: 1,
        py: 0.75,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1.25,
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {label}
      </Typography>
      <Typography
        variant="subtitle1"
        sx={{ fontWeight: 700, lineHeight: 1.25, fontVariantNumeric: 'tabular-nums' }}
      >
        {value}
      </Typography>
    </Box>
  );
}

/** One season day's end-of-day snowpack and what changed it. */
function describeDay(day: PointSnowpackDay, i18n: I18n): string {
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
}: {
  readonly day: PointSnowpackDay;
  readonly date: string;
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
          gridTemplateColumns: 'repeat(2, max-content)',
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

/**
 * What the point snow model computed: the current snowpack, how the grid cell's weather
 * was moved to the point, and the season day by day. Pointing at or arrowing through
 * the chart reads out one day.
 */
export function SnowModelDialog({
  open,
  onClose,
  snowpack,
  elevationMeters,
  coordinate,
  placeName,
  currentTime,
}: SnowModelDialogProps): ReactElement {
  const { i18n, t } = useLingui();
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const { days, current } = snowpack;
  // A fragment reference; React's IDs carry characters `url(#…)` would need escaped.
  // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG element ID.
  const temperatureGradientId = `snow-temperature-${useId().replace(/[^\w-]/gu, '')}`;
  const dayCount = Math.max(1, days.length);
  const todayIndex = days.findIndex((day) => day.date === currentTime.slice(0, 10));
  const nowX =
    todayIndex < 0 ? dayCount : todayIndex + Number(currentTime.slice(11, 13)) / 24;
  const shownIndex = selectedIndex ?? (todayIndex < 0 ? dayCount - 1 : todayIndex);
  const shownDay = days[shownIndex];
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
  const cursorFraction = (shownIndex + 0.5) / dayCount;
  const monthStarts = days.flatMap((day, index) =>
    index > 0 && day.date.endsWith('-01') ? [index] : [],
  );
  const monthLabels = days.flatMap((day, index) =>
    day.date.endsWith('-01')
      ? [{ index, label: monthFormat.format(utcDate(day.date)) }]
      : [],
  );

  const depthMaximumCm = useMemo(
    () =>
      days.reduce(
        (maximum, day) => Math.max(maximum, day.depthCm, day.gridDepthCm ?? 0),
        1,
      ),
    [days],
  );
  const depthChart = useMemo(() => {
    if (!open || days.length === 0) return null;
    const depthY = (centimetres: number) =>
      depthHeight - (centimetres / depthMaximumCm) * (depthHeight - captionHeight);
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
    const grid = linePaths(
      days.map((day) => day.gridDepthCm),
      depthY,
    );
    return (
      <>
        <g shapeRendering="crispEdges">
          {Array.from(stacks, ([shade, path]) => (
            <path
              key={shade}
              d={path}
              fill={`color-mix(in srgb, ${appColors.brand.sky}, ${appColors.brand.deepSpace} ${String((shade / 63) * 100)}%)`}
            />
          ))}
        </g>
        {grid.map((path) => (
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
  }, [open, days, depthMaximumCm]);

  const waterHeight = 56;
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

  const temperatureHeight = 56;
  const seasonMinimumCelsius = Math.min(
    ...days.map((day) => day.temperatureMinCelsius),
  );
  const seasonMaximumCelsius = Math.max(
    ...days.map((day) => day.temperatureMaxCelsius),
  );
  const temperatureLow = Math.min(-5, seasonMinimumCelsius);
  const temperatureHigh = Math.max(5, seasonMaximumCelsius);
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

  const selectAtPointer = (event: PointerEvent<HTMLElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const fraction = (event.clientX - bounds.left) / bounds.width;
    setSelectedIndex(
      Math.min(dayCount - 1, Math.max(0, Math.floor(fraction * dayCount))),
    );
  };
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
    setSelectedIndex(Math.min(dayCount - 1, Math.max(0, next)));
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
  const visibleShift = temperatureShift.replace('…', '…\u200b');
  const precipitationFactor = formatNumber(snowpack.precipitationFactor, i18n, 2);
  const depthMaximum = formatWeatherSnowDepthCentimetres(depthMaximumCm, i18n);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      // A phone keeps 8 px around the dialog instead of MUI's 32 px, for the chart's width.
      slotProps={{
        paper: {
          sx: {
            // Keep the compact layout through 800 × 680, then scale text and charts together.
            zoom: 'clamp(1, min(100vw / 800px, 100dvh / 680px), 1.25)',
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
            <Stack direction="row" spacing={1}>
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
            </Stack>
          )}
          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: 'flex-end' }}
            aria-label={t`The IFS cell at ${cellElevation} moved to this point at ${pointElevation}: ${temperatureShift} °C, precipitation ×${precipitationFactor}`}
            role="group"
          >
            <Box>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: 'block' }}
              >
                <Trans>IFS grid cell</Trans>
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {cellElevation}
              </Typography>
            </Box>
            <Stack sx={{ alignItems: 'center', minWidth: 0 }}>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontVariantNumeric: 'tabular-nums', textAlign: 'center' }}
              >
                <Trans>
                  {visibleShift} °C · precipitation ×{precipitationFactor}
                </Trans>
              </Typography>
              <EastIcon
                aria-hidden="true"
                sx={{ color: 'text.secondary', fontSize: 20 }}
              />
            </Stack>
            <Box>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: 'block' }}
              >
                <Trans>This point</Trans>
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {pointElevation}
              </Typography>
            </Box>
          </Stack>
          {days.length === 0 ? null : (
            <Box>
              <Box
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
                  setSelectedIndex(null);
                }}
                onBlur={() => {
                  setSelectedIndex(null);
                }}
                onKeyDown={stepWithKeys}
                sx={{
                  position: 'relative',
                  cursor: 'crosshair',
                  touchAction: 'pan-y',
                  border: 1,
                  borderColor: 'divider',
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
                  height={depthHeight}
                  dayCount={dayCount}
                  nowX={nowX}
                  monthStarts={monthStarts}
                >
                  {depthChart}
                </ChartPanel>
                <ChartPanel
                  caption={t`Snowfall and melt, mm of water a day`}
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
                  monthStarts={monthStarts}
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
                  caption={t`Temperature at this point, °C`}
                  aside={formatWeatherTemperatureRange(
                    seasonMinimumCelsius,
                    seasonMaximumCelsius,
                    i18n,
                  )}
                  height={temperatureHeight}
                  dayCount={dayCount}
                  nowX={nowX}
                  monthStarts={monthStarts}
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
                <Box sx={{ position: 'relative', height: monthAxisHeight }}>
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
                        fontSize: 10,
                        lineHeight: `${String(monthAxisHeight)}px`,
                        whiteSpace: 'nowrap',
                        pointerEvents: 'none',
                      }}
                    >
                      {label}
                    </Typography>
                  ))}
                </Box>
                {selectedIndex === null || shownDay === undefined ? null : (
                  <>
                    <Box
                      aria-hidden="true"
                      sx={{
                        position: 'absolute',
                        top: 0,
                        bottom: monthAxisHeight,
                        left: `${String(cursorFraction * 100)}%`,
                        borderLeft: 1,
                        borderColor: 'text.secondary',
                        pointerEvents: 'none',
                      }}
                    />
                    {/* Floats over the chart, so pointing never moves the layout. */}
                    <Box
                      aria-hidden="true"
                      sx={{
                        position: 'absolute',
                        top: captionHeight + 2,
                        left: `${String(cursorFraction * 100)}%`,
                        transform: `translateX(${String(-cursorFraction * 100)}%)`,
                        // Its own width, not the room left of the cursor, which
                        // squeezes it near the right edge.
                        width: 'max-content',
                        maxWidth: 'min(280px, 100%)',
                        px: 0.75,
                        py: 0.25,
                        borderRadius: 1,
                        bgcolor: 'background.paper',
                        boxShadow: 2,
                        pointerEvents: 'none',
                      }}
                    >
                      <DayReadout day={shownDay} date={shownDate} />
                    </Box>
                  </>
                )}
              </Box>
              <Stack
                direction="row"
                sx={{
                  flexWrap: 'wrap',
                  justifyContent: 'flex-end',
                  columnGap: 1.5,
                  rowGap: 0.25,
                  mt: 0.75,
                }}
              >
                <LegendItem>
                  <Typography variant="caption">
                    <Trans>Layer density, kg/m³</Trans>
                  </Typography>
                  <Typography variant="caption">{formatNumber(50, i18n)}</Typography>
                  <Box
                    aria-hidden="true"
                    sx={{
                      width: 48,
                      height: 8,
                      background: `linear-gradient(to right, ${appColors.brand.sky}, ${appColors.brand.deepSpace})`,
                    }}
                  />
                  <Typography variant="caption">{formatNumber(550, i18n)}+</Typography>
                </LegendItem>
                <LegendItem>
                  <LegendSwatch kind="dashed" color={gridColor} />
                  <Typography variant="caption">
                    <Trans>IFS grid</Trans>
                  </Typography>
                </LegendItem>
                <LegendItem>
                  <LegendSwatch kind="area" color={forecastShade} />
                  <Typography variant="caption">
                    <Trans>Forecast</Trans>
                  </Typography>
                </LegendItem>
              </Stack>
            </Box>
          )}
        </Stack>
      </DialogContent>
    </Dialog>
  );
}
