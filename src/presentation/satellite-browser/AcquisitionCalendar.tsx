import { useLingui } from '@lingui/react/macro';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardDoubleArrowLeftIcon from '@mui/icons-material/KeyboardDoubleArrowLeft';
import KeyboardDoubleArrowRightIcon from '@mui/icons-material/KeyboardDoubleArrowRight';
import LastPageIcon from '@mui/icons-material/LastPage';
import {
  Box,
  ButtonBase,
  CircularProgress,
  ClickAwayListener,
  IconButton,
  MenuItem,
  Paper,
  Popper,
  Select,
  Stack,
  Tooltip,
  Typography,
  alpha,
} from '@mui/material';
import { useMemo, useState } from 'react';

import type { SatelliteSearchResult } from '@/domain/satellite/SatelliteSearchResult';
import { calculateWeightedCloudCover } from '@/domain/satellite/calculateWeightedCloudCover';
import { predictSentinelAcquisitionDates } from '@/domain/satellite/predictSentinelAcquisitionDates';
import { formatPercent } from '@/presentation/formatPercent';
import { appColors } from '@/presentation/theme/appColors';

const sentinelArchiveFirstMonth = '2015-06';

/* eslint-disable lingui/no-unlocalized-strings -- CSS tokens. */
/**
 * Today's number gets its own translucent circle, so it stays distinct inside the
 * orange, neutral, and dashed day frames while keeping their text color.
 */
const todayNumberSx = {
  width: 22,
  height: 22,
  lineHeight: '22px',
  borderRadius: '50%',
  textAlign: 'center',
  bgcolor: alpha(appColors.brand.deepSpace, 0.14),
} as const;
/* eslint-enable lingui/no-unlocalized-strings */

/* eslint-disable lingui/no-unlocalized-strings -- Intl option tokens. */
/** Display-only calendar labels in `locale`; calendar dates are formatted in UTC. */
function createCalendarLabels(locale: string) {
  const weekdayFormatter = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    timeZone: 'UTC',
  });
  const monthNameFormatter = new Intl.DateTimeFormat(locale, {
    month: 'short',
    timeZone: 'UTC',
  });
  return {
    // The grid starts on Monday in every locale; 1 January 2024 was a Monday.
    weekDays: Array.from({ length: 7 }, (_value, weekday) =>
      weekdayFormatter.format(Date.UTC(2024, 0, 1 + weekday)),
    ),
    monthNames: Array.from({ length: 12 }, (_value, month) =>
      monthNameFormatter.format(Date.UTC(2020, month, 1)),
    ),
    month: new Intl.DateTimeFormat(locale, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }),
    day: new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }),
    percent: (fraction: number) =>
      formatPercent(fraction, locale, { maximumFractionDigits: 0 }),
  };
}
/* eslint-enable lingui/no-unlocalized-strings */

export type AcquisitionCalendarMode =
  | {
      readonly kind: 'scene';
      readonly loadingMonth: string | null;
      readonly maxCloudCoverPercent: number;
      readonly result: SatelliteSearchResult | null;
      readonly onSelectDate: (date: string) => void;
    }
  | {
      readonly kind: 'mosaic';
      readonly selectedDate: string | null;
      readonly archiveStartDate: string;
      readonly onSelectDate: (date: string) => void;
    };

interface AcquisitionCalendarProps {
  readonly displayMonth: string;
  readonly maximumMonth: string;
  readonly navigationDisabled: boolean;
  readonly onMonthChange: (month: string) => void;
  readonly today: Date;
  readonly mode: AcquisitionCalendarMode;
}

function toDateInputValue(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function AcquisitionCalendar({
  displayMonth,
  maximumMonth,
  navigationDisabled,
  onMonthChange,
  today,
  mode,
}: AcquisitionCalendarProps) {
  const { i18n, t } = useLingui();
  const labels = useMemo(() => createCalendarLabels(i18n.locale), [i18n.locale]);
  const [monthPickerAnchor, setMonthPickerAnchor] = useState<HTMLElement | null>(null);
  const monthPickerOpen = monthPickerAnchor !== null;
  const todayDate = toDateInputValue(today);
  const minimumMonth =
    mode.kind === 'mosaic'
      ? mode.archiveStartDate.slice(0, 7)
      : sentinelArchiveFirstMonth;
  const latestDate =
    mode.kind === 'scene' ? (mode.result?.groups[0]?.date ?? todayDate) : todayDate;
  /* eslint-disable lingui/no-unlocalized-strings -- ISO date tokens. */
  const displayMonthDate = new Date(`${displayMonth}-01T00:00:00.000Z`);
  const minimumMonthDate = new Date(`${minimumMonth}-01T00:00:00.000Z`);
  const maximumMonthDate = new Date(`${maximumMonth}-01T00:00:00.000Z`);
  /* eslint-enable lingui/no-unlocalized-strings */
  const loadingMonth = mode.kind === 'scene' ? mode.loadingMonth : null;

  const availability = useMemo(() => {
    const byDate = new Map<string, number>();
    if (mode.kind !== 'scene') return byDate;
    for (const group of mode.result?.groups ?? []) {
      const cloudCover = calculateWeightedCloudCover(group.scenes);
      if (cloudCover !== null) byDate.set(group.date, cloudCover);
    }
    return byDate;
  }, [mode]);
  const predictedDates = useMemo(
    () =>
      mode.kind === 'scene'
        ? predictSentinelAcquisitionDates(
            (mode.result?.groups ?? []).flatMap((group) =>
              group.scenes.map((match) => ({
                date: group.date,
                platform: match.scene.platform,
              })),
            ),
            todayDate,
          )
        : new Set<string>(),
    [mode, todayDate],
  );
  const year = displayMonthDate.getUTCFullYear();
  const month = displayMonthDate.getUTCMonth();
  const minimumYear = minimumMonthDate.getUTCFullYear();
  const maximumYear = maximumMonthDate.getUTCFullYear();
  const availableYears = Array.from(
    { length: maximumYear - minimumYear + 1 },
    (_value, index) => maximumYear - index,
  );
  // Monday-first column of the 1st: `getUTCDay()` counts from Sunday (0).
  const firstWeekday = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const calendarCellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: calendarCellCount }, (_value, index) => {
    const day = index - firstWeekday + 1;
    return day >= 1 && day <= daysInMonth ? day : null;
  });
  const calendarRows = Array.from(
    { length: calendarCellCount / 7 },
    (_value, rowIndex) => cells.slice(rowIndex * 7, rowIndex * 7 + 7),
  );

  const changeMonth = (offset: number) => {
    const nextMonth = new Date(Date.UTC(year, month + offset, 1));
    onMonthChange(toDateInputValue(nextMonth).slice(0, 7));
  };

  const selectYear = (nextYear: number) => {
    const earliestMonth = nextYear === minimumYear ? minimumMonthDate.getUTCMonth() : 0;
    const latestMonth = nextYear === maximumYear ? maximumMonthDate.getUTCMonth() : 11;
    const nextMonth = Math.min(Math.max(month, earliestMonth), latestMonth);
    onMonthChange(
      toDateInputValue(new Date(Date.UTC(nextYear, nextMonth, 1))).slice(0, 7),
    );
  };

  const selectMonth = (nextMonth: number) => {
    onMonthChange(toDateInputValue(new Date(Date.UTC(year, nextMonth, 1))).slice(0, 7));
    setMonthPickerAnchor(null);
  };

  const displayMonthLabel = labels.month.format(displayMonthDate);
  const yearLabel = String(year);

  return (
    <Box aria-label={t`Sentinel acquisition calendar`} data-tour="satellite-calendar">
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: '90px minmax(0, 1fr) 90px',
          alignItems: 'center',
          mb: 0.5,
        }}
      >
        <Stack direction="row">
          <Tooltip title={t`Previous year`}>
            <span style={{ display: 'flex' }}>
              <IconButton
                size="small"
                aria-label={t`Previous acquisition year`}
                disabled={navigationDisabled || year <= minimumYear}
                onClick={() => {
                  selectYear(year - 1);
                }}
              >
                <KeyboardDoubleArrowLeftIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={t`Previous month`}>
            <span style={{ display: 'flex' }}>
              <IconButton
                size="small"
                aria-label={t`Previous acquisition month`}
                disabled={navigationDisabled || displayMonth <= minimumMonth}
                onClick={() => {
                  changeMonth(-1);
                }}
              >
                <ChevronLeftIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
        <Stack
          direction="row"
          spacing={1}
          sx={{ minWidth: 0, alignItems: 'center', justifyContent: 'center' }}
        >
          <Box sx={{ display: 'flex', width: 14, height: 14 }}>
            <CircularProgress
              size={14}
              aria-label={
                loadingMonth === displayMonth
                  ? t`Loading ${displayMonthLabel} imagery`
                  : undefined
              }
              aria-hidden={loadingMonth === displayMonth ? undefined : true}
              sx={{ visibility: loadingMonth === displayMonth ? 'visible' : 'hidden' }}
            />
          </Box>
          <Tooltip title={t`Choose month and year`}>
            <ButtonBase
              aria-label={t`Choose acquisition month and year, ${displayMonthLabel}`}
              aria-expanded={monthPickerOpen}
              onClick={(event) => {
                setMonthPickerAnchor((anchor) =>
                  anchor === null ? event.currentTarget : null,
                );
              }}
              sx={{ gap: 0.25, borderRadius: 1, pl: 0.5, pr: 0.25 }}
            >
              <Typography variant="subtitle2">{displayMonthLabel}</Typography>
              <KeyboardArrowDownIcon fontSize="small" />
            </ButtonBase>
          </Tooltip>
        </Stack>
        <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
          <Tooltip title={t`Next month`}>
            <span style={{ display: 'flex' }}>
              <IconButton
                size="small"
                aria-label={t`Next acquisition month`}
                disabled={navigationDisabled || displayMonth >= maximumMonth}
                onClick={() => {
                  changeMonth(1);
                }}
              >
                <ChevronRightIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={t`Next year`}>
            <span style={{ display: 'flex' }}>
              <IconButton
                size="small"
                aria-label={t`Next acquisition year`}
                disabled={navigationDisabled || year >= maximumYear}
                onClick={() => {
                  selectYear(year + 1);
                }}
              >
                <KeyboardDoubleArrowRightIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={t`Return to current month`}>
            <span style={{ display: 'flex' }}>
              <IconButton
                size="small"
                aria-label={t`Return to current acquisition month`}
                disabled={navigationDisabled || displayMonth >= maximumMonth}
                onClick={() => {
                  onMonthChange(maximumMonth);
                }}
              >
                <LastPageIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
      </Box>
      <Popper
        open={monthPickerOpen}
        anchorEl={monthPickerAnchor}
        placement="bottom"
        modifiers={[{ name: 'offset', options: { offset: [0, 4] } }]}
        sx={{ zIndex: 'modal' }}
      >
        {/* The year menu opens on mousedown, so the browser dispatches the following
            click on body; listen to mousedown instead. The trigger toggles itself. */}
        <ClickAwayListener
          // eslint-disable-next-line lingui/no-unlocalized-strings -- MUI event token.
          mouseEvent="onMouseDown"
          onClickAway={(event) => {
            if (
              event.target instanceof Node &&
              monthPickerAnchor?.contains(event.target)
            ) {
              return;
            }
            setMonthPickerAnchor(null);
          }}
        >
          <Paper
            elevation={8}
            role="group"
            aria-label={t`Choose acquisition month and year`}
            sx={{ width: 280, maxWidth: 'calc(100vw - 32px)', p: 1 }}
          >
            <Select
              fullWidth
              size="small"
              value={year}
              inputProps={{ 'aria-label': t`Acquisition year` }}
              onChange={(event) => {
                selectYear(event.target.value);
              }}
              sx={{ mb: 1 }}
            >
              {availableYears.map((availableYear) => (
                <MenuItem key={availableYear} value={availableYear}>
                  {availableYear}
                </MenuItem>
              ))}
            </Select>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 0.5,
              }}
            >
              {labels.monthNames.map((monthName, monthIndex) => {
                const candidate = `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}`;
                const unavailable =
                  candidate < minimumMonth || candidate > maximumMonth;
                return (
                  <ButtonBase
                    key={monthName}
                    aria-label={t`Choose ${monthName} ${yearLabel}`}
                    aria-pressed={monthIndex === month}
                    disabled={unavailable}
                    onClick={() => {
                      selectMonth(monthIndex);
                    }}
                    sx={{
                      minHeight: 32,
                      borderRadius: 1,
                      bgcolor: monthIndex === month ? 'action.selected' : 'transparent',
                      color: unavailable ? 'text.disabled' : 'text.primary',
                      fontSize: '0.75rem',
                      '&:hover': { bgcolor: 'action.hover' },
                    }}
                  >
                    {monthName}
                  </ButtonBase>
                );
              })}
            </Box>
          </Paper>
        </ClickAwayListener>
      </Popper>
      <Box
        role="grid"
        aria-label={displayMonthLabel}
        sx={{ display: 'grid', rowGap: 0.5 }}
      >
        <Box role="row" sx={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)' }}>
          {labels.weekDays.map((day) => (
            <Typography
              key={day}
              role="columnheader"
              variant="caption"
              color="text.secondary"
              sx={{ textAlign: 'center' }}
            >
              {day}
            </Typography>
          ))}
        </Box>
        {calendarRows.map((calendarRow, rowIndex) => (
          <Box
            key={`week-${String(rowIndex)}`}
            role="row"
            sx={{
              display: 'grid',
              gridTemplateColumns: 'repeat(7, 1fr)',
              columnGap: mode.kind === 'mosaic' ? 0 : 0.25,
            }}
          >
            {calendarRow.map((day, columnIndex) => {
              if (day === null) {
                return (
                  <Box
                    key={`empty-${String(rowIndex * 7 + columnIndex)}`}
                    role="gridcell"
                    aria-hidden="true"
                  />
                );
              }
              const date = `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              const formattedDate = labels.day.format(
                // eslint-disable-next-line lingui/no-unlocalized-strings -- ISO date token.
                new Date(`${date}T00:00:00.000Z`),
              );
              const isToday = date === todayDate;
              const dayNumberSx = isToday ? todayNumberSx : { lineHeight: 1.1 };
              // eslint-disable-next-line lingui/no-unlocalized-strings -- ARIA token.
              const todayToken = isToday ? 'date' : undefined;
              if (mode.kind === 'mosaic') {
                const disabled = date < mode.archiveStartDate || date > todayDate;
                const selected = date === mode.selectedDate;
                const inRange =
                  mode.selectedDate !== null &&
                  date >= mode.archiveStartDate &&
                  date <= mode.selectedDate;
                return (
                  <ButtonBase
                    key={date}
                    role="gridcell"
                    disabled={disabled}
                    aria-selected={selected}
                    aria-current={todayToken}
                    aria-label={
                      selected
                        ? t`${formattedDate}, included in Mosaic range, selected upper bound`
                        : inRange
                          ? t`${formattedDate}, included in Mosaic range`
                          : formattedDate
                    }
                    onClick={() => {
                      mode.onSelectDate(date);
                    }}
                    sx={{
                      height: 40,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      borderRadius:
                        date === mode.archiveStartDate
                          ? '999px 0 0 999px'
                          : selected
                            ? '0 999px 999px 0'
                            : 0,
                      bgcolor: inRange
                        ? appColors.tag.orange.background
                        : 'transparent',
                      color: inRange ? appColors.tag.orange.foreground : 'text.primary',
                      outline: selected
                        ? `2px solid ${appColors.brand.tigerOrange}`
                        : 'none',
                      outlineOffset: selected ? -2 : 0,
                      fontWeight: selected ? 700 : 400,
                      '&.Mui-disabled': { color: 'text.disabled' },
                    }}
                  >
                    <Typography variant="caption" sx={dayNumberSx}>
                      {day}
                    </Typography>
                  </ButtonBase>
                );
              }

              const cloud = availability.get(date);
              const predicted = cloud === undefined && predictedDates.has(date);
              const isLatest = date === latestDate && cloud !== undefined;
              const matchesCloudFilter =
                cloud !== undefined && cloud <= mode.maxCloudCoverPercent;
              const cloudLabel =
                cloud === undefined ? '' : labels.percent(Math.round(cloud) / 100);
              return (
                <ButtonBase
                  key={date}
                  role="gridcell"
                  disabled={cloud === undefined}
                  aria-current={todayToken}
                  onClick={() => {
                    mode.onSelectDate(date);
                  }}
                  aria-label={
                    cloud === undefined
                      ? predicted
                        ? t`${formattedDate}, expected Sentinel-2 pass`
                        : t`${formattedDate}, no loaded imagery`
                      : matchesCloudFilter
                        ? t`${formattedDate}, imagery available, ${cloudLabel} weighted cloud, matches the current cloud limit`
                        : t`${formattedDate}, imagery available, ${cloudLabel} weighted cloud, exceeds the current cloud limit`
                  }
                  sx={{
                    height: 40,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 1.25,
                    border: 1,
                    borderStyle: predicted ? 'dashed' : 'solid',
                    borderColor: predicted
                      ? appColors.border.strong
                      : cloud === undefined
                        ? 'transparent'
                        : matchesCloudFilter
                          ? appColors.brand.tigerOrange
                          : appColors.border.default,
                    bgcolor:
                      cloud === undefined
                        ? 'transparent'
                        : matchesCloudFilter
                          ? appColors.tag.orange.background
                          : appColors.surface.subtle,
                    color: matchesCloudFilter
                      ? appColors.tag.orange.foreground
                      : 'text.primary',
                    fontWeight: isLatest ? 700 : 400,
                    '&.Mui-disabled': { color: 'text.primary' },
                  }}
                >
                  <Typography variant="caption" sx={dayNumberSx}>
                    {day}
                  </Typography>
                  {cloud === undefined ? null : (
                    <Typography
                      variant="caption"
                      sx={{ color: 'inherit', lineHeight: 1 }}
                    >
                      {cloudLabel}
                    </Typography>
                  )}
                </ButtonBase>
              );
            })}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
