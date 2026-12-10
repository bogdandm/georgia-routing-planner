import { useLingui } from '@lingui/react/macro';
import ContentCopyRoundedIcon from '@mui/icons-material/ContentCopyRounded';
import CropLandscapeOutlinedIcon from '@mui/icons-material/CropLandscapeOutlined';
import CropPortraitOutlinedIcon from '@mui/icons-material/CropPortraitOutlined';
import CropSquareOutlinedIcon from '@mui/icons-material/CropSquareOutlined';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import FitScreenOutlinedIcon from '@mui/icons-material/FitScreenOutlined';
import InstagramIcon from '@mui/icons-material/Instagram';
import PhotoCameraOutlinedIcon from '@mui/icons-material/PhotoCameraOutlined';
import RouteOutlinedIcon from '@mui/icons-material/RouteOutlined';
import VideocamOutlinedIcon from '@mui/icons-material/VideocamOutlined';
import WbTwilightIcon from '@mui/icons-material/WbTwilight';
import {
  Box,
  Button,
  ClickAwayListener,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  Popper,
  Stack,
  ToggleButton,
  Tooltip,
  Typography,
} from '@mui/material';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';

import {
  keepScreenOn,
  MapVideoEncoderUnsupportedError,
  videoRemainingMs,
} from '@/presentation/map/mapCapture';
import {
  trackVideoAspects,
  TrackVideoWindowBlockedError,
  type TrackVideoAspect,
  type TrackVideoFrameAspect,
} from '@/presentation/map/trackVideoWindow';
import { VideoRecordingProgress } from '@/presentation/map/VideoRecordingProgress';

/** Each frame shape's icon: Stories marked as Instagram's. */
const aspectIcons: Readonly<Record<TrackVideoAspect, ReactElement>> = {
  screen: <FitScreenOutlinedIcon fontSize="small" />,
  '16:9': <CropLandscapeOutlinedIcon fontSize="small" />,
  '1:1': <CropSquareOutlinedIcon fontSize="small" />,
  '4:5': <CropPortraitOutlinedIcon fontSize="small" />,
  '9:16': <InstagramIcon fontSize="small" />,
};

export interface MapCaptureControlProps {
  /** Copies a PNG of the map, without controls, to the clipboard. */
  readonly onCopyScreenshot: () => Promise<void>;
  /** Downloads a PNG of the map, without controls, as a file. */
  readonly onDownloadScreenshot: () => Promise<void>;
  /**
   * Records the day cycle of sun shadows as an MP4 video and downloads it; null while
   * shadows are off. Rejects with an `AbortError` when `signal` or a map change stops it.
   */
  readonly onRecordDayVideo: RecordVideo | null;
  /**
   * Records a time-lapse of the open track's hike with its sun shadows and downloads it;
   * null while shadows are off or no single timed track is open. With
   * `lightingChanges` off, the shadows stay at the shown minute throughout, which
   * records much faster.
   */
  readonly onRecordTrackVideo:
    | ((
        signal: AbortSignal,
        onProgress: (fraction: number) => void,
        lightingChanges: boolean,
      ) => Promise<void>)
    | null;
  /**
   * Opens a popup window of the `aspect` frame that records the same video, downloads
   * it, and closes on its own; this window is not involved after that. Throws
   * `TrackVideoWindowBlockedError` when the browser blocks the popup. Null exactly when
   * `onRecordTrackVideo` is.
   */
  readonly onOpenTrackVideoWindow:
    ((aspect: TrackVideoFrameAspect, lightingChanges: boolean) => void) | null;
}

type RecordVideo = (
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
) => Promise<void>;

interface MapCaptureButtonProps {
  readonly open: boolean;
  readonly panelId: string;
  readonly onToggle: (button: HTMLElement) => void;
}

export function MapCaptureButton({ open, panelId, onToggle }: MapCaptureButtonProps) {
  const { t } = useLingui();
  return (
    <Tooltip
      describeChild
      disableInteractive
      placement="left"
      title={t`Capture the map`}
    >
      <Box component="span" sx={{ display: 'block' }}>
        <ToggleButton
          aria-controls={open ? panelId : undefined}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={t`Capture the map`}
          onClick={(event) => {
            onToggle(event.currentTarget);
          }}
          selected={false}
          sx={{ borderRadius: 0, mt: '-1px', width: 40, height: 36, p: 0 }}
          value="map-capture"
        >
          <PhotoCameraOutlinedIcon fontSize="small" />
        </ToggleButton>
      </Box>
    </Tooltip>
  );
}

interface MapCapturePopoverProps extends MapCaptureControlProps {
  /** The rail button while the panel is open, otherwise null. */
  readonly anchorEl: HTMLElement | null;
  readonly panelId: string;
  readonly onClose: () => void;
}

type ScreenshotStatus =
  | 'idle'
  | 'copying'
  | 'copied'
  | 'copy-failed'
  | 'downloading'
  | 'downloaded'
  | 'download-failed';
type VideoStatus =
  | { readonly kind: 'idle' | 'saved' | 'stopped' }
  /** `reason` is shown under the failure: a localized cause or the error's own text. */
  | { readonly kind: 'failed'; readonly reason: string }
  | {
      readonly kind: 'recording';
      readonly progress: number;
      /** Time left at the pace so far; null until there is enough to judge it. */
      readonly remainingMs: number | null;
    };

/** Non-modal like the sun panel: map gestures keep working while it is open. */
export function MapCapturePopover({
  anchorEl,
  panelId,
  onClose,
  onCopyScreenshot,
  onDownloadScreenshot,
  onRecordDayVideo,
  onRecordTrackVideo,
  onOpenTrackVideoWindow,
}: MapCapturePopoverProps) {
  const { t } = useLingui();
  const videoAbort = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      videoAbort.current?.abort();
    },
    [],
  );
  /* eslint-disable lingui/no-unlocalized-strings -- State tokens. */
  const [screenshot, setScreenshot] = useState<ScreenshotStatus>('idle');
  const [video, setVideo] = useState<VideoStatus>({ kind: 'idle' });
  const [lightingChanges, setLightingChanges] = useState(true);
  /** The track video button while its aspect ratio menu is open. */
  const [aspectMenuAnchor, setAspectMenuAnchor] = useState<HTMLElement | null>(null);
  const aspectMenuId = `track-video-aspect-${useId().replaceAll(':', '')}`;
  const screenshotBusy = screenshot === 'copying' || screenshot === 'downloading';
  const copyScreenshot = () => {
    setScreenshot('copying');
    onCopyScreenshot().then(
      () => {
        setScreenshot('copied');
      },
      () => {
        setScreenshot('copy-failed');
      },
    );
  };
  const downloadScreenshot = () => {
    setScreenshot('downloading');
    onDownloadScreenshot().then(
      () => {
        setScreenshot('downloaded');
      },
      () => {
        setScreenshot('download-failed');
      },
    );
  };
  const videoFailureReason = (error: unknown): string => {
    if (error instanceof MapVideoEncoderUnsupportedError) {
      const { width, height } = error;
      return t`This browser cannot encode H.264 video at ${width} × ${height} pixels.`;
    }
    if (error instanceof TrackVideoWindowBlockedError) {
      return t`The browser blocked the recording window. Allow pop-ups for this site and try again.`;
    }
    // Browser and encoder errors are English technical text, shown as they are so the
    // cause can be reported; the name tells encoder failures apart (`EncodingError`).
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  };
  const recordVideo = (record: RecordVideo) => {
    const controller = new AbortController();
    videoAbort.current = controller;
    const startedAtMs = performance.now();
    setVideo({ kind: 'recording', progress: 0, remainingMs: null });
    const releaseScreen = keepScreenOn();
    record(controller.signal, (progress) => {
      setVideo({
        kind: 'recording',
        progress,
        remainingMs: videoRemainingMs(progress, performance.now() - startedAtMs),
      });
    })
      .finally(releaseScreen)
      .then(
        () => {
          setVideo({ kind: 'saved' });
        },
        (error: unknown) => {
          // Cancel is the user's own choice; any other stop is reported.
          if (controller.signal.aborted) setVideo({ kind: 'idle' });
          else if (error instanceof DOMException && error.name === 'AbortError') {
            setVideo({ kind: 'stopped' });
          } else setVideo({ kind: 'failed', reason: videoFailureReason(error) });
        },
      );
  };
  const recording = video.kind === 'recording';
  /* eslint-enable lingui/no-unlocalized-strings */
  return (
    <Popper
      anchorEl={anchorEl}
      disablePortal
      modifiers={[
        { name: 'offset', options: { offset: [0, 8] } },
        { name: 'preventOverflow', options: { padding: 8 } },
      ]}
      open={anchorEl !== null}
      placement="left-start"
      // Closing the panel keeps a recording and its result.
      keepMounted
    >
      <ClickAwayListener
        // eslint-disable-next-line lingui/no-unlocalized-strings -- React event prop name.
        mouseEvent="onPointerDown"
        touchEvent={false}
        onClickAway={(event) => {
          // The rail button toggles the panel itself.
          if (event.target instanceof Node && anchorEl?.contains(event.target)) return;
          onClose();
        }}
      >
        <Paper
          aria-label={t`Capture the map`}
          elevation={8}
          id={panelId}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
            anchorEl?.focus();
          }}
          role="dialog"
          // Button labels stay on one line and set the width; notes and errors wrap
          // within it.
          sx={{
            px: 2,
            py: 1.5,
            width: 'min-content',
            minWidth: 240,
            '& .MuiButton-root': { whiteSpace: 'nowrap' },
          }}
        >
          <Stack spacing={1}>
            <Stack direction="row" spacing={1}>
              <Button
                disabled={screenshotBusy}
                onClick={copyScreenshot}
                size="small"
                startIcon={<ContentCopyRoundedIcon fontSize="small" />}
                sx={{ flexGrow: 1 }}
                variant="outlined"
              >
                {t`Take a screenshot`}
              </Button>
              <Tooltip
                describeChild
                disableInteractive
                title={t`Download the screenshot`}
              >
                {/* A disabled button fires no events, so the tooltip needs a wrapper. */}
                <Box component="span" sx={{ display: 'flex' }}>
                  <Button
                    aria-label={t`Download the screenshot`}
                    disabled={screenshotBusy}
                    onClick={downloadScreenshot}
                    size="small"
                    sx={{ minWidth: 0, px: 0.75 }}
                    variant="outlined"
                  >
                    <DownloadOutlinedIcon fontSize="small" />
                  </Button>
                </Box>
              </Tooltip>
            </Stack>
            {screenshot === 'copied' ? (
              <Typography color="text.secondary" role="status" variant="caption">
                {t`Map image copied to the clipboard`}
              </Typography>
            ) : null}
            {screenshot === 'downloaded' ? (
              <Typography color="text.secondary" role="status" variant="caption">
                {t`The map image was downloaded.`}
              </Typography>
            ) : null}
            {screenshot === 'copy-failed' ? (
              <Typography color="error" role="alert" variant="caption">
                {t`The map image could not be copied.`}
              </Typography>
            ) : null}
            {screenshot === 'download-failed' ? (
              <Typography color="error" role="alert" variant="caption">
                {t`The map image could not be downloaded.`}
              </Typography>
            ) : null}
            <Button
              disabled={onRecordDayVideo === null || recording}
              onClick={() => {
                if (onRecordDayVideo !== null) recordVideo(onRecordDayVideo);
              }}
              size="small"
              startIcon={<VideocamOutlinedIcon fontSize="small" />}
              variant="outlined"
            >
              {t`Record a video of the day`}
            </Button>
            <Stack direction="row" spacing={1}>
              <Button
                aria-controls={aspectMenuAnchor === null ? undefined : aspectMenuId}
                aria-expanded={aspectMenuAnchor !== null}
                aria-haspopup="menu"
                disabled={onRecordTrackVideo === null || recording}
                onClick={(event) => {
                  setAspectMenuAnchor(event.currentTarget);
                }}
                size="small"
                startIcon={<RouteOutlinedIcon fontSize="small" />}
                sx={{ flexGrow: 1 }}
                variant="outlined"
              >
                {t`Record a track video`}
              </Button>
              <Tooltip describeChild disableInteractive title={t`Change the lighting`}>
                {/* A disabled button fires no events, so the tooltip needs a wrapper. */}
                <Box component="span" sx={{ display: 'flex' }}>
                  <ToggleButton
                    aria-label={t`Change the lighting`}
                    disabled={onRecordTrackVideo === null || recording}
                    onChange={() => {
                      setLightingChanges((changes) => !changes);
                    }}
                    selected={lightingChanges}
                    size="small"
                    sx={{ px: 0.75, py: 0 }}
                    value="track-video-lighting"
                  >
                    <WbTwilightIcon fontSize="small" />
                  </ToggleButton>
                </Box>
              </Tooltip>
            </Stack>
            <Menu
              anchorEl={aspectMenuAnchor}
              id={aspectMenuId}
              onClose={() => {
                setAspectMenuAnchor(null);
              }}
              open={aspectMenuAnchor !== null}
              slotProps={{ list: { 'aria-label': t`Aspect ratio` } }}
            >
              {trackVideoAspects.map((aspect) => (
                <MenuItem
                  key={aspect}
                  onClick={() => {
                    setAspectMenuAnchor(null);
                    if (aspect === 'screen') {
                      if (onRecordTrackVideo === null) return;
                      recordVideo((signal, onProgress) =>
                        onRecordTrackVideo(signal, onProgress, lightingChanges),
                      );
                      return;
                    }
                    if (onOpenTrackVideoWindow === null) return;
                    // Within the click, so the browser lets the popup open.
                    try {
                      onOpenTrackVideoWindow(aspect, lightingChanges);
                      setVideo({ kind: 'idle' });
                    } catch (error) {
                      setVideo({ kind: 'failed', reason: videoFailureReason(error) });
                    }
                  }}
                >
                  <ListItemIcon>{aspectIcons[aspect]}</ListItemIcon>
                  <ListItemText
                    primary={aspect === 'screen' ? t`As on screen` : aspect}
                    secondary={aspect === '9:16' ? t`Instagram Stories` : undefined}
                  />
                </MenuItem>
              ))}
            </Menu>
            {onRecordDayVideo === null && !recording ? (
              <Typography color="text.secondary" variant="caption">
                {t`Turn on sun shadows to record a video.`}
              </Typography>
            ) : null}
            {onRecordDayVideo !== null && onRecordTrackVideo === null && !recording ? (
              <Typography color="text.secondary" variant="caption">
                {t`Open a track to record its video.`}
              </Typography>
            ) : null}
            {video.kind === 'recording' ? (
              <VideoRecordingProgress
                action={
                  <Button
                    onClick={() => {
                      videoAbort.current?.abort();
                    }}
                    size="small"
                  >
                    {t`Cancel`}
                  </Button>
                }
                progress={video.progress}
                remainingMs={video.remainingMs}
              />
            ) : null}
            {video.kind === 'saved' ? (
              <Typography color="text.secondary" role="status" variant="caption">
                {t`The video was downloaded.`}
              </Typography>
            ) : null}
            {video.kind === 'stopped' ? (
              <Typography color="text.secondary" role="status" variant="caption">
                {t`The recording stopped because the map or the time changed.`}
              </Typography>
            ) : null}
            {video.kind === 'failed' ? (
              <Box role="alert">
                <Typography color="error" component="p" variant="caption">
                  {t`The video could not be recorded.`}
                </Typography>
                <Typography
                  color="text.secondary"
                  component="p"
                  sx={{ overflowWrap: 'anywhere' }}
                  variant="caption"
                >
                  {video.reason}
                </Typography>
              </Box>
            ) : null}
          </Stack>
        </Paper>
      </ClickAwayListener>
    </Popper>
  );
}
