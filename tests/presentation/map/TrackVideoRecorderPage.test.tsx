import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RuntimeServicesProvider } from '@/bootstrap/RuntimeServicesProvider';
import { activateAppLocale } from '@/presentation/localization/appI18n';
import { TrackVideoRecorderPage } from '@/presentation/map/TrackVideoRecorderPage';
import { createTestServices } from '@test/helpers/createTestServices';
import { renderWithI18n } from '@test/helpers/renderWithI18n';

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
});
