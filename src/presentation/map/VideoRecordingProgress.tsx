import { useLingui } from '@lingui/react/macro';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import { LinearProgress, Stack, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import type { ReactNode } from 'react';

import { formatPercent } from '@/presentation/formatPercent';

/** The camcorder recording light: on for half a second, off for half a second. */
const recordingBlink = keyframes`
  0% { opacity: 1; }
  50% { opacity: 0; }
`;

interface VideoRecordingProgressProps {
  /** Recorded share of the video, 0–1. */
  readonly progress: number;
  /** Time left at the pace so far (`videoRemainingMs`); null shows only the share. */
  readonly remainingMs: number | null;
  /**
   * Shown beside the recording light, such as a cancel button; the estimate then moves
   * to its own line below. Without one, the estimate shares the light's row.
   */
  readonly action?: ReactNode;
  /** Beside the recording light; "Recording…" by default. */
  readonly label?: string;
}

/** A video recording under way: its bar, the blinking light, and the time left. */
export function VideoRecordingProgress({
  progress,
  remainingMs,
  action,
  label,
}: VideoRecordingProgressProps) {
  const { i18n, t } = useLingui();
  const percent = formatPercent(Math.floor(progress * 100) / 100, i18n.locale, {
    maximumFractionDigits: 0,
  });
  /* eslint-disable lingui/no-unlocalized-strings -- Intl option tokens. */
  const remaining =
    remainingMs === null
      ? null
      : remainingMs < 60_000
        ? new Intl.NumberFormat(i18n.locale, {
            style: 'unit',
            unit: 'second',
            unitDisplay: 'short',
          }).format(Math.max(5, Math.ceil(remainingMs / 5_000) * 5))
        : new Intl.NumberFormat(i18n.locale, {
            style: 'unit',
            unit: 'minute',
            unitDisplay: 'short',
          }).format(Math.round(remainingMs / 60_000));
  /* eslint-enable lingui/no-unlocalized-strings */
  // The share recorded shows from the start; the time left joins it once judged.
  const estimate = (
    <Typography color="text.secondary" sx={{ flexShrink: 0 }} variant="caption">
      {remaining === null ? percent : t`${percent} · ${remaining} left`}
    </Typography>
  );
  return (
    <Stack spacing={0.5}>
      <LinearProgress
        aria-label={t`Recording progress`}
        value={progress * 100}
        variant="determinate"
      />
      <Stack
        direction="row"
        sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 2 }}
      >
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
          <FiberManualRecordIcon
            aria-hidden
            sx={{
              color: 'error.main',
              fontSize: 14,
              animation: `${recordingBlink} 1s step-end infinite`,
              '@media (prefers-reduced-motion: reduce)': {
                animation: 'none',
              },
            }}
          />
          <Typography role="status" sx={{ fontWeight: 600 }} variant="caption">
            {label ?? t`Recording…`}
          </Typography>
        </Stack>
        {action ?? estimate}
      </Stack>
      {action === undefined ? null : estimate}
    </Stack>
  );
}
