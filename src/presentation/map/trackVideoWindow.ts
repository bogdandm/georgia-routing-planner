import type { MapCamera } from '@/application/ports/MapCameraRepository';
import type { TrackVideoMapContent } from '@/presentation/map/MapLibreLayerController';
import type { TerrainMode } from '@/presentation/map/mapTypes';
import type { TrackVideoRouteData } from '@/presentation/map/trackVideo';

/** `screen` records the main map in place; the others record in a popup of that shape. */
export type TrackVideoAspect = 'screen' | '16:9' | '1:1' | '4:5' | '9:16';
export type TrackVideoFrameAspect = Exclude<TrackVideoAspect, 'screen'>;
export const trackVideoAspects: readonly TrackVideoAspect[] = [
  'screen',
  '16:9',
  '1:1',
  '4:5',
  '9:16',
];

/**
 * Frame `widthUnits:heightUnits`; `unitPixels` device pixels per unit give the video
 * size. `overlayBottomShare` of the frame height stays clear below the stats plate.
 */
export const trackVideoFrames: Readonly<
  Record<
    TrackVideoFrameAspect,
    {
      readonly widthUnits: number;
      readonly heightUnits: number;
      readonly unitPixels: number;
      readonly overlayBottomShare: number;
    }
  >
> = {
  // 1920 × 1080
  '16:9': { widthUnits: 16, heightUnits: 9, unitPixels: 120, overlayBottomShare: 0 },
  // 1080 × 1080
  '1:1': { widthUnits: 1, heightUnits: 1, unitPixels: 1080, overlayBottomShare: 0 },
  // 1080 × 1350
  '4:5': { widthUnits: 4, heightUnits: 5, unitPixels: 270, overlayBottomShare: 0 },
  // 1080 × 1920: Instagram Stories draw their reply bar over the bottom of the frame.
  '9:16': { widthUnits: 9, heightUnits: 16, unitPixels: 120, overlayBottomShare: 0.14 },
};

/**
 * The map box for `aspect` within the available CSS pixels, and the MapLibre pixel ratio
 * that renders it at the exact video size. Browsers clamp windows to the screen, so a
 * 1080 × 1920 frame is drawn in a smaller box at a ratio above 1. Both sides are whole
 * multiples of the unit, so MapLibre's `Math.round(size × pixelRatio)` is exact; the
 * ratio is never below 1.
 */
export function trackVideoWindowLayout(
  aspect: TrackVideoFrameAspect,
  availableWidth: number,
  availableHeight: number,
): { readonly width: number; readonly height: number; readonly pixelRatio: number } {
  const { widthUnits, heightUnits, unitPixels } = trackVideoFrames[aspect];
  const units = Math.max(
    1,
    Math.min(
      unitPixels,
      Math.floor(Math.min(availableWidth / widthUnits, availableHeight / heightUnits)),
    ),
  );
  return {
    width: widthUnits * units,
    height: heightUnits * units,
    pixelRatio: unitPixels / units,
  };
}

/** The job ID of a recorder window's URL; null for the ordinary workspace. */
export function trackVideoRecorderJobId(search: string): string | null {
  const parameters = new URLSearchParams(search);
  if (parameters.get('recorder') !== 'track-video') return null;
  return parameters.get('job');
}

/**
 * Same-origin by definition, independent of `window.opener`, and kept across
 * cross-origin isolation. Every message carries the job ID, so other tabs ignore it.
 */
export const trackVideoChannelName = 'trail-planner-track-video';

/** Everything the recorder window needs to record and download the track video. */
export interface TrackVideoJob {
  readonly aspect: TrackVideoFrameAspect;
  readonly camera: MapCamera;
  readonly terrainMode: TerrainMode;
  readonly sunInstantMs: number;
  /** The route's time zone, for the overlay clock. */
  readonly timeZone: string;
  /** Download name of the finished video. */
  readonly filename: string;
  readonly route: TrackVideoRouteData;
  /** What the main map draws, shown the same way in the recorder window. */
  readonly mapContent: TrackVideoMapContent;
}

/** The recorder window asks for its job with `{ jobId, type: 'ready' }` once it listens. */
function isReadyMessage(data: unknown, jobId: string): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    'jobId' in data &&
    data.jobId === jobId &&
    'type' in data &&
    data.type === 'ready'
  );
}

/**
 * Trusted after the envelope check: the channel is same-origin, and only the window that
 * created this one-time job ID sends a job with it.
 */
function isJobMessage(
  data: unknown,
  jobId: string,
): data is {
  readonly jobId: string;
  readonly type: 'job';
  readonly job: TrackVideoJob;
} {
  return (
    typeof data === 'object' &&
    data !== null &&
    'jobId' in data &&
    data.jobId === jobId &&
    'type' in data &&
    data.type === 'job' &&
    'job' in data &&
    typeof data.job === 'object' &&
    data.job !== null
  );
}

/** The job of a channel message for this recorder window; null for anything else. */
export function readTrackVideoJob(data: unknown, jobId: string): TrackVideoJob | null {
  return isJobMessage(data, jobId) ? data.job : null;
}

/** The browser refused to open the recorder window: its pop-up blocker. */
export class TrackVideoWindowBlockedError extends Error {
  public constructor() {
    super('The track video window was blocked.');
    this.name = 'TrackVideoWindowBlockedError';
  }
}

/** How often the opener checks for a recorder window closed before it asked for its job. */
const closedPollMs = 500;

/**
 * Opens a popup window shaped like `job`'s frame, which records the video, downloads it,
 * and closes on its own. Call it directly from the click: the window opens
 * synchronously, while the click's user activation still lets the browser open a popup.
 * Throws `TrackVideoWindowBlockedError` when the browser refuses the window. This window
 * only hands over the job; after that, the recording no longer depends on it.
 */
export function openTrackVideoWindow(job: TrackVideoJob): void {
  const jobId = crypto.randomUUID();
  // Room for the window frame and title bar, which the features' size excludes.
  const { width, height } = trackVideoWindowLayout(
    job.aspect,
    screen.availWidth - 40,
    screen.availHeight - 120,
  );
  const left = Math.round(window.screenX + (window.outerWidth - width) / 2);
  const top = Math.round(window.screenY + (window.outerHeight - height) / 2);
  const url = new URL(import.meta.env.BASE_URL, window.location.origin);
  url.searchParams.set('recorder', 'track-video');
  url.searchParams.set('job', jobId);
  const popup = window.open(
    url,
    // Its own name per job: reusing one would navigate a window still recording.
    `trail-planner-track-video-${jobId}`,
    `popup,width=${String(width)},height=${String(height)},left=${String(left)},top=${String(top)}`,
  );
  if (popup === null) throw new TrackVideoWindowBlockedError();

  const channel = new BroadcastChannel(trackVideoChannelName);
  const release = () => {
    channel.close();
    window.clearInterval(closedPoll);
  };
  const closedPoll = window.setInterval(() => {
    if (popup.closed) release();
  }, closedPollMs);
  channel.onmessage = (event: MessageEvent) => {
    if (!isReadyMessage(event.data, jobId)) return;
    channel.postMessage({ jobId, type: 'job', job });
    release();
  };
}
