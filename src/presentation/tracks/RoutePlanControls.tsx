import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import DeleteOutlineOutlinedIcon from '@mui/icons-material/DeleteOutlineOutlined';
import UndoOutlinedIcon from '@mui/icons-material/UndoOutlined';
import UTurnLeftOutlinedIcon from '@mui/icons-material/UTurnLeftOutlined';
import {
  Alert,
  Button,
  IconButton,
  LinearProgress,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import type { ReactElement, ReactNode } from 'react';
import type { TrackElevationPreparationProgress } from '@/application/tracks/prepareImportedTrack';

import {
  GeneratedTrackName,
  type TrackNamingState,
} from '@/presentation/tracks/GeneratedTrackName';
import { ShortcutTooltipTitle } from '@/presentation/KeyboardShortcutKeys';
import {
  canRoundTripTrackPath,
  canSaveTrackPath,
  canUndoTrackPath,
  type PathLegMode,
  type RoutePlanDraft,
  type TrackPathDraft,
  type TrackPathFailure,
} from '@/presentation/tracks/trackPathEditor';
import { formatPercent } from '@/presentation/formatPercent';

interface RoutePlanControlsProps {
  readonly draft: RoutePlanDraft;
  /** Place-name lookup for the current route; null until the plan has one. */
  readonly naming: TrackNamingState | null;
  readonly elevationProgress?: TrackElevationPreparationProgress | null;
  readonly onClear: () => void;
  readonly onNameChange: (name: string) => void;
  /** Appends the route back to the start; see `roundTripTrackPath`. */
  readonly onRoundTrip: () => void;
  readonly onUndo: () => void;
  /** Hiking time preset choice, stored with the route when it is saved. */
  readonly presetControl: ReactNode;
}

/**
 * Undo and the mode of new points for planning while the editor is hidden: under the
 * collapsed desktop navigation and inside the smartphone track disclosure.
 */
export function RoutePlanQuickControls({
  draft,
  fullWidth = false,
  onNextSegmentModeChange,
  onUndo,
}: {
  readonly draft: RoutePlanDraft;
  readonly fullWidth?: boolean;
  readonly onNextSegmentModeChange: (mode: PathLegMode) => void;
  readonly onUndo: () => void;
}): ReactElement {
  const { t } = useLingui();
  return (
    <Stack
      direction="row"
      spacing={1}
      role="toolbar"
      aria-label={t`Route planning`}
      sx={{ width: fullWidth ? '100%' : undefined, alignItems: 'center' }}
    >
      <Tooltip
        describeChild
        title={<ShortcutTooltipTitle label={t`Undo`} shortcut={{ action: 'undo' }} />}
      >
        <span>
          <IconButton
            color="inherit"
            aria-label={t`Undo`}
            disabled={!canUndoTrackPath(draft)}
            onClick={onUndo}
          >
            <UndoOutlinedIcon />
          </IconButton>
        </span>
      </Tooltip>
      <ToggleButtonGroup
        exclusive
        fullWidth={fullWidth}
        size="small"
        aria-label={t`Next segment`}
        value={draft.insertion?.mode ?? null}
        onChange={(_event, value: PathLegMode | null) => {
          if (value !== null) onNextSegmentModeChange(value);
        }}
      >
        <ToggleButton value="routes" disabled={draft.status === 'saving'}>
          <Trans>Routes</Trans>
        </ToggleButton>
        <ToggleButton value="line" disabled={draft.status === 'saving'}>
          <Trans>Line</Trans>
        </ToggleButton>
      </ToggleButtonGroup>
    </Stack>
  );
}

function failureMessage(failure: TrackPathFailure, i18n: I18n): string {
  const { result, pointNumbers } = failure;
  if (result.reason === 'no-nearby-trail') {
    const [onlyPoint] = pointNumbers;
    if (onlyPoint !== undefined && pointNumbers.length === 1) {
      const point = new Intl.NumberFormat(i18n.locale).format(onlyPoint);
      return i18n._(
        msg`No routable trail or road was found within 200 m of point ${point}.`,
      );
    }
    if (pointNumbers.length > 1) {
      const numberFormat = new Intl.NumberFormat(i18n.locale);
      const points = new Intl.ListFormat(i18n.locale).format(
        pointNumbers.map((pointNumber) => numberFormat.format(pointNumber)),
      );
      return i18n._(
        msg`No routable trail or road was found within 200 m of points ${points}.`,
      );
    }
    return i18n._(
      msg`No routable trail or road was found within 200 m of the selected point.`,
    );
  }
  if (result.reason === 'no-route') {
    return i18n._(
      msg`No connected route was found. Add a closer point or use Line for this segment.`,
    );
  }
  if (result.reason === 'area-too-large') {
    return i18n._(
      msg`This segment covers too large an area. Add an intermediate point.`,
    );
  }
  if (result.reason === 'routing-data-unavailable') {
    return i18n._(msg`Routing data is unavailable. Try again when you are online.`);
  }
  if (result.reason === 'routing-timeout') {
    return i18n._(
      msg`Route calculation exceeded one minute. Add a closer point or try again.`,
    );
  }
  return i18n._(msg`Routing data could not be decoded.`);
}

/** Saved-track editing needs no idle hint: the Points list shows move and add hints. */
function instruction(draft: TrackPathDraft, i18n: I18n): string | null {
  if (draft.variant === 'track') return null;
  if (draft.movingAnchorId !== null) {
    return i18n._(msg`Click the map to move the point.`);
  }
  if (draft.status === 'selecting-start') {
    return i18n._(msg`Click the map to choose the route start.`);
  }
  if (draft.status === 'selecting-destination') {
    return i18n._(msg`Click the map to choose the next point.`);
  }
  return i18n._(msg`Route ready. Click the map to add another point.`);
}

/**
 * Routing, elevation, saving, failures, and the next action. Hints and progress keep
 * to one line, so placing points never moves the controls below; only a failure
 * expands it, because its message must stay readable. Empty while a saved track is
 * edited without work in progress.
 */
export function RoutePlanStatus({
  draft,
  elevationProgress,
}: {
  readonly draft: TrackPathDraft;
  readonly elevationProgress: TrackElevationPreparationProgress | null;
}): ReactElement | null {
  const { i18n, t } = useLingui();
  let content: ReactElement;
  if (draft.status === 'calculating') {
    const progress = draft.routeProgress;
    const countFormatter = new Intl.NumberFormat(i18n.locale);
    let label: string;
    if (progress?.phase === 'loading-tiles' && progress.totalTileCount > 0) {
      const loadedTiles = countFormatter.format(progress.loadedTileCount);
      const totalTiles = countFormatter.format(progress.totalTileCount);
      label = t`Loading route tiles… ${loadedTiles}/${totalTiles}`;
    } else if (progress?.phase === 'building-graph') {
      const graphProgress = formatPercent(
        Math.round(progress.graphProgress * 100) / 100,
        i18n.locale,
      );
      label = t`Building route graph… ${graphProgress}`;
    } else if (progress?.phase === 'loading-terrain') {
      label = t`Loading route terrain…`;
    } else if (progress?.phase === 'searching-route') {
      label = t`Searching for a route…`;
    } else {
      label = t`Loading route tiles…`;
    }
    const value =
      progress?.phase === 'loading-tiles' && progress.totalTileCount > 0
        ? (progress.loadedTileCount / progress.totalTileCount) * 100
        : progress?.phase === 'building-graph'
          ? progress.graphProgress * 100
          : undefined;
    content = <StatusProgress label={label} value={value} />;
  } else if (draft.status === 'saving') {
    const label = draft.variant === 'plan' ? t`Saving route…` : t`Saving track…`;
    content = <StatusProgress label={label} value={undefined} />;
  } else if (draft.status === 'elevation-enriching') {
    const completedFraction =
      elevationProgress !== null && elevationProgress.totalSamples > 0
        ? elevationProgress.completedSamples / elevationProgress.totalSamples
        : null;
    let label: string;
    if (completedFraction === null) {
      label = t`Preparing elevation…`;
    } else {
      const percent = formatPercent(
        Math.floor(completedFraction * 100) / 100,
        i18n.locale,
      );
      label = t`Loading elevation: ${percent}`;
    }
    const value = completedFraction === null ? undefined : completedFraction * 100;
    content = <StatusProgress label={label} value={value} />;
  } else if (draft.failure !== null) {
    content = <Alert severity="warning">{failureMessage(draft.failure, i18n)}</Alert>;
  } else if (draft.status === 'elevation-failed') {
    content = (
      <Alert severity="info">
        <Trans>
          Elevation is unavailable. The route geometry is ready and can still be saved.
        </Trans>
      </Alert>
    );
  } else {
    const text = instruction(draft, i18n);
    if (text === null) return null;
    content = (
      <Typography variant="body2" color="text.secondary" noWrap>
        {text}
      </Typography>
    );
  }
  return (
    <Stack aria-live="polite" role="status">
      {content}
    </Stack>
  );
}

/** Label and bar share one line, so progress is as tall as the hints it replaces. */
function StatusProgress({
  label,
  value,
}: {
  readonly label: string;
  /** Percent; undefined shows indeterminate progress. */
  readonly value: number | undefined;
}): ReactElement {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      <Typography variant="body2" noWrap>
        {label}
      </Typography>
      <LinearProgress
        aria-label={label}
        variant={value === undefined ? 'indeterminate' : 'determinate'}
        value={value}
        sx={{ flex: 1, minWidth: '20%' }}
      />
    </Stack>
  );
}

export function RoutePlanControls({
  draft,
  naming,
  elevationProgress = null,
  onClear,
  onNameChange,
  onRoundTrip,
  onUndo,
  presetControl,
}: RoutePlanControlsProps): ReactElement {
  const { t } = useLingui();
  const saving = draft.status === 'saving';
  return (
    <Stack spacing={2}>
      {/* The Apply link belongs to both name fields, so they sit closer together. */}
      <Stack spacing={1}>
        <TextField
          size="small"
          label={t`Track name`}
          value={draft.name}
          disabled={saving}
          onChange={(event) => {
            onNameChange(event.target.value);
          }}
          slotProps={{ htmlInput: { maxLength: 200 } }}
        />
        <GeneratedTrackName naming={naming} onApply={onNameChange} disabled={saving} />
      </Stack>
      {presetControl}
      <RoutePlanStatus draft={draft} elevationProgress={elevationProgress} />
      {/* Undo and Clear start on the fields' left edge and round trip ends on their
          right edge: the outer negative margins cancel the small text buttons' 5 px
          inline padding. Labels never break inside a button; a too-narrow pane moves
          round trip to its own line, still on the right. */}
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        sx={{ flexWrap: 'wrap', whiteSpace: 'nowrap' }}
      >
        <Tooltip
          describeChild
          title={<ShortcutTooltipTitle label={t`Undo`} shortcut={{ action: 'undo' }} />}
        >
          <span>
            <Button
              size="small"
              color="inherit"
              startIcon={<UndoOutlinedIcon />}
              disabled={!canUndoTrackPath(draft)}
              onClick={onUndo}
              sx={{ ml: -0.625 }}
            >
              <Trans>Undo</Trans>
            </Button>
          </span>
        </Tooltip>
        <Button
          size="small"
          color="inherit"
          startIcon={<DeleteOutlineOutlinedIcon />}
          disabled={saving || draft.path.anchors.length === 0}
          onClick={onClear}
        >
          <Trans>Clear</Trans>
        </Button>
        <Button
          size="small"
          color="inherit"
          startIcon={<UTurnLeftOutlinedIcon />}
          disabled={!canRoundTripTrackPath(draft)}
          onClick={onRoundTrip}
          sx={{ ml: 'auto', mr: -0.625 }}
        >
          <Trans>Create round trip</Trans>
        </Button>
      </Stack>
    </Stack>
  );
}

/** Track-level Discard and Save of a route plan, pinned below the scrolling pane. */
export function RoutePlanCommitControls({
  draft,
  onDiscard,
  onSave,
}: {
  readonly draft: RoutePlanDraft;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}): ReactElement {
  const { t } = useLingui();
  return (
    <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
      <Button
        size="small"
        color="inherit"
        disabled={draft.status === 'saving'}
        onClick={onDiscard}
      >
        <Trans>Discard</Trans>
      </Button>
      <Tooltip
        describeChild
        title={<ShortcutTooltipTitle label={t`Save`} shortcut={{ action: 'save' }} />}
      >
        <span>
          <Button
            size="small"
            variant="contained"
            disabled={!canSaveTrackPath(draft)}
            onClick={onSave}
          >
            <Trans>Save</Trans>
          </Button>
        </span>
      </Tooltip>
    </Stack>
  );
}

/** Point editing of a saved track, pinned below the scrolling pane. */
export function TrackEditControls({
  draft,
  onCancel,
  onSave,
  onUndo,
}: {
  readonly draft: TrackPathDraft;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly onUndo: () => void;
}): ReactElement {
  const { t } = useLingui();
  const saving = draft.status === 'saving';
  return (
    <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between' }}>
      <Tooltip
        describeChild
        title={<ShortcutTooltipTitle label={t`Undo`} shortcut={{ action: 'undo' }} />}
      >
        <span>
          <Button
            size="small"
            color="inherit"
            disabled={!canUndoTrackPath(draft)}
            onClick={onUndo}
          >
            <Trans>Undo</Trans>
          </Button>
        </span>
      </Tooltip>
      <Stack direction="row" spacing={1}>
        <Button size="small" color="inherit" disabled={saving} onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Tooltip
          describeChild
          title={<ShortcutTooltipTitle label={t`Save`} shortcut={{ action: 'save' }} />}
        >
          <span>
            <Button
              size="small"
              variant="contained"
              disabled={!canSaveTrackPath(draft)}
              onClick={onSave}
            >
              <Trans>Save</Trans>
            </Button>
          </span>
        </Tooltip>
      </Stack>
    </Stack>
  );
}
