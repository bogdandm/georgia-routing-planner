import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RuntimeServicesProvider } from '@/bootstrap/RuntimeServicesProvider';
import { activateAppLocale } from '@/presentation/localization/appI18n';
import { TrackVideoRecorderPage } from '@/presentation/map/TrackVideoRecorderPage';
import {
  trackVideoChannelName,
  type TrackVideoJob,
} from '@/presentation/map/trackVideoWindow';
import { createTestServices } from '@test/helpers/createTestServices';
import { renderWithI18n } from '@test/helpers/renderWithI18n';

// Content calls made by each map render; JSDOM cannot create a real map.
const mapRenders = vi.hoisted(() => ({
  contentCalls: [] as number[],
  countContentCalls: (): number => 0,
}));

vi.mock('react-map-gl/maplibre', () => ({
  default: () => {
    mapRenders.contentCalls.push(mapRenders.countContentCalls());
    return <div data-testid="recorder-map" />;
  },
  AttributionControl: () => null,
}));

describe('TrackVideoRecorderPage', () => {
  beforeEach(() => {
    activateAppLocale('en');
    // The page's background frame timer; JSDOM has no workers.
    vi.stubGlobal(
      'Worker',
      class {
        public onmessage: (() => void) | null = null;
        public terminate(): void {
          this.onmessage = null;
        }
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says the recording cannot start when its job never arrives', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Like a reloaded recorder window: its opener answered the job once, long ago.
    renderWithI18n(
      <RuntimeServicesProvider services={createTestServices()}>
        <TrackVideoRecorderPage jobId="answered-before-reload" />
      </RuntimeServicesProvider>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The recording details did not arrive. Start the recording again from the map.',
    );
  });

  it('shows the main map content once the stored layers load and before the map mounts', async () => {
    const services = createTestServices();
    const mapLayers = services.mapLayers;
    if (mapLayers === null) return;
    const restore = vi.spyOn(mapLayers, 'restorePersistedState');
    const showContent = vi.spyOn(mapLayers, 'showTrackVideoMapContent');
    mapRenders.countContentCalls = () => showContent.mock.calls.length;
    mapRenders.contentCalls.splice(0);
    const mapContent = mapLayers.createTrackVideoMapContent();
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
      mapContent,
    };
    // Answers the page's ready message as the opener does.
    const opener = new BroadcastChannel(trackVideoChannelName);
    opener.onmessage = () => {
      opener.postMessage({ jobId: 'with-content', type: 'job', job });
    };
    try {
      renderWithI18n(
        <RuntimeServicesProvider services={services}>
          <TrackVideoRecorderPage jobId="with-content" />
        </RuntimeServicesProvider>,
      );

      expect(await screen.findByTestId('recorder-map')).toBeInTheDocument();
      expect(showContent).toHaveBeenCalledTimes(1);
      expect(showContent).toHaveBeenCalledWith(mapContent);
      expect(restore.mock.invocationCallOrder[0]).toBeLessThan(
        showContent.mock.invocationCallOrder[0] ?? 0,
      );
      expect(mapRenders.contentCalls[0]).toBe(1);
    } finally {
      opener.close();
    }
  });
});
