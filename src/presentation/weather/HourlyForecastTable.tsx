import { Trans, useLingui } from '@lingui/react/macro';
import CloseOutlinedIcon from '@mui/icons-material/CloseOutlined';
import CloseFullscreenOutlinedIcon from '@mui/icons-material/CloseFullscreenOutlined';
import AcUnitOutlinedIcon from '@mui/icons-material/AcUnitOutlined';
import ChevronLeftOutlinedIcon from '@mui/icons-material/ChevronLeftOutlined';
import ChevronRightOutlinedIcon from '@mui/icons-material/ChevronRightOutlined';
import OpenInFullOutlinedIcon from '@mui/icons-material/OpenInFullOutlined';
import OpenInNewOutlinedIcon from '@mui/icons-material/OpenInNewOutlined';
import { Box, Button, IconButton, Paper, Stack, Typography } from '@mui/material';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type TransitionEvent as ReactTransitionEvent,
} from 'react';
import { createPortal } from 'react-dom';

import type { PointWeatherForecast } from '@/application/weather/GetPointWeatherForecast';
import type { HourlyWeatherForecast } from '@/application/ports/WeatherForecastGateway';
import { appColors } from '@/presentation/theme/appColors';
import { WeatherConditionIcon } from '@/presentation/weather/WeatherConditionIcon';
import { describeWmoWeatherCode } from '@/presentation/weather/weatherConditionLabels';
import {
  formatWeatherMillimetresValue,
  formatWeatherSnowDepthCentimetresValue,
  formatWeatherVisibilityKilometres,
  formatWeatherWindMetresPerSecond,
} from '@/presentation/weather/weatherFormatters';

const labelColumnWidth = 64;
const hourColumnWidth = 40;
const visibleHourCount = 24;
const dataWidth = hourColumnWidth * visibleHourCount;
const tableWidth = labelColumnWidth + dataWidth;
const floatingPanelHeight = 422;
const floatingViewportMargin = 12;
const expandedPanelWidth = tableWidth + 2;
const hourlyChartBottom = 56;
const temperatureChartTop = 26;
const precipitationChartTop = 32;
const precipitationBarWidth = 10;
type WindSeverity = 'neutral' | 'strong' | 'critical';
type WindMetric = 'wind' | 'gusts';
type WeatherGradientMetric = 'cloud' | 'visibility';
type HourlyGradientMetric = WindMetric | WeatherGradientMetric;

interface HourlyCellStyle {
  readonly color: string;
  readonly fontWeight: number;
}
const criticalWindCellStyle: HourlyCellStyle = {
  color: 'error.main',
  fontWeight: 700,
};
const strongWindCellStyle: HourlyCellStyle = {
  color: 'warning.dark',
  fontWeight: 700,
};
interface MouseDragState {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startScrollLeft: number;
}
type ExpansionPhase = 'compact' | 'opening' | 'open' | 'closing';
interface ExpandedLayout {
  readonly left: number;
  readonly top: number;
  readonly height: number;
  readonly compactWidth: number;
}
interface FloatingPanelLayout {
  readonly compactHeight: number;
  readonly compactLeft: number;
  readonly compactTop: number;
  readonly compactWidth: number;
  readonly expandedHeight: number;
  readonly expandedLeft: number;
  readonly expandedTop: number;
  readonly expandedWidth: number;
}

function floatingPanelLayout(anchorElement: HTMLElement): FloatingPanelLayout {
  const bounds = anchorElement.getBoundingClientRect();
  const availableHeight = Math.max(1, window.innerHeight - floatingViewportMargin * 2);
  const availableWidth = Math.max(1, window.innerWidth - floatingViewportMargin * 2);
  const expandedHeight = Math.min(floatingPanelHeight, availableHeight);
  const expandedWidth = Math.min(expandedPanelWidth, availableWidth);
  const compactHeight = Math.min(expandedHeight, Math.max(1, bounds.height));
  const compactWidth = Math.min(expandedWidth, Math.max(1, bounds.width));
  const maximumLeft = Math.max(
    floatingViewportMargin,
    window.innerWidth - expandedWidth - floatingViewportMargin,
  );
  const maximumTop = Math.max(
    floatingViewportMargin,
    window.innerHeight - expandedHeight - floatingViewportMargin,
  );
  return {
    compactHeight,
    compactLeft: bounds.left,
    compactTop: bounds.top,
    compactWidth,
    expandedHeight,
    expandedLeft: Math.max(floatingViewportMargin, Math.min(bounds.left, maximumLeft)),
    expandedTop: Math.max(floatingViewportMargin, Math.min(bounds.top, maximumTop)),
    expandedWidth,
  };
}

interface HourlyRowProps {
  readonly label: string;
  readonly hours: readonly HourlyWeatherForecast[];
  readonly height: number;
  readonly chart?: ReactNode;
  readonly cellStyle?: (hour: HourlyWeatherForecast) => HourlyCellStyle | undefined;
  readonly cellRole?: 'cell' | 'columnheader';
  readonly cellLabel: (hour: HourlyWeatherForecast) => string;
  readonly renderCell: (hour: HourlyWeatherForecast, index: number) => ReactNode;
}

function localWeekday(
  timestamp: string,
  weekdayFormatter: Intl.DateTimeFormat,
): string {
  const year = Number(timestamp.slice(0, 4));
  const month = Number(timestamp.slice(5, 7));
  const day = Number(timestamp.slice(8, 10));
  return weekdayFormatter.format(Date.UTC(year, month - 1, day));
}
function startsLocalDay(
  hours: readonly HourlyWeatherForecast[],
  index: number,
): boolean {
  if (index === 0) return true;
  const hour = hours[index];
  const previousHour = hours[index - 1];
  return (
    hour !== undefined &&
    previousHour !== undefined &&
    hour.time.slice(0, 10) !== previousHour.time.slice(0, 10)
  );
}

function windSeverity(metresPerSecond: number): WindSeverity {
  if (metresPerSecond >= 25) return 'critical';
  if (metresPerSecond >= 15) return 'strong';
  return 'neutral';
}

function windCellStyle(metresPerSecond: number): HourlyCellStyle | undefined {
  const severity = windSeverity(metresPerSecond);
  if (severity === 'critical') return criticalWindCellStyle;
  if (severity === 'strong') return strongWindCellStyle;
  return undefined;
}
function windMetricMetresPerSecond(
  hour: HourlyWeatherForecast,
  metric: WindMetric,
): number {
  return metric === 'wind' ? hour.windSpeedMetresPerSecond : hour.windGustsMetresPerSecond;
}

interface RgbColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

const blueRgb = { red: 2, green: 136, blue: 209 } as const;
const greenRgb = { red: 46, green: 173, blue: 91 } as const;
const amberRgb = { red: 255, green: 183, blue: 3 } as const;
const redRgb = { red: 229, green: 57, blue: 53 } as const;
const orangeRgb = { red: 251, green: 133, blue: 0 } as const;
const panelRgb = { red: 255, green: 255, blue: 255 } as const;
const cloudLightGrayRgb = { red: 225, green: 231, blue: 234 } as const;
const cloudDarkGrayRgb = { red: 138, green: 154, blue: 161 } as const;
const mapRgb = { red: 216, green: 216, blue: 211 } as const;
const skyRgb = { red: 142, green: 202, blue: 230 } as const;
/* eslint-disable lingui/no-unlocalized-strings -- CSS color tokens. */
const cloudLightGray = '#E1E7EA';
const cloudDarkGray = '#8A9AA1';
/* eslint-enable lingui/no-unlocalized-strings */

function interpolateColor(start: RgbColor, end: RgbColor, progress: number): string {
  const red = Math.round(start.red + (end.red - start.red) * progress);
  const green = Math.round(start.green + (end.green - start.green) * progress);
  const blue = Math.round(start.blue + (end.blue - start.blue) * progress);
  // eslint-disable-next-line lingui/no-unlocalized-strings -- CSS color token.
  return `rgb(${red.toString()}, ${green.toString()}, ${blue.toString()})`;
}
function windGradientColor(metresPerSecond: number): string {
  if (metresPerSecond <= 0) return appColors.surface.panel;
  if (metresPerSecond < 8) {
    return interpolateColor(panelRgb, greenRgb, metresPerSecond / 8);
  }
  if (metresPerSecond < 15) {
    return interpolateColor(greenRgb, amberRgb, (metresPerSecond - 8) / 7);
  }
  if (metresPerSecond < 20) {
    return interpolateColor(amberRgb, orangeRgb, (metresPerSecond - 15) / 5);
  }
  if (metresPerSecond < 25) {
    return interpolateColor(orangeRgb, redRgb, (metresPerSecond - 20) / 5);
  }
  return appColors.marker.red;
}
function weatherGradientValue(
  hour: HourlyWeatherForecast,
  metric: WeatherGradientMetric,
): number {
  return metric === 'cloud' ? hour.cloudCoverPercent : hour.visibilityMeters / 1_000;
}
function cloudGradientColor(percent: number): string {
  if (percent <= 0) return appColors.surface.panel;
  if (percent < 25) {
    return interpolateColor(panelRgb, cloudLightGrayRgb, percent / 25);
  }
  if (percent === 25) return cloudLightGray;
  if (percent < 100) {
    return interpolateColor(cloudLightGrayRgb, cloudDarkGrayRgb, (percent - 25) / 75);
  }
  return cloudDarkGray;
}
function visibilityGradientColor(kilometres: number): string {
  if (kilometres <= 5) return appColors.surface.map;
  if (kilometres < 30) {
    return interpolateColor(mapRgb, panelRgb, (kilometres - 5) / 25);
  }
  if (kilometres === 30) return appColors.surface.panel;
  if (kilometres < 100) {
    return interpolateColor(panelRgb, skyRgb, (kilometres - 30) / 70);
  }
  return appColors.brand.sky;
}
function weatherGradientColor(metric: WeatherGradientMetric, value: number): string {
  return metric === 'cloud'
    ? cloudGradientColor(value)
    : visibilityGradientColor(value);
}
function hourlyGradientValue(
  hour: HourlyWeatherForecast,
  metric: HourlyGradientMetric,
): number {
  return metric === 'wind' || metric === 'gusts'
    ? windMetricMetresPerSecond(hour, metric)
    : weatherGradientValue(hour, metric);
}
function hourlyGradientColor(metric: HourlyGradientMetric, value: number): string {
  return metric === 'wind' || metric === 'gusts'
    ? windGradientColor(value)
    : weatherGradientColor(metric, value);
}

function temperatureColor(temperatureCelsius: number): string {
  if (temperatureCelsius <= 0) return appColors.marker.blue;
  if (temperatureCelsius < 10) {
    return interpolateColor(blueRgb, greenRgb, temperatureCelsius / 10);
  }
  if (temperatureCelsius === 10) return appColors.marker.green;
  if (temperatureCelsius < 20) {
    return interpolateColor(greenRgb, amberRgb, (temperatureCelsius - 10) / 10);
  }
  if (temperatureCelsius === 20) return appColors.brand.amber;
  if (temperatureCelsius < 30) {
    return interpolateColor(amberRgb, redRgb, (temperatureCelsius - 20) / 10);
  }
  return appColors.marker.red;
}

function temperatureDomain(hours: readonly HourlyWeatherForecast[]): [number, number] {
  const first = hours[0];
  if (first === undefined) return [-1, 1];
  let minimum = first.temperatureCelsius;
  let maximum = first.temperatureCelsius;
  for (let index = 1; index < hours.length; index += 1) {
    const hour = hours[index];
    if (hour === undefined) continue;
    minimum = Math.min(minimum, hour.temperatureCelsius);
    maximum = Math.max(maximum, hour.temperatureCelsius);
  }
  return minimum === maximum ? [minimum - 1, maximum + 1] : [minimum - 2, maximum + 2];
}
function temperatureChartY(
  temperatureCelsius: number,
  domain: readonly [number, number],
): number {
  const [minimum, maximum] = domain;
  const progress = (temperatureCelsius - minimum) / (maximum - minimum);
  return hourlyChartBottom - progress * (hourlyChartBottom - temperatureChartTop);
}

function precipitationMaximum(hours: readonly HourlyWeatherForecast[]): number {
  let maximum = 0;
  for (const hour of hours) {
    maximum = Math.max(maximum, hour.precipitationMm);
  }
  return Math.max(1, maximum);
}
function precipitationBarY(precipitationMm: number, maximum: number): number {
  const barHeight =
    (precipitationMm / maximum) * (hourlyChartBottom - precipitationChartTop);
  return hourlyChartBottom - barHeight;
}

function TemperatureChart({
  hours,
  domain,
}: {
  readonly hours: readonly HourlyWeatherForecast[];
  readonly domain: readonly [number, number];
}): ReactElement {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG element ID.
  const gradientId = `hourly-temperature-${useId().replaceAll(':', '')}`;
  const coordinates: string[] = [];
  let firstY = hourlyChartBottom;
  let lastY = hourlyChartBottom;
  for (let index = 0; index < hours.length; index += 1) {
    const hour = hours[index];
    if (hour === undefined) continue;
    const x = index * hourColumnWidth + hourColumnWidth / 2;
    const y = temperatureChartY(hour.temperatureCelsius, domain);
    if (index === 0) firstY = y;
    lastY = y;
    coordinates.push(`${x.toString()},${y.toFixed(2)}`);
  }
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={dataWidth}
      height={hourlyChartBottom}
      style={{ display: 'block', pointerEvents: 'none' }}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
          {hours.map((hour, index) => (
            <stop
              key={hour.time}
              offset={`${String(hours.length <= 1 ? 0 : (index / (hours.length - 1)) * 100)}%`}
              stopColor={temperatureColor(hour.temperatureCelsius)}
              data-temperature-celsius={hour.temperatureCelsius}
            />
          ))}
        </linearGradient>
      </defs>
      {coordinates.length === 0 ? null : (
        <polygon
          points={`0,${firstY.toFixed(2)} ${coordinates.join(' ')} ${dataWidth.toString()},${lastY.toFixed(2)} ${dataWidth.toString()},${hourlyChartBottom.toString()} 0,${hourlyChartBottom.toString()}`}
          fill={`url(#${gradientId})`}
          fillOpacity={0.42}
          stroke="none"
          data-temperature-polygon
        />
      )}
    </svg>
  );
}

function PrecipitationChart({
  hours,
  maximum,
}: {
  readonly hours: readonly HourlyWeatherForecast[];
  readonly maximum: number;
}): ReactElement {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={dataWidth}
      height={hourlyChartBottom}
      style={{ display: 'block', pointerEvents: 'none' }}
    >
      {hours.map((hour, index) => {
        const barY = precipitationBarY(hour.precipitationMm, maximum);
        const barHeight = hourlyChartBottom - barY;
        const barX =
          index * hourColumnWidth + (hourColumnWidth - precipitationBarWidth) / 2;
        return (
          <g key={hour.time}>
            {barHeight === 0 ? null : (
              <rect
                x={barX}
                y={barY}
                width={precipitationBarWidth}
                height={barHeight}
                rx={2}
                fill={appColors.marker.blue}
                data-precipitation-bar={hour.time}
              />
            )}
            {hour.snowfallCm > 0 ? (
              <AcUnitOutlinedIcon
                aria-hidden
                x={barX - 2}
                y={Math.max(0, barY - 15)}
                width={14}
                height={14}
                htmlColor={appColors.marker.blue}
                data-precipitation-snowflake={hour.time}
              />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
function HourlyGradient({
  hours,
  metric,
  height,
}: {
  readonly hours: readonly HourlyWeatherForecast[];
  readonly metric: HourlyGradientMetric;
  readonly height: number;
}): ReactElement {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- SVG element ID.
  const gradientId = `hourly-${metric}-${useId().replaceAll(':', '')}`;
  const first = hours[0];
  const last = hours[hours.length - 1];
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={dataWidth}
      height={height}
      style={{ display: 'block', pointerEvents: 'none' }}
      data-hourly-gradient={metric}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
          <stop
            offset="0%"
            stopColor={
              first === undefined
                ? appColors.surface.panel
                : hourlyGradientColor(metric, hourlyGradientValue(first, metric))
            }
          />
          {hours.map((hour, index) => {
            const value = hourlyGradientValue(hour, metric);
            return (
              <stop
                key={hour.time}
                offset={`${(((index + 0.5) / hours.length) * 100).toString()}%`}
                stopColor={hourlyGradientColor(metric, value)}
                data-hourly-value={value}
              />
            );
          })}
          <stop
            offset="100%"
            stopColor={
              last === undefined
                ? appColors.surface.panel
                : hourlyGradientColor(metric, hourlyGradientValue(last, metric))
            }
          />
        </linearGradient>
      </defs>
      <rect
        width={dataWidth}
        height={height}
        fill={`url(#${gradientId})`}
        fillOpacity={metric === 'wind' || metric === 'gusts' ? 0.72 : 1}
      />
    </svg>
  );
}

function HourlyRow({
  label,
  hours,
  height,
  chart,
  cellStyle,
  // eslint-disable-next-line lingui/no-unlocalized-strings -- ARIA role token.
  cellRole = 'cell',
  cellLabel,
  renderCell,
}: HourlyRowProps): ReactElement {
  return (
    <Box
      role="row"
      sx={{
        position: 'relative',
        minWidth: tableWidth,
        height,
        display: 'grid',
        gridTemplateColumns: `${labelColumnWidth.toString()}px repeat(${visibleHourCount.toString()}, ${hourColumnWidth.toString()}px)`,
      }}
    >
      <Box
        role="rowheader"
        sx={{
          display: 'flex',
          alignItems: 'center',
          px: 0.75,
          borderRight: 1,
          borderColor: 'divider',
        }}
      >
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontWeight: 700, lineHeight: 1.15 }}
        >
          {label}
        </Typography>
      </Box>
      {chart === undefined ? null : (
        <Box
          role="presentation"
          aria-hidden
          sx={{
            position: 'absolute',
            left: labelColumnWidth,
            top: 0,
            zIndex: 0,
            width: dataWidth,
            height,
            pointerEvents: 'none',
          }}
        >
          {chart}
        </Box>
      )}
      {hours.map((hour, index) => {
        const style = cellStyle?.(hour);
        const startsNewDay = index > 0 && startsLocalDay(hours, index);
        return (
          <Box
            key={hour.time}
            role={cellRole}
            aria-label={cellLabel(hour)}
            sx={{
              zIndex: 1,
              position: 'relative',
              minWidth: 0,
              display: 'grid',
              placeItems: 'center',
              textAlign: 'center',
              fontVariantNumeric: 'tabular-nums',
              borderLeft: startsNewDay ? 1 : 0,
              borderColor: 'divider',
              ...style,
            }}
          >
            {renderCell(hour, index)}
          </Box>
        );
      })}
    </Box>
  );
}
function isResizeObserverConstructor(value: unknown): value is typeof ResizeObserver {
  return typeof value === 'function';
}

export function HourlyForecastTable({
  sidebarCollapsed,
  forecast,
  showHeader = true,
  startTime,
}: {
  readonly forecast: PointWeatherForecast;
  readonly sidebarCollapsed: boolean;
  readonly showHeader?: boolean;
  readonly startTime?: string;
}): ReactElement {
  const { t, i18n } = useLingui();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [canScrollBackward, setCanScrollBackward] = useState(false);
  const [canScrollForward, setCanScrollForward] = useState(false);
  const [canExpand, setCanExpand] = useState(
    () => window.innerWidth >= expandedPanelWidth + floatingViewportMargin * 2,
  );
  const mouseDragRef = useRef<MouseDragState | null>(null);
  const [isMouseDragging, setIsMouseDragging] = useState(false);
  const [expandedLayout, setExpandedLayout] = useState<ExpandedLayout | null>(null);
  // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
  const [expansionPhase, setExpansionPhase] = useState<ExpansionPhase>('compact');
  const isExpanded = expandedLayout !== null;
  const windowStartTime = startTime ?? forecast.current.time;
  const hourlyForecast = forecast.hourly;
  const hours = useMemo(() => {
    const nextHours: HourlyWeatherForecast[] = [];
    for (const hour of hourlyForecast) {
      if (hour.time < windowStartTime) continue;
      nextHours.push(hour);
      if (nextHours.length === visibleHourCount) break;
    }
    return nextHours;
  }, [hourlyForecast, windowStartTime]);
  const temperatureRange = useMemo(() => temperatureDomain(hours), [hours]);
  const precipitationMaximumMm = useMemo(() => precipitationMaximum(hours), [hours]);
  const numberFormatter = useMemo(
    () => new Intl.NumberFormat(i18n.locale),
    [i18n.locale],
  );
  const weekdayFormatter = useMemo(
    () =>
      // eslint-disable-next-line lingui/no-unlocalized-strings -- Intl option tokens.
      new Intl.DateTimeFormat(i18n.locale, { weekday: 'short', timeZone: 'UTC' }),
    [i18n.locale],
  );
  const collapseExpanded = useCallback(() => {
    /* eslint-disable lingui/no-unlocalized-strings -- State tokens. */
    if (expandedLayout === null || expansionPhase === 'closing') return;
    if (expansionPhase === 'opening') {
      setExpandedLayout(null);
      setExpansionPhase('compact');
      return;
    }
    setExpansionPhase('closing');
    /* eslint-enable lingui/no-unlocalized-strings */
  }, [expandedLayout, expansionPhase]);
  // Scroll and resize listeners stay attached across the opening -> open commit. An
  // Effect Event reads that committed phase even before passive effects re-run.
  const collapseFromEnvironment = useEffectEvent(collapseExpanded);

  const updateScrollState = useCallback(() => {
    const region = scrollRef.current;
    if (region === null) return;
    setCanScrollBackward(region.scrollLeft > 0);
    setCanScrollForward(
      region.scrollLeft + region.clientWidth < region.scrollWidth - 1,
    );
  }, []);

  useEffect(() => {
    const region = scrollRef.current;
    if (region === null) return undefined;
    if (isExpanded) region.scrollLeft = 0;
    updateScrollState();
    const ResizeObserverConstructor: unknown = Reflect.get(
      globalThis,
      // eslint-disable-next-line lingui/no-unlocalized-strings -- Global constructor name.
      'ResizeObserver',
    );
    if (!isResizeObserverConstructor(ResizeObserverConstructor)) return undefined;
    const observer = new ResizeObserverConstructor(updateScrollState);
    observer.observe(region);
    return () => {
      observer.disconnect();
    };
  }, [hours, isExpanded, updateScrollState]);
  useEffect(() => {
    if (expansionPhase !== 'opening') return undefined;
    const frame = requestAnimationFrame(() => {
      /* eslint-disable lingui/no-unlocalized-strings -- State tokens. */
      if (sidebarCollapsed) {
        setExpandedLayout(null);
        setExpansionPhase('compact');
        return;
      }
      setExpansionPhase('open');
      /* eslint-enable lingui/no-unlocalized-strings */
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [expansionPhase, sidebarCollapsed]);
  useEffect(() => {
    if (!isExpanded) return undefined;
    // eslint-disable-next-line lingui/no-unlocalized-strings -- DOM selector.
    const scrollRegion = containerRef.current?.closest('[data-weather-scroll-region]');
    if (!(scrollRegion instanceof HTMLElement)) return undefined;
    scrollRegion.addEventListener('scroll', collapseFromEnvironment, { passive: true });
    return () => {
      scrollRegion.removeEventListener('scroll', collapseFromEnvironment);
    };
  }, [isExpanded]);
  useEffect(() => {
    const updateExpansionAvailability = () => {
      const fits = window.innerWidth >= expandedPanelWidth + floatingViewportMargin * 2;
      setCanExpand(fits);
      if (!fits) collapseFromEnvironment();
    };
    window.addEventListener('resize', updateExpansionAvailability);
    return () => {
      window.removeEventListener('resize', updateExpansionAvailability);
    };
  }, []);

  const scroll = (direction: -1 | 1) => {
    scrollRef.current?.scrollBy({ left: direction * 240, behavior: 'smooth' });
  };
  const startMouseDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isExpanded || event.pointerType !== 'mouse' || event.button !== 0) return;
    mouseDragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startScrollLeft: event.currentTarget.scrollLeft,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsMouseDragging(true);
    event.preventDefault();
  };

  const moveMouseDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = mouseDragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    event.currentTarget.scrollLeft =
      drag.startScrollLeft - (event.clientX - drag.startClientX);
    updateScrollState();
    event.preventDefault();
  };

  const finishMouseDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = mouseDragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    mouseDragRef.current = null;
    setIsMouseDragging(false);
    event.preventDefault();
  };
  const toggleExpanded = () => {
    if (!canExpand) return;
    if (expandedLayout !== null) {
      collapseExpanded();
      return;
    }
    const container = containerRef.current;
    if (container === null) return;
    const bounds = container.getBoundingClientRect();
    setExpandedLayout({
      left: Math.max(0, Math.min(bounds.left, window.innerWidth - expandedPanelWidth)),
      top: bounds.top,
      height: bounds.height,
      compactWidth: bounds.width,
    });
    // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
    setExpansionPhase('opening');
  };
  const finishWidthTransition = (event: ReactTransitionEvent<HTMLDivElement>) => {
    if (
      event.propertyName !== 'width' ||
      (expansionPhase !== 'closing' && !sidebarCollapsed)
    ) {
      return;
    }
    setExpandedLayout(null);
    // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
    setExpansionPhase('compact');
  };
  const header = (
    <Stack direction="row" sx={{ alignItems: 'center' }}>
      <Typography component="h2" variant="subtitle2" sx={{ flex: 1 }}>
        <Trans>Next 24 hours</Trans>
      </Typography>
      <IconButton
        size="small"
        aria-label={t`Scroll hourly forecast backward`}
        disabled={isExpanded || !canScrollBackward}
        onClick={() => {
          scroll(-1);
        }}
      >
        <ChevronLeftOutlinedIcon fontSize="small" />
      </IconButton>
      <IconButton
        size="small"
        aria-label={t`Scroll hourly forecast forward`}
        disabled={isExpanded || !canScrollForward}
        onClick={() => {
          scroll(1);
        }}
      >
        <ChevronRightOutlinedIcon fontSize="small" />
      </IconButton>
      {canExpand ? (
        <IconButton
          size="small"
          aria-label={
            isExpanded ? t`Collapse hourly forecast` : t`Expand hourly forecast`
          }
          aria-expanded={isExpanded}
          onClick={toggleExpanded}
        >
          {isExpanded ? (
            <CloseFullscreenOutlinedIcon fontSize="small" />
          ) : (
            <OpenInFullOutlinedIcon fontSize="small" />
          )}
        </IconButton>
      ) : null}
    </Stack>
  );
  const table = (
    <Paper
      ref={scrollRef}
      variant="outlined"
      role="table"
      aria-label={t`Hourly forecast`}
      onScroll={updateScrollState}
      onTransitionEnd={finishWidthTransition}
      sx={{
        position: expandedLayout === null ? 'static' : 'fixed',
        left: expandedLayout?.left,
        top: expandedLayout?.top,
        zIndex: expandedLayout === null ? 'auto' : (theme) => theme.zIndex.modal,
        border: showHeader ? undefined : 0,
        borderRadius: showHeader ? 1.25 : 0,
        boxShadow: expandedLayout === null ? 0 : 8,
        width:
          expandedLayout === null
            ? 'auto'
            : expansionPhase === 'open' && !sidebarCollapsed
              ? expandedPanelWidth
              : expandedLayout.compactWidth,
        transition:
          expandedLayout === null
            ? 'none'
            : (theme) =>
                theme.transitions.create('width', {
                  duration: theme.transitions.duration.short,
                }),
        overflowX: isExpanded ? 'hidden' : 'auto',
        overflowY: 'hidden',
        scrollbarWidth: 'none',
        '&::-webkit-scrollbar': { display: 'none' },
        cursor: isExpanded ? 'default' : isMouseDragging ? 'grabbing' : 'grab',
        userSelect: 'none',
      }}
      onPointerDown={startMouseDrag}
      onPointerMove={moveMouseDrag}
      onPointerUp={finishMouseDrag}
      onPointerCancel={finishMouseDrag}
      onLostPointerCapture={(event) => {
        if (mouseDragRef.current?.pointerId !== event.pointerId) return;
        mouseDragRef.current = null;
        setIsMouseDragging(false);
      }}
    >
      <HourlyRow
        label={t`Time`}
        hours={hours}
        height={32}
        cellRole="columnheader"
        cellLabel={({ time }) => t`${time} local time`}
        renderCell={(hour, index) => {
          const startsDay = startsLocalDay(hours, index);
          return (
            <Typography
              variant="caption"
              sx={{ lineHeight: 1.25, fontWeight: startsDay ? 700 : 400 }}
            >
              {startsDay
                ? localWeekday(hour.time, weekdayFormatter)
                : hour.time.slice(11, 16)}
            </Typography>
          );
        }}
      />
      <HourlyRow
        label={t`Weather`}
        hours={hours}
        height={44}
        cellLabel={({ time, weatherCode }) => {
          const condition = t(describeWmoWeatherCode(weatherCode));
          return t`${time} weather ${condition}`;
        }}
        renderCell={(hour) => (
          <WeatherConditionIcon code={hour.weatherCode} isDay={hour.isDay} size={32} />
        )}
      />
      <HourlyRow
        label={t`Temp (°C)`}
        hours={hours}
        height={56}
        chart={<TemperatureChart hours={hours} domain={temperatureRange} />}
        cellLabel={({ time, temperatureCelsius }) => {
          const temperature = numberFormatter.format(temperatureCelsius);
          return t`${time} temperature ${temperature} degrees Celsius`;
        }}
        renderCell={(hour) => {
          const labelTop = Math.max(
            0,
            temperatureChartY(hour.temperatureCelsius, temperatureRange) - 18,
          );
          return (
            <Typography
              variant="caption"
              sx={{
                position: 'absolute',
                top: labelTop,
                left: '50%',
                transform: 'translateX(-50%)',
                fontWeight: 700,
              }}
            >
              {Math.round(hour.temperatureCelsius).toString()}°
            </Typography>
          );
        }}
      />
      <HourlyRow
        label={t`Precip (mm)`}
        hours={hours}
        height={56}
        chart={<PrecipitationChart hours={hours} maximum={precipitationMaximumMm} />}
        cellLabel={({ time, precipitationMm }) => {
          const precipitation = formatWeatherMillimetresValue(precipitationMm, i18n);
          return t`${time} precipitation ${precipitation} millimetres`;
        }}
        renderCell={(hour) => {
          const barY = precipitationBarY(hour.precipitationMm, precipitationMaximumMm);
          const labelTop = Math.max(0, barY - (hour.snowfallCm > 0 ? 32 : 18));
          return (
            <Typography
              variant="caption"
              sx={{
                position: 'absolute',
                top: labelTop,
                left: '50%',
                transform: 'translateX(-50%)',
              }}
            >
              {formatWeatherMillimetresValue(hour.precipitationMm, i18n)}
            </Typography>
          );
        }}
      />
      <HourlyRow
        label={t`Wind (m/s)`}
        hours={hours}
        height={36}
        chart={<HourlyGradient hours={hours} metric="wind" height={36} />}
        cellLabel={(hour) => {
          const { time } = hour;
          const metresPerSecond = windMetricMetresPerSecond(hour, 'wind');
          const speed = formatWeatherWindMetresPerSecond(metresPerSecond, i18n);
          switch (windSeverity(metresPerSecond)) {
            case 'critical':
              return t`${time} wind ${speed} metres per second, critical`;
            case 'strong':
              return t`${time} wind ${speed} metres per second, strong`;
            case 'neutral':
              return t`${time} wind ${speed} metres per second`;
          }
        }}
        cellStyle={(hour) => windCellStyle(windMetricMetresPerSecond(hour, 'wind'))}
        renderCell={(hour) => (
          <Typography variant="caption">
            {formatWeatherWindMetresPerSecond(
              windMetricMetresPerSecond(hour, 'wind'),
              i18n,
            )}
          </Typography>
        )}
      />
      <HourlyRow
        label={t`Gusts (m/s)`}
        hours={hours}
        height={36}
        chart={<HourlyGradient hours={hours} metric="gusts" height={36} />}
        cellLabel={(hour) => {
          const { time } = hour;
          const metresPerSecond = windMetricMetresPerSecond(hour, 'gusts');
          const speed = formatWeatherWindMetresPerSecond(metresPerSecond, i18n);
          switch (windSeverity(metresPerSecond)) {
            case 'critical':
              return t`${time} gusts ${speed} metres per second, critical`;
            case 'strong':
              return t`${time} gusts ${speed} metres per second, strong`;
            case 'neutral':
              return t`${time} gusts ${speed} metres per second`;
          }
        }}
        cellStyle={(hour) => windCellStyle(windMetricMetresPerSecond(hour, 'gusts'))}
        renderCell={(hour) => (
          <Typography variant="caption">
            {formatWeatherWindMetresPerSecond(
              windMetricMetresPerSecond(hour, 'gusts'),
              i18n,
            )}
          </Typography>
        )}
      />
      <HourlyRow
        label={t`Cloud (%)`}
        hours={hours}
        height={36}
        chart={<HourlyGradient hours={hours} metric="cloud" height={36} />}
        cellLabel={({ time, cloudCoverPercent }) => {
          const cloudCover = numberFormatter.format(Math.round(cloudCoverPercent) + 0);
          return t`${time} cloud cover ${cloudCover} percent`;
        }}
        renderCell={(hour) => (
          <Typography variant="caption">
            {numberFormatter.format(Math.round(hour.cloudCoverPercent) + 0)}
          </Typography>
        )}
      />
      <HourlyRow
        label={t`Visibility (km)`}
        hours={hours}
        height={36}
        chart={<HourlyGradient hours={hours} metric="visibility" height={36} />}
        cellLabel={({ time, visibilityMeters }) => {
          const visibility = formatWeatherVisibilityKilometres(visibilityMeters, i18n);
          return t`${time} visibility ${visibility} kilometres`;
        }}
        renderCell={(hour) => (
          <Typography variant="caption">
            {formatWeatherVisibilityKilometres(hour.visibilityMeters, i18n)}
          </Typography>
        )}
      />
      <HourlyRow
        label={t`Snow depth (cm)`}
        hours={hours}
        height={44}
        cellLabel={({ time, snowDepthCm }) => {
          const snowDepth = formatWeatherSnowDepthCentimetresValue(snowDepthCm, i18n);
          return t`${time} snow depth ${snowDepth} centimetres`;
        }}
        renderCell={(hour) => (
          <Typography variant="caption">
            {formatWeatherSnowDepthCentimetresValue(hour.snowDepthCm, i18n)}
          </Typography>
        )}
      />
    </Paper>
  );

  return (
    <Stack spacing={showHeader ? 1 : 0}>
      {showHeader ? header : null}
      <Box
        ref={containerRef}
        sx={{ height: expandedLayout === null ? 'auto' : expandedLayout.height }}
      >
        {expandedLayout === null ? table : createPortal(table, document.body)}
      </Box>
    </Stack>
  );
}

export interface FloatingHourlyForecastPanelProps {
  readonly anchorElement: HTMLElement;
  readonly forecast: PointWeatherForecast;
  readonly onOpenWeather?: () => void;
  readonly onClose: () => void;
  readonly startTime: string;
  readonly title: string;
  readonly triggerElement: HTMLElement | null;
}

/**
 * Presents any 24-hour window from an existing point forecast without owning the
 * interaction that selected it.
 */
export function FloatingHourlyForecastPanel({
  anchorElement,
  forecast,
  onOpenWeather,
  onClose,
  startTime,
  title,
  triggerElement,
}: FloatingHourlyForecastPanelProps): ReactElement {
  const { t } = useLingui();
  // eslint-disable-next-line lingui/no-unlocalized-strings -- DOM element ID.
  const titleId = `floating-hourly-forecast-${useId().replaceAll(':', '')}`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(() => floatingPanelLayout(anchorElement));
  // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
  const [phase, setPhase] = useState<'opening' | 'open' | 'closing'>('opening');
  const completeClose = useCallback(() => {
    onClose();
    window.requestAnimationFrame(() => {
      triggerElement?.focus();
    });
  }, [onClose, triggerElement]);
  const handleClose = useCallback(() => {
    if (phase === 'closing') return;
    if (phase === 'opening') {
      completeClose();
      return;
    }
    // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
    setPhase('closing');
  }, [completeClose, phase]);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const frame = window.requestAnimationFrame(() => {
      // eslint-disable-next-line lingui/no-unlocalized-strings -- State token.
      setPhase('open');
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    if (phase !== 'closing') return undefined;
    const fallback = window.setTimeout(completeClose, 300);
    return () => {
      window.clearTimeout(fallback);
    };
  }, [completeClose, phase]);

  useEffect(() => {
    const updateLayout = () => {
      setLayout(floatingPanelLayout(anchorElement));
    };
    // eslint-disable-next-line lingui/no-unlocalized-strings -- DOM selector.
    const scrollRegion = anchorElement.closest('[data-weather-scroll-region]');
    window.addEventListener('resize', updateLayout);
    scrollRegion?.addEventListener('scroll', handleClose, { passive: true });
    return () => {
      window.removeEventListener('resize', updateLayout);
      scrollRegion?.removeEventListener('scroll', handleClose);
    };
  }, [anchorElement, handleClose]);

  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target) === true) return;
      handleClose();
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
    };
  }, [handleClose]);

  return createPortal(
    <Paper
      ref={panelRef}
      role="dialog"
      // eslint-disable-next-line lingui/no-unlocalized-strings -- ARIA token.
      aria-modal="false"
      aria-labelledby={titleId}
      elevation={8}
      onTransitionEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.propertyName === 'height' &&
          phase === 'closing'
        ) {
          completeClose();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') handleClose();
      }}
      sx={{
        position: 'fixed',
        zIndex: (theme) => theme.zIndex.modal,
        top: phase === 'open' ? layout.expandedTop : layout.compactTop,
        left: phase === 'open' ? layout.expandedLeft : layout.compactLeft,
        height:
          phase === 'open'
            ? layout.expandedHeight
            : phase === 'closing'
              ? 0
              : layout.compactHeight,
        width:
          phase === 'open'
            ? layout.expandedWidth
            : phase === 'closing'
              ? 0
              : layout.compactWidth,
        maxHeight: layout.expandedHeight,
        display: 'flex',
        flexDirection: 'column',
        transition: (theme) =>
          theme.transitions.create(['left', 'top', 'width', 'height'], {
            duration: theme.transitions.duration.short,
          }),
        overflow: 'hidden',
      }}
    >
      <Stack
        direction="row"
        sx={{
          minHeight: 44,
          alignItems: 'center',
          gap: 1,
          px: 1.5,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Typography id={titleId} component="h2" variant="subtitle2" sx={{ flex: 1 }}>
          {title}
        </Typography>
        {onOpenWeather === undefined ? null : (
          <Button
            size="small"
            endIcon={<OpenInNewOutlinedIcon fontSize="small" />}
            onClick={onOpenWeather}
            sx={{ flexShrink: 0 }}
          >
            <Trans>Open in Weather</Trans>
          </Button>
        )}
        <IconButton
          ref={closeButtonRef}
          size="small"
          aria-label={t`Close hourly forecast`}
          onClick={handleClose}
        >
          <CloseOutlinedIcon fontSize="small" />
        </IconButton>
      </Stack>
      <Box sx={{ minHeight: 0, overflow: 'auto' }}>
        <HourlyForecastTable
          forecast={forecast}
          sidebarCollapsed={false}
          showHeader={false}
          startTime={startTime}
        />
      </Box>
    </Paper>,
    document.body,
  );
}
