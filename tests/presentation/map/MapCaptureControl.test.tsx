import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { activateAppLocale } from '@/presentation/localization/appI18n';
import {
  MapCapturePopover,
  type MapCaptureControlProps,
} from '@/presentation/map/MapCaptureControl';
import { MapVideoEncoderUnsupportedError } from '@/presentation/map/mapCapture';
import { TrackVideoWindowBlockedError } from '@/presentation/map/trackVideoWindow';
import { renderWithI18n } from '@test/helpers/renderWithI18n';

function renderPopover(
  props: Omit<
    MapCaptureControlProps,
    'onOpenTrackVideoWindow' | 'onDownloadScreenshot'
  > &
    Partial<
      Pick<MapCaptureControlProps, 'onOpenTrackVideoWindow' | 'onDownloadScreenshot'>
    >,
) {
  const {
    onOpenTrackVideoWindow = props.onRecordTrackVideo === null ? null : vi.fn(),
    onDownloadScreenshot = vi.fn(),
  } = props;
  const anchor = document.body.appendChild(document.createElement('button'));
  return renderWithI18n(
    <MapCapturePopover
      {...props}
      onOpenTrackVideoWindow={onOpenTrackVideoWindow}
      onDownloadScreenshot={onDownloadScreenshot}
      anchorEl={anchor}
      onClose={vi.fn()}
      panelId="capture"
    />,
  );
}

describe('MapCapturePopover', () => {
  beforeEach(() => {
    activateAppLocale('en');
  });

  it('reports whether the screenshot reached the clipboard', async () => {
    const user = userEvent.setup();
    const onCopyScreenshot = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('denied'));
    renderPopover({
      onCopyScreenshot,
      onRecordDayVideo: null,
      onRecordTrackVideo: null,
    });

    const take = screen.getByRole('button', { name: 'Take a screenshot' });
    await user.click(take);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Map image copied to the clipboard',
    );

    await user.click(take);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The map image could not be copied.',
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(onCopyScreenshot).toHaveBeenCalledTimes(2);
  });

  it('downloads the screenshot and blocks a second capture until it ends', async () => {
    const user = userEvent.setup();
    // The project's ES library predates `Promise.withResolvers`.
    let finishDownload: () => void = () => undefined;
    const onDownloadScreenshot = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishDownload = resolve;
        }),
      )
      .mockRejectedValueOnce(new Error('not ready'));
    const onCopyScreenshot = vi.fn<() => Promise<void>>();
    renderPopover({
      onCopyScreenshot,
      onDownloadScreenshot,
      onRecordDayVideo: null,
      onRecordTrackVideo: null,
    });

    const download = screen.getByRole('button', { name: 'Download the screenshot' });
    const take = screen.getByRole('button', { name: 'Take a screenshot' });
    await user.click(download);
    expect(download).toBeDisabled();
    expect(take).toBeDisabled();
    act(() => {
      finishDownload();
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The map image was downloaded.',
    );
    expect(take).toBeEnabled();

    await user.click(download);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The map image could not be downloaded.',
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(onDownloadScreenshot).toHaveBeenCalledTimes(2);
    expect(onCopyScreenshot).not.toHaveBeenCalled();
  });

  it('asks for sun shadows, then for an open track, before recording', () => {
    const { unmount } = renderPopover({
      onCopyScreenshot: vi.fn(),
      onRecordDayVideo: null,
      onRecordTrackVideo: null,
    });

    expect(
      screen.getByRole('button', { name: 'Record a video of the day' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Record a track video' })).toBeDisabled();
    expect(screen.getByText('Turn on sun shadows to record a video.')).toBeVisible();
    expect(
      screen.queryByText('Open a track to record its video.'),
    ).not.toBeInTheDocument();
    unmount();

    renderPopover({
      onCopyScreenshot: vi.fn(),
      onRecordDayVideo: vi.fn(),
      onRecordTrackVideo: null,
    });
    expect(
      screen.getByRole('button', { name: 'Record a video of the day' }),
    ).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Record a track video' })).toBeDisabled();
    expect(screen.getByText('Open a track to record its video.')).toBeVisible();
  });

  it('shows recording progress and tells a cancel from a stop and a failure', async () => {
    const user = userEvent.setup();
    const runs: {
      readonly signal: AbortSignal;
      readonly onProgress: (fraction: number) => void;
      readonly resolve: () => void;
      readonly reject: (error: unknown) => void;
    }[] = [];
    const onRecordDayVideo = vi.fn(
      (signal: AbortSignal, onProgress: (fraction: number) => void) =>
        new Promise<void>((resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted.', 'AbortError'));
          });
          runs.push({ signal, onProgress, resolve, reject });
        }),
    );
    const onRecordTrackVideo = vi.fn<() => Promise<void>>();
    renderPopover({ onCopyScreenshot: vi.fn(), onRecordDayVideo, onRecordTrackVideo });
    const record = screen.getByRole('button', { name: 'Record a video of the day' });
    const recordTrack = screen.getByRole('button', { name: 'Record a track video' });

    let nowMs = 1_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    await user.click(record);
    expect(record).toBeDisabled();
    // One recording at a time: the other kind waits for this one to end.
    expect(recordTrack).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Recording…');
    act(() => {
      nowMs = 2_000;
      runs[0]?.onProgress(0.1);
    });
    // One second is too little to judge the pace.
    expect(screen.queryByText(/left$/)).not.toBeInTheDocument();
    act(() => {
      nowMs = 41_000;
      runs[0]?.onProgress(0.25);
    });
    expect(screen.getByText('25% · 2 min left')).toBeVisible();
    act(() => {
      nowMs = 81_000;
      runs[0]?.onProgress(0.95);
    });
    expect(screen.getByText('95% · 5 sec left')).toBeVisible();
    clock.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(runs[0]?.signal.aborted).toBe(true);
    await waitFor(() => {
      expect(record).toBeEnabled();
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    await user.click(record);
    act(() => {
      runs[1]?.resolve();
    });
    expect(await screen.findByText('The video was downloaded.')).toHaveAttribute(
      'role',
      'status',
    );

    await user.click(record);
    act(() => {
      runs[2]?.reject(new DOMException('Aborted.', 'AbortError'));
    });
    expect(
      await screen.findByText(
        'The recording stopped because the map or the time changed.',
      ),
    ).toHaveAttribute('role', 'status');

    await user.click(record);
    act(() => {
      runs[3]?.reject(new DOMException('Encoder crashed.', 'EncodingError'));
    });
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('The video could not be recorded.');
    expect(failure).toHaveTextContent('EncodingError: Encoder crashed.');

    await user.click(record);
    act(() => {
      runs[4]?.reject(new MapVideoEncoderUnsupportedError(1080, 1920));
    });
    expect(
      await screen.findByText(
        'This browser cannot encode H.264 video at 1080 × 1920 pixels.',
      ),
    ).toBeVisible();
  });

  it('records in place or hands a fixed aspect ratio to its own window', async () => {
    const user = userEvent.setup();
    const onRecordTrackVideo = vi.fn<
      NonNullable<MapCaptureControlProps['onRecordTrackVideo']>
    >(() => Promise.resolve());
    const onOpenTrackVideoWindow =
      vi.fn<NonNullable<MapCaptureControlProps['onOpenTrackVideoWindow']>>();
    renderPopover({
      onCopyScreenshot: vi.fn(),
      onRecordDayVideo: vi.fn(),
      onRecordTrackVideo,
      onOpenTrackVideoWindow,
    });
    const lighting = screen.getByRole('button', { name: 'Change the lighting' });
    const record = screen.getByRole('button', { name: 'Record a track video' });

    expect(lighting).toHaveAttribute('aria-pressed', 'true');
    await user.click(record);
    // Opening the menu records nothing yet; choosing a shape starts the recording.
    expect(onRecordTrackVideo).not.toHaveBeenCalled();
    await user.click(screen.getByRole('menuitem', { name: 'As on screen' }));
    await screen.findByText('The video was downloaded.');
    expect(onRecordTrackVideo.mock.calls.map((call) => call[2])).toEqual([true]);
    await user.click(lighting);
    expect(lighting).toHaveAttribute('aria-pressed', 'false');
    await user.click(record);
    await user.click(screen.getByRole('menuitem', { name: '9:16 Instagram Stories' }));

    // The window records on its own: this panel shows no recording for it.
    expect(onOpenTrackVideoWindow).toHaveBeenCalledExactlyOnceWith('9:16', false);
    expect(onRecordTrackVideo).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(record).toBeEnabled();
  });

  it('closes only the aspect menu on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const anchor = document.body.appendChild(document.createElement('button'));
    renderWithI18n(
      <MapCapturePopover
        anchorEl={anchor}
        onClose={onClose}
        onCopyScreenshot={vi.fn()}
        onDownloadScreenshot={vi.fn()}
        onRecordDayVideo={vi.fn()}
        onRecordTrackVideo={vi.fn()}
        onOpenTrackVideoWindow={vi.fn()}
        panelId="capture"
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Record a track video' }));
    expect(screen.getByRole('menu', { name: 'Aspect ratio' })).toBeVisible();
    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('asks to allow pop-ups when the browser blocks the recording window', async () => {
    const user = userEvent.setup();
    renderPopover({
      onCopyScreenshot: vi.fn(),
      onRecordDayVideo: vi.fn(),
      onRecordTrackVideo: vi.fn(),
      onOpenTrackVideoWindow: () => {
        throw new TrackVideoWindowBlockedError();
      },
    });

    await user.click(screen.getByRole('button', { name: 'Record a track video' }));
    await user.click(screen.getByRole('menuitem', { name: '16:9' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The browser blocked the recording window. Allow pop-ups for this site and try again.',
    );
  });

  it('keeps the screen on while a video records and frees every lock after it', async () => {
    const user = userEvent.setup();
    const locks: {
      readonly release: () => Promise<void>;
      readonly grant: () => void;
    }[] = [];
    const request = vi.fn(
      () =>
        new Promise<WakeLockSentinel>((resolve) => {
          const release = vi.fn(() => Promise.resolve());
          const sentinel = { release } as unknown as WakeLockSentinel;
          locks.push({
            release,
            grant: () => {
              resolve(sentinel);
            },
          });
        }),
    );
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    });
    let visibility: DocumentVisibilityState = 'visible';
    const visibilityState = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockImplementation(() => visibility);
    // The test tsconfig targets ES2023, which has no `Promise.withResolvers`.
    let finishRecording: () => void = () => undefined;
    const recordingDone = new Promise<void>((resolve) => {
      finishRecording = resolve;
    });
    renderPopover({
      onCopyScreenshot: vi.fn(),
      onRecordDayVideo: () => recordingDone,
      onRecordTrackVideo: null,
    });

    try {
      await user.click(
        screen.getByRole('button', { name: 'Record a video of the day' }),
      );
      expect(request).toHaveBeenCalledWith('screen');
      // The browser drops the lock while the page is hidden; showing it again requests
      // a new one, here before the first request settled.
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      expect(request).toHaveBeenCalledTimes(2);
      await act(async () => {
        for (const lock of locks) lock.grant();
        await Promise.resolve();
      });

      act(() => {
        finishRecording();
      });
      await screen.findByText('The video was downloaded.');
      for (const lock of locks) expect(lock.release).toHaveBeenCalled();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      visibilityState.mockRestore();
      Reflect.deleteProperty(navigator, 'wakeLock');
    }
  });
});
