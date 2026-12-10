import { afterEach, describe, expect, it, vi } from 'vitest';

import { mapLayerStore } from '@/presentation/map/mapLayerStore';
import {
  openTrackVideoWindow,
  readTrackVideoJob,
  trackVideoChannelName,
  trackVideoFrames,
  trackVideoWindowLayout,
  TrackVideoWindowBlockedError,
  type TrackVideoFrameAspect,
  type TrackVideoJob,
} from '@/presentation/map/trackVideoWindow';

const job: TrackVideoJob = {
  aspect: '9:16',
  camera: { longitude: 43.1, latitude: 42.7, zoom: 13, bearing: 0, pitch: 0 },
  terrainMode: 'flat',
  sunInstantMs: Date.parse('2026-07-01T08:00:00Z'),
  timeZone: 'Asia/Tbilisi',
  filename: 'track-2026-07-01.mp4',
  route: {
    points: [
      { coordinate: [43.1, 42.7], distanceMeters: 0, sourceSegmentIndex: 0 },
      { coordinate: [43.2, 42.7], distanceMeters: 8_180, sourceSegmentIndex: 0 },
    ],
    elapsedSeconds: [0, 7_200],
    recordedTime: false,
    startMs: Date.parse('2026-07-01T05:00:00Z'),
    ascentMeters: undefined,
    segments: [],
    fixedSunInstantMs: null,
  },
  mapContent: {
    visibility: mapLayerStore.getState().visibility,
    openStreetMapOpacity: 1,
    importedTrackOpacity: 0.8,
    importedTrackGeometry: {
      type: 'MultiLineString',
      coordinates: [
        [
          [43.1, 42.7],
          [43.2, 42.7],
        ],
      ],
    },
    importedTrackEndpoints: [
      { kind: 'finish', coordinate: [43.2, 42.7] },
      { kind: 'start', coordinate: [43.1, 42.7] },
    ],
    importedTrackTimeLabels: [],
    importedTrackHighlightSegments: [],
    savedMarkers: [],
    trackMarkers: [],
    borderZones: { track: null, viewport: null },
    sentinel: null,
  },
};

const channels: BroadcastChannel[] = [];

afterEach(() => {
  for (const channel of channels.splice(0)) channel.close();
  vi.restoreAllMocks();
});

describe('trackVideoWindowLayout', () => {
  it('shrinks a frame taller than the screen and makes up the size in pixel ratio', () => {
    const layout = trackVideoWindowLayout('9:16', 600, 1000);

    expect(layout).toMatchObject({ width: 558, height: 992 });
    expect(Math.round(layout.width * layout.pixelRatio)).toBe(1080);
    expect(Math.round(layout.height * layout.pixelRatio)).toBe(1920);
  });

  it('draws every frame at its video size, never above, when it fits', () => {
    const expected: Record<TrackVideoFrameAspect, readonly [number, number]> = {
      '16:9': [1920, 1080],
      '1:1': [1080, 1080],
      '4:5': [1080, 1350],
      '9:16': [1080, 1920],
    };
    for (const aspect of Object.keys(trackVideoFrames) as TrackVideoFrameAspect[]) {
      const { width, height, pixelRatio } = trackVideoWindowLayout(aspect, 4000, 4000);
      expect([width, height, pixelRatio]).toEqual([...expected[aspect], 1]);
    }
  });
});

describe('openTrackVideoWindow', () => {
  it('tells a blocked window apart', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);

    expect(() => {
      openTrackVideoWindow(job);
    }).toThrow(TrackVideoWindowBlockedError);
  });

  it('hands the job to its own window once, when that window asks', async () => {
    const open = vi
      .spyOn(window, 'open')
      .mockReturnValue({ closed: false } as unknown as Window);
    openTrackVideoWindow(job);
    const jobId =
      new URL(String(open.mock.calls[0]?.[0])).searchParams.get('job') ?? '';
    const recorder = new BroadcastChannel(trackVideoChannelName);
    channels.push(recorder);
    const received: unknown[] = [];
    recorder.onmessage = (event: MessageEvent) => {
      received.push(event.data);
    };

    // Another tab's recorder shares the channel name, not the job ID.
    recorder.postMessage({ jobId: 'other', type: 'ready' });
    recorder.postMessage({ jobId, type: 'ready' });
    // A development double mount asks twice.
    recorder.postMessage({ jobId, type: 'ready' });
    await vi.waitFor(() => {
      expect(received).toHaveLength(1);
    });

    expect(readTrackVideoJob(received[0], jobId)).toEqual(job);
    expect(readTrackVideoJob(received[0], 'other')).toBeNull();
  });
});
