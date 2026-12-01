import type { I18n, MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  Alert,
  Button,
  CircularProgress,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { ReactElement } from 'react';
import type { TrackNameLookupFailure } from '@/application/tracks/suggestTrackName';

/** Place-name lookup of an unsaved track: an import preview or a route plan. */
export interface TrackNamingState {
  readonly namingStatus: 'loading' | 'ready' | 'unavailable';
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
 * name by itself: `onApply` receives it only on an explicit click.
 */
export function GeneratedTrackName({
  naming,
  onApply,
  disabled = false,
}: {
  readonly naming: TrackNamingState;
  readonly onApply: (name: string) => void;
  /** Locks Apply while the track is being saved. */
  readonly disabled?: boolean;
}): ReactElement {
  const { i18n, t } = useLingui();
  const { generatedName, lookupFailures } = naming;
  if (naming.namingStatus === 'loading') {
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <CircularProgress aria-label={t`Looking up representative places`} size={18} />
        <Typography variant="body2">
          <Trans>Looking up representative places…</Trans>
        </Typography>
      </Stack>
    );
  }
  if (generatedName === undefined) {
    return lookupFailures === undefined ? (
      <Typography variant="body2" color="text.secondary">
        <Trans>No generated name is available. Saving is unaffected.</Trans>
      </Typography>
    ) : (
      <Alert severity="warning">
        <Trans>No generated name is available. Saving is unaffected.</Trans>{' '}
        {lookupFailureText(i18n, lookupFailures)}
      </Alert>
    );
  }
  return (
    <Stack spacing={2}>
      <Button
        size="small"
        variant="text"
        aria-label={t`Apply place name`}
        disabled={disabled}
        onClick={() => {
          onApply(generatedName);
        }}
        sx={{ alignSelf: 'center' }}
      >
        <Trans>↑ Apply place name ↑</Trans>
      </Button>
      <TextField
        size="small"
        label={t`English place name`}
        value={generatedName}
        slotProps={{ input: { readOnly: true } }}
      />
      {lookupFailures === undefined ? null : (
        <Alert severity="warning">
          <Trans>The name may be incomplete.</Trans>{' '}
          {lookupFailureText(i18n, lookupFailures)}
        </Alert>
      )}
    </Stack>
  );
}
