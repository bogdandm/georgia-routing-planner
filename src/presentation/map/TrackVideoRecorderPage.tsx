import { useLingui } from '@lingui/react/macro';
import { Box, Paper, Typography } from '@mui/material';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Map, { AttributionControl, type MapRef } from 'react-map-gl/maplibre';

import type { TrackTimingPoint } from '@/application/weather/TrackWeatherForecast';
import { useRuntimeServices } from '@/bootstrap/RuntimeServicesProvider';
import { synchronizeMapAttributionDisclosure } from '@/presentation/map/mapAttributionControl';
import { downloadFile } from '@/presentation/downloadFile';
import {
  keepPageDrawingInBackground,
  keepScreenOn,
  MapVideoEncoderUnsupportedError,
  videoRemainingMs,
} from '@/presentation/map/mapCapture';
import {
  MapLibreFacade,
  mapProviderOptions,
  terrainRetryDelaysMs,
} from '@/presentation/map/MapLibreFacade';
import { createHikingMapStyle } from '@/presentation/map/mapStyleFactory';
import { trackVideoLabels } from '@/presentation/map/trackVideo';
import {
  readTrackVideoJob,
  trackVideoChannelName,
  trackVideoFrames,
  trackVideoWindowLayout,
  type TrackVideoJob,
} from '@/presentation/map/trackVideoWindow';
import { VideoRecordingProgress } from '@/presentation/map/VideoRecordingProgress';

/** The route's own segments as map lines; a segment of one point draws nothing. */
function trackLines(
  points: readonly TrackTimingPoint[],
): (readonly [number, number])[][] {
  const lines: (readonly [number, number])[][] = [];
  let segmentIndex: number | null = null;
  for (const point of points) {
    if (point.sourceSegmentIndex !== segmentIndex) {
      segmentIndex = point.sourceSegmentIndex;
      lines.push([]);
    }
    lines.at(-1)?.push(point.coordinate);
  }
  return lines.filter((line) => line.length >= 2);
}

/** Resolves once the map has started, or rejects when it cannot start or `signal` stops. */
function mapStarted(facade: MapLibreFacade, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    const settle = () => {
      const { lifecycle } = facade.getDiagnosticsSnapshot();
      if (lifecycle === 'loading' && !signal.aborted) return;
      unsubscribe();
      signal.removeEventListener('abort', settle);
      if (signal.aborted) {
        // eslint-disable-next-line lingui/no-unlocalized-strings -- Internal abort reason.
        reject(new DOMException('The track video was canceled.', 'AbortError'));
      } else if (lifecycle === 'fatal') reject(new Error('The map could not start.'));
      else resolve();
    };
    unsubscribe = facade.subscribe(settle);
    signal.addEventListener('abort', settle);
    settle();
  });
}

type RecorderStatus =
  | {
      readonly kind: 'recording';
      readonly progress: number;
      readonly remainingMs: number | null;
    }
  | { readonly kind: 'saved' }
  | { readonly kind: 'failed'; readonly reason: string };

/** How long the downloaded state shows before the window closes itself. */
const closeDelayMs = 1_500;
/** How long the window waits for its job before it says the job never came. */
const jobWaitMs = 10_000;

/**
 * The popup window that records a track video at a fixed frame shape. The opener sends
 * the job over the track video channel and is done; this page shows only the map, sized
 * to the frame, with the stored layer choices, the job's camera, 3D mode, sun minute,
 * and track, records it, downloads the MP4, and closes. A failure stays on screen.
 */
export function TrackVideoRecorderPage({ jobId }: { readonly jobId: string }) {
  const { i18n, t } = useLingui();
  const {
    elevationProvider,
    logger,
    mapDiagnostics,
    mapLayers,
    mapProviderConfiguration,
    terrainSampler,
  } = useRuntimeServices();
  const [job, setJob] = useState<TrackVideoJob | null>(null);
  const [jobMissing, setJobMissing] = useState(false);
  const [layersRestored, setLayersRestored] = useState(false);
  const [attachedMap, setAttachedMap] = useState<MapLibreMap | null>(null);
  const [recording, setRecording] = useState<RecorderStatus>({
    kind: 'recording',
    progress: 0,
    remainingMs: null,
  });

  // Without `onViewSettled`, this window never persists its camera.
  const facade = useMemo(
    () =>
      new MapLibreFacade(
        logger,
        undefined,
        mapProviderConfiguration.status === 'valid'
          ? mapProviderOptions(mapProviderConfiguration.value)
          : undefined,
        mapDiagnostics,
        mapLayers ?? undefined,
        elevationProvider ?? undefined,
      ),
    [elevationProvider, logger, mapDiagnostics, mapLayers, mapProviderConfiguration],
  );
  const mapStyle = useMemo(
    () =>
      mapProviderConfiguration.status === 'valid'
        ? createHikingMapStyle(mapProviderConfiguration.value)
        : null,
    [mapProviderConfiguration],
  );
  // The popup's own size, which the browser may have clamped to the screen.
  const layout = useMemo(
    () =>
      job === null
        ? null
        : trackVideoWindowLayout(job.aspect, window.innerWidth, window.innerHeight),
    [job],
  );

  useEffect(() => {
    const channel = new BroadcastChannel(trackVideoChannelName);
    // The opener answers at once; without it, as after its tab closed or this window
    // reloaded, nothing would ever start.
    const missing = window.setTimeout(() => {
      setJobMissing(true);
    }, jobWaitMs);
    channel.onmessage = (event: MessageEvent) => {
      const received = readTrackVideoJob(event.data, jobId);
      if (received === null) return;
      window.clearTimeout(missing);
      setJob((current) => current ?? received);
    };
    channel.postMessage({ jobId, type: 'ready' });
    return () => {
      window.clearTimeout(missing);
      channel.close();
    };
  }, [jobId]);

  // The map mounts only after the stored layer choices load: restoring them re-arms the
  // session start of the sun minute, which the map's first draw must consume before the
  // job's minute is set, or it would replace the first frame's minute.
  useEffect(() => {
    // Without layers the recording reports its failure as soon as the job arrives.
    if (mapLayers === null) return;
    let active = true;
    void mapLayers.restorePersistedState().finally(() => {
      if (active) setLayersRestored(true);
    });
    return () => {
      active = false;
    };
  }, [mapLayers]);

  const handleMapRef = useCallback(
    (mapRef: MapRef | null) => {
      const map = mapRef?.getMap() ?? null;
      if (map === null) facade.detachMap();
      else facade.attach(map);
      setAttachedMap(map);
    },
    [facade],
  );
  // MapLibre collapses its compact credits only after a drag, which never comes here.
  useEffect(() => {
    if (attachedMap === null) return;
    return synchronizeMapAttributionDisclosure(attachedMap);
  }, [attachedMap]);
  // A minimized recorder window must still load its style, 3D terrain, and tiles; MapLibre
  // asks for frames as soon as it creates the map, so the whole page gets them.
  useEffect(() => keepPageDrawingInBackground(window), []);

  useEffect(() => {
    if (job === null || mapLayers === null || attachedMap === null) return;
    const controller = new AbortController();
    const record = async (): Promise<Uint8Array> => {
      await mapStarted(facade, controller.signal);
      if (job.terrainMode === 'terrain') {
        // Retried like the workspace's 3D switch, which this view copies.
        let result = await facade.setTerrainMode('terrain');
        for (const delayMs of terrainRetryDelaysMs) {
          if (result.status === 'success') break;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          controller.signal.throwIfAborted();
          result = await facade.setTerrainMode('terrain');
        }
        if (result.status === 'failed') throw new Error(result.reason);
        controller.signal.throwIfAborted();
      }
      mapLayers.setSunShadow({ enabled: true, instantMs: job.sunInstantMs });
      const drawn = mapLayers.setImportedTrackGeometry([trackLines(job.route.points)]);
      if (drawn.status === 'failed') throw new Error('The track could not be drawn.');
      const startedAtMs = performance.now();
      return facade.recordTrackVideo(
        {
          ...job.route,
          terrain: terrainSampler,
          labels: trackVideoLabels(i18n, job.timeZone),
          overlayBottomShare: trackVideoFrames[job.aspect].overlayBottomShare,
        },
        controller.signal,
        (progress) => {
          setRecording({
            kind: 'recording',
            progress,
            remainingMs: videoRemainingMs(progress, performance.now() - startedAtMs),
          });
        },
      );
    };
    const releaseScreen = keepScreenOn();
    record()
      .then(
        (video) => {
          // eslint-disable-next-line lingui/no-unlocalized-strings -- MIME type.
          downloadFile(job.filename, 'video/mp4', video);
          setRecording({ kind: 'saved' });
          // A moment for the browser to take over the download before the page goes.
          window.setTimeout(() => {
            window.close();
          }, closeDelayMs);
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          let reason: string;
          if (error instanceof MapVideoEncoderUnsupportedError) {
            const { width, height } = error;
            reason = t`This browser cannot encode H.264 video at ${width} × ${height} pixels.`;
          } else {
            // Browser and encoder errors are English technical text, shown as they are.
            reason =
              error instanceof Error
                ? `${error.name}: ${error.message}`
                : String(error);
          }
          setRecording({ kind: 'failed', reason });
        },
      )
      .finally(releaseScreen);
    return () => {
      controller.abort();
    };
  }, [attachedMap, facade, i18n, job, mapLayers, t, terrainSampler]);
  // Without a valid map configuration nothing can be drawn; the same build's main window
  // does not offer the recording then, so this only guards a broken deployment.
  const status: RecorderStatus =
    mapLayers === null || mapStyle === null
      ? { kind: 'failed', reason: t`The map is not available.` }
      : job === null && jobMissing
        ? {
            kind: 'failed',
            reason: t`The recording details did not arrive. Start the recording again from the map.`,
          }
        : recording;

  return (
    <Box
      sx={{
        position: 'fixed',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        bgcolor: 'common.black',
      }}
    >
      {job !== null && layout !== null && layersRestored && mapStyle !== null ? (
        <Box sx={{ width: layout.width, height: layout.height }}>
          <Map
            ref={handleMapRef}
            initialViewState={job.camera}
            mapStyle={mapStyle}
            maxPitch={75}
            // Fixed at construction: resizing or changing the ratio later moves the
            // camera, which stops the recording as a user's move would.
            pixelRatio={layout.pixelRatio}
            interactive={false}
            trackResize={false}
            reuseMaps={false}
            // Top right: the status bar covers the bottom of the map.
            attributionControl={false}
            style={{ width: '100%', height: '100%' }}
          >
            <AttributionControl compact position="top-right" />
          </Map>
        </Box>
      ) : null}
      <Paper
        square
        sx={{ position: 'fixed', left: 0, right: 0, bottom: 0, px: 2, py: 1.5 }}
      >
        {status.kind === 'recording' ? (
          <VideoRecordingProgress
            label={t`Recording the track video. Do not close this window until it finishes.`}
            progress={status.progress}
            remainingMs={status.remainingMs}
          />
        ) : null}
        {status.kind === 'saved' ? (
          <Typography component="p" role="status" variant="body2">
            {t`The video was downloaded.`}
          </Typography>
        ) : null}
        {status.kind === 'failed' ? (
          <Box role="alert">
            <Typography color="error" component="p" variant="body2">
              {t`The video could not be recorded.`}
            </Typography>
            <Typography
              color="text.secondary"
              component="p"
              sx={{ overflowWrap: 'anywhere' }}
              variant="caption"
            >
              {status.reason}
            </Typography>
          </Box>
        ) : null}
      </Paper>
    </Box>
  );
}
