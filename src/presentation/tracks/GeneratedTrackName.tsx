import type { I18n, MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  Alert,
  Button,
  CircularProgress,
  InputAdornment,
  Stack,
  TextField,
} from '@mui/material';
import type { ReactElement } from 'react';
import type { TrackNameLookupFailure } from '@/application/tracks/suggestTrackName';

/** Place-name lookup of an unsaved track: an import preview or a route plan. */
export interface TrackNamingState {
  /** `preparing`: an import waits for its elevation before places are looked up. */
  readonly namingStatus: 'preparing' | 'loading' | 'ready' | 'unavailable';
  readonly generatedName?: string;
  readonly lookupFailures?: readonly TrackNameLookupFailure[];
}

const lookupFailureMessages: Readonly<
  Record<
    TrackNameLookupFailure['lookup'],
    Readonly<Record<TrackNameLookupFailure['reason'], MessageDescriptor>>
  >
> = {
  landmark: {
    'rate-limited': msg`Nearby landmark lookup was rate-limited by the provider (HTTP 429); wait a minute and try again.`,
    timeout: msg`Nearby landmark lookup timed out.`,
    provider: msg`Nearby landmark lookup failed because the provider is overloaded.`,
    network: msg`Nearby landmark lookup could not reach the provider.`,
    'invalid-response': msg`Nearby landmark lookup received an unsupported provider response.`,
    unknown: msg`Nearby landmark lookup failed.`,
  },
  settlement: {
    'rate-limited': msg`Settlement lookup was rate-limited by the provider (HTTP 429); wait a minute and try again.`,
    timeout: msg`Settlement lookup timed out.`,
    provider: msg`Settlement lookup failed because the provider is overloaded.`,
    network: msg`Settlement lookup could not reach the provider.`,
    'invalid-response': msg`Settlement lookup received an unsupported provider response.`,
    unknown: msg`Settlement lookup failed.`,
  },
};

/** Explains why a generated name is missing or may be incomplete. */
function lookupFailureText(
  i18n: I18n,
  failures: readonly TrackNameLookupFailure[],
): string {
  return failures
    .map(({ lookup, reason }) => i18n._(lookupFailureMessages[lookup][reason]))
    .join(' ');
}

/**
 * The optional English place name below the Track name field. It never replaces the
 * name by itself: `onApply` receives it only on an explicit click. The Apply button and
 * the field always keep their place, and every pending or empty state is shown inside
 * the field, so a finished lookup never shifts the pane; only a lookup failure adds a
 * warning below. `null` means there is nothing to name yet.
 */
export function GeneratedTrackName({
  naming,
  onApply,
  disabled = false,
}: {
  readonly naming: TrackNamingState | null;
  readonly onApply: (name: string) => void;
  /** Locks Apply while the track is being saved. */
  readonly disabled?: boolean;
}): ReactElement {
  const { i18n, t } = useLingui();
  const status = naming?.namingStatus ?? null;
  const generatedName = status === 'ready' ? naming?.generatedName : undefined;
  const lookupFailures = status === 'ready' ? naming?.lookupFailures : undefined;
  const pending = status === 'preparing' || status === 'loading';
  let placeholder = '';
  if (status === 'preparing') {
    placeholder = t`Preparing elevation…`;
  } else if (status === 'loading') {
    placeholder = t`Looking up representative places…`;
  } else if (status !== null && generatedName === undefined) {
    placeholder = t`No place name found`;
  }
  return (
    <Stack spacing={1}>
      <Button
        size="small"
        variant="text"
        aria-label={t`Apply generated name`}
        disabled={disabled || generatedName === undefined}
        onClick={() => {
          if (generatedName !== undefined) onApply(generatedName);
        }}
        sx={{ alignSelf: 'center' }}
      >
        <Trans>↑ Apply generated name ↑</Trans>
      </Button>
      <TextField
        size="small"
        label={t`English place name`}
        value={generatedName ?? ''}
        placeholder={placeholder}
        slotProps={{
          // Shown in every state, so the placeholder is visible and nothing moves.
          inputLabel: { shrink: true },
          input: {
            readOnly: true,
            startAdornment: pending ? (
              <InputAdornment position="start">
                <CircularProgress
                  aria-label={
                    status === 'preparing'
                      ? t`Preparing elevation`
                      : t`Looking up representative places`
                  }
                  size={18}
                />
              </InputAdornment>
            ) : undefined,
          },
          htmlInput: { style: { textOverflow: 'ellipsis' } },
        }}
      />
      {lookupFailures === undefined ? null : (
        <Alert severity="warning">
          {generatedName === undefined ? (
            <Trans>No generated name is available. Saving is unaffected.</Trans>
          ) : (
            <Trans>The name may be incomplete.</Trans>
          )}{' '}
          {lookupFailureText(i18n, lookupFailures)}
        </Alert>
      )}
    </Stack>
  );
}
