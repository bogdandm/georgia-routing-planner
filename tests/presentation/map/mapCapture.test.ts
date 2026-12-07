import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';

import {
  keepDrawingInBackground,
  keepPageDrawingInBackground,
} from '@/presentation/map/mapCapture';

/** The worker timer of the frame scheduler; the test ticks it by hand. */
class FakeTimerWorker {
  public static latest: FakeTimerWorker | null = null;
  public onmessage: (() => void) | null = null;
  public terminated = false;

  public constructor() {
    FakeTimerWorker.latest = this;
  }

  public tick(): void {
    if (!this.terminated) this.onmessage?.();
  }

  public terminate(): void {
    this.terminated = true;
  }
}

/** A page whose browser frames come only when the test calls `showFrames`. */
function createPage() {
  const browserFrames = new Map<number, FrameRequestCallback>();
  let nextBrowserId = 0;
  // Like `window`, the page holds its frame methods itself, not on a prototype.
  const page = {
    requestAnimationFrame(callback: FrameRequestCallback): number {
      nextBrowserId += 1;
      browserFrames.set(nextBrowserId, callback);
      return nextBrowserId;
    },
    cancelAnimationFrame(id: number): void {
      browserFrames.delete(id);
    },
  } as unknown as Window;
  return {
    page,
    browserFrames,
    showFrames: () => {
      const callbacks = [...browserFrames.values()];
      browserFrames.clear();
      for (const callback of callbacks) callback(performance.now());
    },
  };
}

describe('keepPageDrawingInBackground', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', FakeTimerWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeTimerWorker.latest = null;
  });

  it('runs a frame the browser holds back once a worker check has passed', () => {
    const { page, browserFrames } = createPage();
    const stop = keepPageDrawingInBackground(page);
    const frame = vi.fn<FrameRequestCallback>();

    page.requestAnimationFrame(frame);
    // A frame asked for just before a check may still get its browser frame.
    FakeTimerWorker.latest?.tick();
    expect(frame).not.toHaveBeenCalled();
    FakeTimerWorker.latest?.tick();

    expect(frame).toHaveBeenCalledOnce();
    expect(browserFrames.size).toBe(0);
    stop();
  });

  it('runs each frame once, from the browser while it gives frames', () => {
    const { page, showFrames } = createPage();
    const stop = keepPageDrawingInBackground(page);
    const frame = vi.fn<FrameRequestCallback>();
    const canceled = vi.fn<FrameRequestCallback>();

    page.requestAnimationFrame(frame);
    page.cancelAnimationFrame(page.requestAnimationFrame(canceled));
    showFrames();
    FakeTimerWorker.latest?.tick();
    FakeTimerWorker.latest?.tick();

    expect(frame).toHaveBeenCalledOnce();
    expect(canceled).not.toHaveBeenCalled();
    stop();
  });

  it('gives the page its browser frames back when stopped, and can take over again', () => {
    const { page, showFrames } = createPage();
    // React runs a development effect twice: install, stop, install.
    keepPageDrawingInBackground(page)();
    const stopped = vi.fn<FrameRequestCallback>();
    page.requestAnimationFrame(stopped);
    FakeTimerWorker.latest?.tick();
    FakeTimerWorker.latest?.tick();
    expect(stopped).not.toHaveBeenCalled();
    showFrames();
    expect(stopped).toHaveBeenCalledOnce();

    const stop = keepPageDrawingInBackground(page);
    const frame = vi.fn<FrameRequestCallback>();
    page.requestAnimationFrame(frame);
    FakeTimerWorker.latest?.tick();
    FakeTimerWorker.latest?.tick();
    expect(frame).toHaveBeenCalledOnce();
    stop();
  });
});

describe('keepDrawingInBackground', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', FakeTimerWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeTimerWorker.latest = null;
  });

  it("gives the map's own frame requests worker frames and restores its owner when stopped", () => {
    const { page } = createPage();
    const devicePixelRatio = 2;
    Object.assign(page, { devicePixelRatio });
    // Like MapLibre's `Map`, the owner window is a prototype getter.
    const map = Object.create({
      get _ownerWindow() {
        return page;
      },
    }) as MapLibreMap;
    const stop = keepDrawingInBackground(map);
    const frame = vi.fn<FrameRequestCallback>();

    map._ownerWindow.requestAnimationFrame(frame);
    FakeTimerWorker.latest?.tick();
    FakeTimerWorker.latest?.tick();

    expect(frame).toHaveBeenCalledOnce();
    // Everything else still reads the real window.
    expect(map._ownerWindow.devicePixelRatio).toBe(devicePixelRatio);
    stop();
    expect(FakeTimerWorker.latest?.terminated).toBe(true);
    expect(map._ownerWindow).toBe(page);
  });
});
