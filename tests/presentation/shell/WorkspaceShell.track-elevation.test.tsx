import {
  act,
  screen,
  waitFor,
  within,
  userEvent,
  describe,
  expect,
  it,
  vi,
  useUiStore,
  services,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  savedTrackSummary,
  savedTrackContent,
  gpxFile,
  elevationFreeGpxFile,
  gpxFileWithCompanionRoute,
  deferred,
  readBlob,
  requiredBlob,
  type ElevationSample,
  type LocalTrackSummary,
} from '@test/helpers/workspaceShellTestSupport';

function komootGpxFile(): File {
  // Komoot stamps a planned tour from its creation moment: here 02:48 at the start.
  const xml = `<?xml version="1.0"?><gpx version="1.1" creator="https://www.komoot.de"><trk><name>Komoot tour</name><trkseg><trkpt lat="42" lon="44"><ele>1000</ele><time>2026-11-23T22:48:32Z</time></trkpt><trkpt lat="42.01" lon="44.01"><ele>1120</ele><time>2026-11-23T23:20:00Z</time></trkpt></trkseg></trk></gpx>`;
  const file = new File([xml], 'Komoot tour.gpx', { type: 'application/gpx+xml' });
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(xml) });
  return file;
}

/** DEM rising evenly from 1,000 to 1,100 m, so the calculated gain is exactly 100 m. */
function mockRisingDem(): void {
  const provider = services.elevationProvider;
  if (provider === null)
    throw new Error('The test services need an elevation provider.');
  vi.spyOn(provider, 'sampleMany').mockImplementation((coordinates) =>
    Promise.resolve(
      coordinates.map((_, index) => ({
        status: 'available' as const,
        meters: 1_000 + (100 * index) / Math.max(1, coordinates.length - 1),
      })),
    ),
  );
}

describe('WorkspaceShell', () => {
  setupWorkspaceShellTest();
  it('shows preparation progress and aborts on cancel and unmount', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    const signals: AbortSignal[] = [];
    vi.spyOn(provider, 'sampleMany').mockImplementation(
      (_coordinates, signal, onProgress) => {
        signals.push(signal);
        onProgress?.({
          completedSamples: 0,
          totalSamples: 3,
          indices: [],
          samples: [],
        });
        onProgress?.({
          completedSamples: 1,
          totalSamples: 3,
          indices: [0],
          samples: [{ status: 'available', meters: 1_000 }],
        });
        return deferred<readonly ElevationSample[]>().promise;
      },
    );
    const user = userEvent.setup();
    const rendered = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input =
      rendered.container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Cancel.gpx'));
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    expect(
      within(screen.getByRole('complementary', { name: 'Track details' })).getByText(
        'Loading elevation: 33%',
      ),
    ).toBeVisible();
    expect(
      screen.getByRole('img', {
        name: 'Elevation profile loading: 33%',
      }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(signals[0]?.aborted).toBe(true);
    expect(
      screen.queryByRole('heading', { name: 'New track' }),
    ).not.toBeInTheDocument();

    await user.upload(input, gpxFile('Unmount.gpx'));
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    expect(
      within(screen.getByRole('complementary', { name: 'Track details' })).getByRole(
        'progressbar',
        { name: 'Preparing elevation' },
      ),
    ).toBeVisible();
    rendered.unmount();
    expect(signals[1]?.aborted).toBe(true);
  });

  it('keeps the parsed New track panel when terrain preparation fails', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    const sampleMany = vi
      .spyOn(provider, 'sampleMany')
      .mockRejectedValueOnce(new Error('Terrain unavailable'))
      .mockImplementation((coordinates) =>
        Promise.resolve(coordinates.map(() => ({ status: 'unavailable' as const }))),
      );
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Terrain failure.gpx'));

    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    expect(await screen.findByText('Elevation preparation failed.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByText('Terrain failure.gpx · GPX')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Recalculate elevation' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });
    expect(sampleMany).toHaveBeenCalledTimes(2);
  });

  it('promotes calculated elevation for an elevation-free import', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    let demMeters = 400;
    let elevationFreeDem = false;
    let elevationDelta = 100;
    vi.spyOn(provider, 'sampleMany').mockImplementation((coordinates) =>
      Promise.resolve(
        coordinates.map((_, index) => ({
          status: 'available' as const,
          meters:
            elevationFreeDem &&
            index >= coordinates.length / 3 &&
            index < (coordinates.length * 2) / 3
              ? demMeters + elevationDelta
              : demMeters,
        })),
      ),
    );
    const saveLocalTrack = vi.spyOn(services.database, 'saveLocalTrack');
    const replaceCalculatedTrackElevation = vi.spyOn(
      services.database,
      'replaceCalculatedTrackElevation',
    );
    const trackSaved = vi.spyOn(services.userData, 'trackSaved');
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Dual elevation.gpx'));
    let details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(within(details).getByLabelText('Elevation gain: 120 m')).toBeVisible();
    expect(within(details).getByLabelText('Elevation loss: 0 m')).toBeVisible();
    const pointAndSegmentCount = within(details).getByText('2 points · 1 segment');
    const calculatedGain = within(details).getByLabelText(
      'Elevation gain (calculated): 0 m',
    );
    const calculatedLoss = within(details).getByLabelText(
      'Elevation loss (calculated): 0 m',
    );
    expect(calculatedGain).toBeVisible();
    expect(calculatedLoss).toBeVisible();
    expect(
      pointAndSegmentCount.compareDocumentPosition(calculatedGain) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(calculatedGain.querySelector('svg')).toBeNull();
    expect(calculatedLoss.querySelector('svg')).toBeNull();
    expect(
      within(details).getByRole('img', {
        name: 'Elevation profile from 1,000 to 1,120 metres',
      }),
    ).toBeVisible();

    await user.click(within(details).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(trackSaved).toHaveBeenCalledOnce();
    });
    const savedContent = saveLocalTrack.mock.calls[0]?.[1];
    expect(savedContent?.trackPoints).toEqual([
      [
        { coordinate: [44, 42], elevationMeters: 1_000 },
        { coordinate: [44.01, 42.01], elevationMeters: 1_120 },
      ],
    ]);
    expect(
      savedContent?.calculatedTrackPoints?.[0]?.every(
        (point) => point.elevationMeters === 400,
      ),
    ).toBe(true);
    const savedTrackId = savedContent?.trackId ?? '';
    const sourceContentHash = (await services.database.localTracks.get(savedTrackId))
      ?.contentHash;
    expect(sourceContentHash).toMatch(/^[0-9a-f]{64}$/u);
    trackSaved.mockClear();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    });

    demMeters = 500;
    details = screen.getByRole('complementary', { name: 'Track details' });
    await user.click(
      within(details).getByRole('button', { name: 'Recalculate elevation' }),
    );
    await waitFor(() => {
      expect(replaceCalculatedTrackElevation).toHaveBeenCalledOnce();
    });
    const recalculatedContent =
      await services.database.loadLocalTrackContent(savedTrackId);
    expect(recalculatedContent.trackPoints).toEqual(savedContent?.trackPoints);
    expect(
      recalculatedContent.calculatedTrackPoints?.[0]?.every(
        (point) => point.elevationMeters === 500,
      ),
    ).toBe(true);
    expect((await services.database.localTracks.get(savedTrackId))?.contentHash).toBe(
      sourceContentHash,
    );
    expect(trackSaved).not.toHaveBeenCalled();
    expect(
      await screen.findByRole('img', {
        name: 'Elevation profile from 1,000 to 1,120 metres',
      }),
    ).toBeVisible();
    details = screen.getByRole('complementary', { name: 'Track details' });

    await user.click(within(details).getByRole('button', { name: 'Close track' }));
    const nextInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(nextInput).not.toBeNull();
    if (nextInput === null) return;
    saveLocalTrack.mockClear();
    demMeters = 400;
    elevationFreeDem = true;
    await user.upload(nextInput, elevationFreeGpxFile());
    details = await screen.findByRole('complementary', { name: 'Track details' });
    // Labels join values and units with non-breaking spaces; queries normalize them.
    const primaryGain = within(details)
      .getByLabelText(/^Elevation gain: (?!0 m)/u)
      .getAttribute('aria-label')
      ?.replaceAll('\u00a0', ' ');
    const primaryLoss = within(details)
      .getByLabelText(/^Elevation loss: (?!0 m)/u)
      .getAttribute('aria-label')
      ?.replaceAll('\u00a0', ' ');
    if (primaryGain === undefined || primaryLoss === undefined) {
      throw new Error('Calculated elevation totals are missing.');
    }
    expect(
      within(details).queryByLabelText(/^Elevation gain \(calculated\):/u),
    ).not.toBeInTheDocument();
    expect(
      within(details).queryByLabelText(/^Elevation loss \(calculated\):/u),
    ).not.toBeInTheDocument();
    expect(
      within(details).getByRole('img', { name: /^Elevation profile from /u }),
    ).toBeVisible();

    let captureDownload = false;
    let downloadedBlob: Blob | null = null;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((object) => {
      if (captureDownload && object instanceof Blob) downloadedBlob = object;
      return 'blob:elevation-free-track';
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      return undefined;
    });
    await user.click(within(details).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(trackSaved).toHaveBeenCalledOnce();
    });
    const promotedSummary = saveLocalTrack.mock.calls[0]?.[0];
    const promotedContent = saveLocalTrack.mock.calls[0]?.[1];
    expect(promotedSummary?.metrics.elevationSource).toBe('dem-assisted');
    expect(promotedSummary?.calculatedMetrics).toBeUndefined();
    expect(promotedContent?.calculatedTrackPoints).toBeUndefined();
    expect(
      promotedContent?.trackPoints
        .flat()
        .every((point) => point.elevationMeters !== undefined),
    ).toBe(true);
    const promotedTrackId = promotedContent?.trackId ?? '';
    const promotedContentHash = (
      await services.database.localTracks.get(promotedTrackId)
    )?.contentHash;
    expect(promotedContentHash).toMatch(/^[0-9a-f]{64}$/u);

    await user.click(within(details).getByRole('button', { name: 'Close track' }));
    await user.click(
      within(screen.getByRole('list', { name: 'Saved tracks' })).getByRole('button', {
        name: /^Elevation-free trail/u,
      }),
    );
    details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(within(details).getByLabelText(primaryGain)).toBeVisible();
    expect(within(details).getByLabelText(primaryLoss)).toBeVisible();
    expect(
      within(details).getByRole('img', { name: /^Elevation profile from /u }),
    ).toBeVisible();

    captureDownload = true;
    await user.click(within(details).getByRole('button', { name: 'Download GPX' }));
    captureDownload = false;
    const downloadedGpx = new TextDecoder().decode(
      await readBlob(requiredBlob(downloadedBlob)),
    );
    const exportedElevations = Array.from(
      downloadedGpx.matchAll(/<ele>([^<]+)<\/ele>/gu),
      (match) => Number(match[1]),
    );
    expect(exportedElevations).toEqual(
      promotedContent?.trackPoints.flat().map((point) => point.elevationMeters),
    );

    trackSaved.mockClear();
    demMeters = 600;
    elevationDelta = 200;
    await user.click(
      within(details).getByRole('button', { name: 'Recalculate elevation' }),
    );
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(trackSaved).toHaveBeenCalledOnce();
    });
    const promotedRecalculatedContent =
      await services.database.loadLocalTrackContent(promotedTrackId);
    const recalculatedSummary =
      await services.database.localTracks.get(promotedTrackId);
    expect(promotedRecalculatedContent.trackPoints).not.toEqual(
      promotedContent?.trackPoints,
    );
    expect(promotedRecalculatedContent.calculatedTrackPoints).toBeUndefined();
    expect(recalculatedSummary?.calculatedMetrics).toBeUndefined();
    expect(recalculatedSummary?.metrics).not.toEqual(promotedSummary?.metrics);
    expect(recalculatedSummary?.contentHash).not.toBe(promotedContentHash);
  });

  it('asks whether to keep Komoot elevation and stops asking once told', async () => {
    mockRisingDem();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const saveLocalTrack = vi.spyOn(services.database, 'saveLocalTrack');
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('The track file input is missing.');

    await user.upload(input, komootGpxFile());
    let details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(
      await within(details).findByText(
        'Keep Komoot elevations? Their elevation gain differs from the terrain model by +20 m (+20%).',
      ),
    ).toBeVisible();
    expect(
      within(details).getByText(
        'Komoot point times were removed as unrealistic: Komoot starts them when the tour was created in Komoot and follows its own pace model.',
      ),
    ).toBeVisible();
    await user.click(within(details).getByRole('button', { name: 'Yes' }));
    expect(
      within(details).queryByRole('button', { name: 'Yes' }),
    ).not.toBeInTheDocument();
    expect(within(details).getByLabelText('Elevation gain: 120 m')).toBeVisible();

    await user.upload(input, komootGpxFile());
    details = await screen.findByRole('complementary', { name: 'Track details' });
    await user.click(
      await within(details).findByRole('checkbox', { name: "Don't ask again" }),
    );
    await user.click(within(details).getByRole('button', { name: 'No' }));
    expect(within(details).getByLabelText('Elevation gain: 100 m')).toBeVisible();
    expect(
      within(details).queryByLabelText(/^Elevation gain \(calculated\):/u),
    ).not.toBeInTheDocument();
    await waitFor(async () => {
      expect((await services.database.loadUiPreferences()).komootElevation).toBe(
        'terrain',
      );
    });
    await user.click(within(details).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });
    expect(saveLocalTrack.mock.calls[0]?.[0].metrics.elevationSource).toBe(
      'dem-assisted',
    );
    expect(saveLocalTrack.mock.calls[0]?.[1].calculatedTrackPoints).toBeUndefined();

    await user.upload(input, komootGpxFile());
    details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(
      await within(details).findByLabelText('Elevation gain: 100 m'),
    ).toBeVisible();
    expect(
      within(details).queryByRole('button', { name: 'Yes' }),
    ).not.toBeInTheDocument();
  });

  it('keeps Komoot elevation without asking once told to always keep it', async () => {
    mockRisingDem();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('The track file input is missing.');

    await user.upload(input, komootGpxFile());
    let details = await screen.findByRole('complementary', { name: 'Track details' });
    await user.click(
      await within(details).findByRole('checkbox', { name: "Don't ask again" }),
    );
    await user.click(within(details).getByRole('button', { name: 'Yes' }));
    expect(within(details).getByLabelText('Elevation gain: 120 m')).toBeVisible();
    await waitFor(async () => {
      expect((await services.database.loadUiPreferences()).komootElevation).toBe(
        'keep',
      );
    });

    await user.upload(input, komootGpxFile());
    details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(
      await within(details).findByLabelText('Elevation gain: 120 m'),
    ).toBeVisible();
    expect(
      within(details).queryByRole('button', { name: 'Yes' }),
    ).not.toBeInTheDocument();
  });

  it('removes source elevation and point times from a preview before saving', async () => {
    mockRisingDem();
    const saveLocalTrack = vi.spyOn(services.database, 'saveLocalTrack');
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('The track file input is missing.');

    await user.upload(input, gpxFileWithCompanionRoute());
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(
      await within(details).findByLabelText('Elevation gain: 120 m'),
    ).toBeVisible();
    await user.click(
      within(details).getByRole('button', { name: 'Remove elevation and time' }),
    );
    expect(within(details).getByLabelText('Elevation gain: 100 m')).toBeVisible();
    expect(
      within(details).queryByRole('button', { name: 'Remove elevation and time' }),
    ).not.toBeInTheDocument();

    await user.click(within(details).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });
    const [summary, content] = saveLocalTrack.mock.calls[0] ?? [];
    expect(summary?.metrics.elevationSource).toBe('dem-assisted');
    expect(summary?.metrics.recordedStartAt).toBeUndefined();
    expect(
      content?.trackPoints.flat().some((point) => point.recordedAt !== undefined),
    ).toBe(false);
    expect(
      content?.trackPoints.flat().every((point) => point.elevationMeters !== undefined),
    ).toBe(true);
  });

  it('overwrites preview elevations on recalculation only after confirmation', async () => {
    mockRisingDem();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    const saveLocalTrack = vi.spyOn(services.database, 'saveLocalTrack');
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('The track file input is missing.');

    await user.upload(input, gpxFileWithCompanionRoute());
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(
      await within(details).findByLabelText('Elevation gain: 120 m'),
    ).toBeVisible();
    const recalculate = within(details).getByRole('button', {
      name: 'Recalculate elevation',
    });
    await user.click(recalculate);
    expect(confirm).toHaveBeenCalledWith(
      "Overwrite the track's elevations with the terrain model? Point times stay unchanged.",
    );
    expect(within(details).getByLabelText('Elevation gain: 120 m')).toBeVisible();

    confirm.mockReturnValueOnce(true);
    await user.click(recalculate);
    expect(
      await within(details).findByLabelText('Elevation gain: 100 m'),
    ).toBeVisible();
    expect(
      within(details).queryByLabelText(/^Elevation gain \(calculated\):/u),
    ).not.toBeInTheDocument();

    await user.click(within(details).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });
    const [summary, content] = saveLocalTrack.mock.calls[0] ?? [];
    expect(summary?.metrics.elevationSource).toBe('dem-assisted');
    expect(summary?.metrics.recordedStartAt).toBe('2026-07-13T08:00:00.000Z');
    expect(content?.trackPoints[0]?.at(-1)?.recordedAt).toBe(
      '2026-07-13T08:02:00.000Z',
    );
  });

  it('keeps the geometry of a DEM-canonical track through repeated recalculation', async () => {
    mockRisingDem();
    const saveLocalTrack = vi.spyOn(services.database, 'saveLocalTrack');
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error('The track file input is missing.');
    const zigzag = [
      [42, 44],
      [42.0003, 44.0004],
      [42, 44.0008],
      [42.0003, 44.0012],
      [42, 44.0016],
    ]
      .map(([lat, lon]) => `<trkpt lat="${String(lat)}" lon="${String(lon)}"/>`)
      .join('');
    const xml = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Zigzag</name><trkseg>${zigzag}</trkseg></trk></gpx>`;
    const file = new File([xml], 'Zigzag.gpx', { type: 'application/gpx+xml' });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(xml) });

    await user.upload(input, file);
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    expect(await within(details).findByLabelText(/^Elevation gain: /u)).toBeVisible();
    await user.click(within(details).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });
    const saved = saveLocalTrack.mock.calls[0]?.[1];
    if (saved === undefined) throw new Error('The track was not saved.');
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    });
    for (const pass of [2, 3]) {
      const recalculate = screen.getByRole('button', { name: 'Recalculate elevation' });
      await waitFor(() => {
        expect(recalculate).toBeEnabled();
      });
      await user.click(recalculate);
      await waitFor(() => {
        expect(saveLocalTrack).toHaveBeenCalledTimes(pass);
      });
    }
    const recalculated = await services.database.loadLocalTrackContent(saved.trackId);
    expect(recalculated.trackPoints.flat().map((point) => point.coordinate)).toEqual(
      saved.trackPoints.flat().map((point) => point.coordinate),
    );
  });

  it('keeps the newest import when an older preparation completes late', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const pending: {
      readonly count: number;
      readonly resolve: (samples: readonly ElevationSample[]) => void;
    }[] = [];
    vi.spyOn(provider, 'sampleMany').mockImplementation((coordinates) => {
      const pendingResult = deferred<readonly ElevationSample[]>();
      pending.push({ count: coordinates.length, resolve: pendingResult.resolve });
      return pendingResult.promise;
    });
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('First.gpx'));
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    expect(
      within(screen.getByRole('complementary', { name: 'Track details' })).getAllByText(
        'Preparing elevation…',
      ),
    ).not.toHaveLength(0);
    await user.upload(input, gpxFile('Second.gpx'));
    expect(pending).toHaveLength(2);
    act(() => {
      const latest = pending[1];
      latest?.resolve(
        Array.from({ length: latest.count }, () => ({
          status: 'unavailable' as const,
        })),
      );
    });
    expect(await screen.findByText('Second.gpx · GPX')).toBeVisible();

    act(() => {
      const stale = pending[0];
      stale?.resolve(
        Array.from({ length: stale.count }, () => ({ status: 'unavailable' as const })),
      );
    });
    expect(screen.getByText('Second.gpx · GPX')).toBeVisible();
    expect(screen.queryByText('First.gpx · GPX')).not.toBeInTheDocument();
  });

  it('preserves a manually edited preview name through preparation', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    const pending = deferred<readonly ElevationSample[]>();
    vi.spyOn(provider, 'sampleMany').mockImplementation((_coordinates) => {
      return pending.promise;
    });
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Manual name.gpx'));
    const nameInput = await screen.findByRole('textbox', { name: 'Track name' });
    await user.clear(nameInput);
    await user.type(nameInput, 'Manual trail');
    pending.resolve(
      Array.from({ length: 3 }, () => ({ status: 'unavailable' as const })),
    );

    await waitFor(() => {
      expect(nameInput).toHaveValue('Manual trail');
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });
  });

  it('recalculates preview and saved elevation without toggling disclosure', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const pendingRecalculations: {
      readonly count: number;
      readonly resolve: (samples: readonly ElevationSample[]) => void;
    }[] = [];
    let requestCount = 0;
    vi.spyOn(provider, 'sampleMany').mockImplementation(
      (coordinates, _signal, onProgress) => {
        requestCount += 1;
        if (requestCount === 1) {
          return Promise.resolve(
            coordinates.map(() => ({ status: 'unavailable' as const })),
          );
        }
        onProgress?.({
          completedSamples: 0,
          totalSamples: 3,
          indices: [],
          samples: [],
        });
        onProgress?.({
          completedSamples: 1,
          totalSamples: 3,
          indices: [0],
          samples: [{ status: 'available', meters: 1_000 }],
        });
        const pending = deferred<readonly ElevationSample[]>();
        pendingRecalculations.push({
          count: coordinates.length,
          resolve: pending.resolve,
        });
        return pending.promise;
      },
    );
    const saveLocalTrack = vi.spyOn(services.database, 'saveLocalTrack');
    const replaceCalculatedTrackElevation = vi.spyOn(
      services.database,
      'replaceCalculatedTrackElevation',
    );
    const trackMetadataChanged = vi.spyOn(services.userData, 'trackMetadataChanged');
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Recalculate.gpx'));
    const disclosure = await screen.findByRole('button', {
      name: 'Climbs & Descents',
    });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await user.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');

    const previewRecalculate = screen.getByRole('button', {
      name: 'Recalculate elevation',
    });
    await user.click(previewRecalculate);
    expect(previewRecalculate).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(previewRecalculate).toContainElement(
      within(previewRecalculate).getByRole('progressbar'),
    );
    expect(await screen.findByText('Loading elevation: 33%')).toBeVisible();
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    const previewPending = pendingRecalculations[0];
    expect(previewPending).toBeDefined();
    act(() => {
      previewPending?.resolve(
        Array.from({ length: previewPending.count }, () => ({
          status: 'unavailable' as const,
        })),
      );
    });
    await waitFor(() => {
      expect(previewRecalculate).toBeEnabled();
    });
    expect(
      screen.getByText(
        'The terrain model does not cover the whole track, so its elevations were kept.',
      ),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    });
    const savedDisclosure = screen.getByRole('button', {
      name: 'Climbs & Descents',
    });
    const savedRecalculate = screen.getByRole('button', {
      name: 'Recalculate elevation',
    });
    expect(savedDisclosure).toHaveAttribute('aria-expanded', 'true');
    await user.click(savedDisclosure);
    expect(savedDisclosure).toHaveAttribute('aria-expanded', 'false');
    await user.click(savedDisclosure);
    expect(savedDisclosure).toHaveAttribute('aria-expanded', 'true');

    await user.click(savedRecalculate);
    expect(await screen.findByText('Loading elevation: 33%')).toBeVisible();
    const savedPending = pendingRecalculations[1];
    expect(savedPending).toBeDefined();
    act(() => {
      savedPending?.resolve(
        Array.from({ length: savedPending.count }, () => ({
          status: 'unavailable' as const,
        })),
      );
    });
    await waitFor(() => {
      expect(replaceCalculatedTrackElevation).toHaveBeenCalledOnce();
    });
    expect(trackMetadataChanged).not.toHaveBeenCalled();
    expect(savedDisclosure).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not recalculate a preview while its save is pending', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    const sampleMany = vi
      .spyOn(provider, 'sampleMany')
      .mockImplementation((coordinates) =>
        Promise.resolve(coordinates.map(() => ({ status: 'unavailable' as const }))),
      );
    const savePending = deferred<undefined>();
    const saveLocalTrack = vi
      .spyOn(services.database, 'saveLocalTrack')
      .mockImplementation(() => savePending.promise);
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Save race.gpx'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(saveLocalTrack).toHaveBeenCalledOnce();
    });

    await user.click(screen.getByRole('button', { name: 'Recalculate elevation' }));
    expect(sampleMany).toHaveBeenCalledOnce();

    act(() => {
      savePending.resolve(undefined);
    });
  });

  it('cancels saved-track recalculation before deleting that track', async () => {
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    let requestCount = 0;
    vi.spyOn(provider, 'sampleMany').mockImplementation((coordinates, signal) => {
      requestCount += 1;
      if (requestCount === 1) {
        return Promise.resolve(
          coordinates.map(() => ({ status: 'unavailable' as const })),
        );
      }
      return new Promise((_, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    });
    const replaceCalculatedTrackElevation = vi.spyOn(
      services.database,
      'replaceCalculatedTrackElevation',
    );
    const deleteLocalTrack = vi.spyOn(services.database, 'deleteLocalTrack');
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Delete race.gpx'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    });
    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    await user.click(
      within(details).getByRole('button', { name: 'Recalculate elevation' }),
    );
    await waitFor(() => {
      expect(requestCount).toBe(2);
    });

    await user.click(within(details).getByRole('button', { name: 'Track actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete track' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => {
      expect(deleteLocalTrack).toHaveBeenCalledOnce();
    });
    expect(replaceCalculatedTrackElevation).not.toHaveBeenCalled();
    expect(
      screen.queryByText('Elevation could not be recalculated.'),
    ).not.toBeInTheDocument();
  });

  it('reloads synchronized source elevation without replacing it from DEM', async () => {
    const base = savedTrackSummary('local:synchronized', 'Synchronized trail');
    const summary: LocalTrackSummary = {
      ...base,
      metrics: {
        ...base.metrics,
        minimumElevationMeters: 1_000,
        maximumElevationMeters: 1_120,
        ascentMeters: 120,
        descentMeters: 0,
        elevationSource: 'gpx',
        elevationAlgorithmVersion: 3,
      },
    };
    const sourceContent = savedTrackContent(summary.id);
    await services.database.saveLocalTrack(summary, sourceContent);
    await services.database.saveLatestOpenedTrackId(summary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    const sampleMany = vi.spyOn(provider, 'sampleMany');
    const replaceCalculatedTrackElevation = vi.spyOn(
      services.database,
      'replaceCalculatedTrackElevation',
    );
    const listLocalTracks = vi.spyOn(services.database, 'listLocalTracks');
    let notifyTracksChanged: (() => void) | undefined;
    vi.spyOn(services.userData, 'subscribeTracksChanged').mockImplementation(
      (listener) => {
        notifyTracksChanged = listener;
        return () => undefined;
      },
    );
    renderWorkspaceShell();

    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    expect(
      within(details).getByRole('img', {
        name: 'Elevation profile from 1,000 to 1,120 metres',
      }),
    ).toBeVisible();
    await waitFor(() => {
      expect(notifyTracksChanged).toBeDefined();
    });
    const initialListCalls = listLocalTracks.mock.calls.length;
    act(() => {
      notifyTracksChanged?.();
    });
    await waitFor(() => {
      expect(listLocalTracks.mock.calls.length).toBeGreaterThan(initialListCalls);
    });

    await expect(services.database.loadLocalTrackContent(summary.id)).resolves.toEqual(
      sourceContent,
    );
    expect(
      within(
        screen.getByRole('complementary', { name: 'Track details' }),
      ).getByLabelText('Elevation gain: 120 m'),
    ).toBeVisible();
    expect(sampleMany).not.toHaveBeenCalled();
    expect(replaceCalculatedTrackElevation).not.toHaveBeenCalled();
  });
});
