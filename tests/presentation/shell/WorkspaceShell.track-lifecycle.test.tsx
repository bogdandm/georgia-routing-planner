import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
  userEvent,
  describe,
  expect,
  it,
  vi,
  LOCAL_TRACK_SCHEMA_VERSION,
  MapWorkspace,
  completeMarkerPlacement,
  mapInteractionStore,
  useUiStore,
  FakeMapFacade,
  services,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  savedTrackSummary,
  savedTrackContent,
  gpxFileWithGradeBands,
  deferred,
  TestResizeObserver,
} from '@test/helpers/workspaceShellTestSupport';

describe('WorkspaceShell', () => {
  setupWorkspaceShellTest();
  it('creates and opens a reversed copy of the saved track from Track actions', async () => {
    const source = savedTrackSummary('local:ridge', 'Ridge trail');
    const markerId = '6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7';
    const sourceContent = {
      ...savedTrackContent(source.id),
      markers: [
        { id: markerId, name: 'Spring', coordinate: [44.005, 42.005] as const },
      ],
    };
    await services.database.saveLocalTrack(source, sourceContent);
    await services.database.saveLatestOpenedTrackId(source.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const saveLocalTrack = vi.spyOn(services.database, 'saveLocalTrack');
    const user = userEvent.setup();
    renderWorkspaceShell();
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await within(details).findByRole('heading', { name: 'Ridge trail' });

    await user.click(within(details).getByRole('button', { name: 'Track actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Create reversed track' }));

    expect(
      await within(details).findByRole('heading', { name: 'Ridge trail (reversed)' }),
    ).toBeVisible();
    expect(saveLocalTrack).toHaveBeenCalledOnce();
    const [summary, content] = saveLocalTrack.mock.calls[0] ?? [];
    expect(summary?.id).not.toBe(source.id);
    expect(summary?.folderId).toBe(source.folderId);
    expect(summary?.metrics.ascentMeters).toBe(0);
    expect(summary?.metrics.descentMeters).toBe(120);
    expect(content?.trackPoints).toEqual([sourceContent.trackPoints[0]?.toReversed()]);
    expect(content?.markers).toHaveLength(1);
    expect(content?.markers[0]?.id).not.toBe(markerId);
    expect(content?.markers[0]).toMatchObject({
      name: 'Spring',
      coordinate: [44.005, 42.005],
    });
    expect(await services.database.loadLatestOpenedTrackId()).toBe(summary?.id);
    const savedTracks = within(screen.getByRole('list', { name: 'Saved tracks' }));
    expect(
      savedTracks.getByRole('button', { name: /^Ridge trail \(reversed\)/u }),
    ).toBeVisible();
    expect(
      savedTracks.getByRole('button', { name: /^Ridge trail\b(?! \()/u }),
    ).toBeVisible();
  });

  it('does not restore a closed saved track after remount', async () => {
    const summary = savedTrackSummary('local:closed', 'Closed trail');
    await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
    await services.database.saveLatestOpenedTrackId(summary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    const firstRender = renderWorkspaceShell();

    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    expect(
      within(details).getByRole('heading', { name: 'Closed trail' }),
    ).toBeVisible();
    await user.click(within(details).getByRole('button', { name: 'Close track' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('complementary', { name: 'Track details' }),
      ).not.toBeInTheDocument();
    });
    await expect(services.database.loadLatestOpenedTrackId()).resolves.toBeNull();

    firstRender.unmount();
    renderWorkspaceShell();

    const savedTracks = await screen.findByRole('list', { name: 'Saved tracks' });
    expect(
      within(savedTracks).getByRole('button', { name: /^Closed trail/u }),
    ).toBeVisible();
    expect(
      screen.queryByRole('complementary', { name: 'Track details' }),
    ).not.toBeInTheDocument();
  });

  it('keeps a saved track open when its restoration marker cannot be cleared', async () => {
    const summary = savedTrackSummary('local:clear-failure', 'Unclosed trail');
    await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
    await services.database.saveLatestOpenedTrackId(summary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    renderWorkspaceShell();

    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    expect(
      within(details).getByRole('heading', { name: 'Unclosed trail' }),
    ).toBeVisible();
    const saveLatestOpenedTrackId = vi
      .spyOn(services.database, 'saveLatestOpenedTrackId')
      .mockRejectedValueOnce(new Error('Storage unavailable'));

    await user.click(within(details).getByRole('button', { name: 'Close track' }));

    expect(saveLatestOpenedTrackId).toHaveBeenCalledWith(null);
    expect(screen.getByRole('complementary', { name: 'Track details' })).toBeVisible();
    const tracksTools = await screen.findByRole('complementary', {
      name: 'Tracks tools',
    });
    expect(
      within(tracksTools).getByText('The track could not be closed.'),
    ).toBeVisible();
    await expect(services.database.loadLatestOpenedTrackId()).resolves.toBe(summary.id);
  });

  it('keeps a newer selection when closing the previous saved track is pending', async () => {
    const closingSummary = savedTrackSummary('local:closing', 'Closing trail');
    const replacementSummary = savedTrackSummary(
      'local:replacement',
      'Replacement trail',
    );
    await services.database.saveLocalTrack(
      closingSummary,
      savedTrackContent(closingSummary.id),
    );
    await services.database.saveLocalTrack(
      replacementSummary,
      savedTrackContent(replacementSummary.id),
    );
    await services.database.saveLatestOpenedTrackId(closingSummary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    renderWorkspaceShell();

    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    const clear = deferred<undefined>();
    const saveLatestOpenedTrackId = services.database.saveLatestOpenedTrackId.bind(
      services.database,
    );
    vi.spyOn(services.database, 'saveLatestOpenedTrackId').mockImplementation(
      (trackId) =>
        trackId === null ? clear.promise : saveLatestOpenedTrackId(trackId),
    );
    const loadLocalTrackContent = vi.spyOn(services.database, 'loadLocalTrackContent');

    await user.click(within(details).getByRole('button', { name: 'Close track' }));
    await user.click(
      within(screen.getByRole('list', { name: 'Saved tracks' })).getByRole('button', {
        name: /^Replacement trail/u,
      }),
    );
    await waitFor(() => {
      expect(loadLocalTrackContent).toHaveBeenCalledWith(replacementSummary.id);
    });

    clear.resolve(undefined);

    await waitFor(() => {
      expect(
        within(details).getByRole('heading', { name: 'Replacement trail' }),
      ).toBeVisible();
    });
    await expect(services.database.loadLatestOpenedTrackId()).resolves.toBe(
      replacementSummary.id,
    );
  });

  it('restores the open marker when a pending replacement selection fails', async () => {
    const closingSummary = savedTrackSummary('local:closing', 'Closing trail');
    const replacementSummary = savedTrackSummary(
      'local:replacement',
      'Replacement trail',
    );
    await services.database.saveLocalTrack(
      closingSummary,
      savedTrackContent(closingSummary.id),
    );
    await services.database.saveLocalTrack(
      replacementSummary,
      savedTrackContent(replacementSummary.id),
    );
    await services.database.saveLatestOpenedTrackId(closingSummary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    renderWorkspaceShell();

    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    const clear = deferred<undefined>();
    const saveLatestOpenedTrackId = services.database.saveLatestOpenedTrackId.bind(
      services.database,
    );
    vi.spyOn(services.database, 'saveLatestOpenedTrackId').mockImplementation(
      (trackId) =>
        trackId === null ? clear.promise : saveLatestOpenedTrackId(trackId),
    );
    vi.spyOn(services.database, 'loadLocalTrackContent').mockRejectedValueOnce(
      new Error('Replacement unavailable'),
    );

    await user.click(within(details).getByRole('button', { name: 'Close track' }));
    await user.click(
      within(screen.getByRole('list', { name: 'Saved tracks' })).getByRole('button', {
        name: /^Replacement trail/u,
      }),
    );
    expect(await screen.findByText('The track could not be opened.')).toBeVisible();

    clear.resolve(undefined);

    await waitFor(async () => {
      await expect(services.database.loadLatestOpenedTrackId()).resolves.toBe(
        closingSummary.id,
      );
    });
    expect(
      within(details).getByRole('heading', { name: 'Closing trail' }),
    ).toBeVisible();
  });

  it('restores the last opened track without overriding the restored camera', async () => {
    const summary = savedTrackSummary('local:restored', 'Restored trail');
    await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
    await services.database.saveLatestOpenedTrackId(summary.id);
    await services.mapCameraRepository.save({
      camera: { longitude: 45.2, latitude: 42.4, zoom: 10, bearing: 0, pitch: 0 },
      terrainMode: 'flat',
    });
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setImportedTrackGeometry = vi.spyOn(mapLayers, 'setImportedTrackGeometry');
    const fakeFacade = new FakeMapFacade();
    const user = userEvent.setup();
    useUiStore.setState({ activeTab: 'tracks' });

    const expectedFitBoundsRequest = {
      bounds: { west: 44, south: 42, east: 44.01, north: 42.01 },
      maxZoom: 15,
      padding: undefined,
      path: {
        from: { longitude: 44, latitude: 42 },
        to: { longitude: 44.01, latitude: 42.01 },
        points: [
          { longitude: 44, latitude: 42, elevationMeters: 1_000 },
          { longitude: 44.01, latitude: 42.01, elevationMeters: 1_120 },
        ],
      },
    };
    renderWorkspaceShell(
      <MapWorkspace
        facade={fakeFacade}
        mapCanvas={(initialCamera) => (
          <div>
            Restored camera {initialCamera.longitude}/{initialCamera.latitude}/
            {initialCamera.zoom}
          </div>
        )}
      />,
    );

    expect(await screen.findByText('Restored camera 45.2/42.4/10')).toBeVisible();
    expect(
      within(
        await screen.findByRole('complementary', { name: 'Track details' }),
      ).getByRole('heading', { name: 'Restored trail' }),
    ).toBeVisible();
    await waitFor(() => {
      expect(setImportedTrackGeometry).toHaveBeenCalled();
    });
    expect(mapInteractionStore.getState().fitBoundsCommand).toBeNull();

    act(() => {
      fakeFacade.setSnapshot({ lifecycle: 'ready' });
    });

    await waitFor(() => {
      expect(mapInteractionStore.getState().fitBoundsCommand).toBeNull();
      expect(fakeFacade.fitBoundsRequests).toEqual([]);
    });

    await user.click(screen.getByRole('button', { name: /^Restored trail/u }));
    await waitFor(() => {
      expect(fakeFacade.fitBoundsRequests).toEqual([expectedFitBoundsRequest]);
    });

    fakeFacade.fitBoundsRequests.splice(0);
    await user.click(screen.getByRole('button', { name: 'Close track' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('complementary', { name: 'Track details' }),
      ).not.toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /^Restored trail/u }));

    await waitFor(() => {
      expect(fakeFacade.fitBoundsRequests).toEqual([expectedFitBoundsRequest]);
    });
  });

  it('imports, saves, closes, reopens, renames, and deletes a local GPX track', async () => {
    const user = userEvent.setup();
    const trackSaved = vi.spyOn(services.userData, 'trackSaved');
    const trackMetadataChanged = vi.spyOn(services.userData, 'trackMetadataChanged');
    const trackDeleted = vi.spyOn(services.userData, 'trackDeleted');
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setImportedTrackHighlight = vi.spyOn(mapLayers, 'setImportedTrackHighlight');
    const setImportedTrackFocus = vi.spyOn(mapLayers, 'setImportedTrackFocus');
    vi.spyOn(services.database, 'loadLocalTrackContent').mockResolvedValue({
      schemaVersion: LOCAL_TRACK_SCHEMA_VERSION,
      trackId: 'local:test-1',
      trackPoints: [
        [
          { coordinate: [44, 42], elevationMeters: 1_000 },
          { coordinate: [44.005, 42.005], elevationMeters: 1_010 },
          { coordinate: [44.008, 42.008] },
          { coordinate: [44.01, 42.01], elevationMeters: 1_110 },
          { coordinate: [44.02, 42.02], elevationMeters: 1_120 },
        ],
      ],
      markers: [],
    });
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 420, 264),
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFileWithGradeBands());
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    const trackNameInput = screen.getByRole('textbox', { name: 'Track name' });
    expect(trackNameInput).toHaveValue('Fixture trail');
    expect(screen.getByText('Fixture track.gpx · GPX')).toBeVisible();
    expect(screen.queryByText('Recorded time')).not.toBeInTheDocument();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    let details = screen.getByRole('complementary', { name: 'Track details' });
    const markerDisclosure = within(details).getByRole('button', { name: 'Markers' });
    expect(markerDisclosure).toHaveAttribute('aria-expanded', 'false');
    await user.click(markerDisclosure);
    expect(within(details).getByText('Imported summit')).toBeVisible();

    await user.click(within(details).getByRole('button', { name: 'Add track marker' }));
    const placement = mapInteractionStore.getState().markerPlacement;
    expect(placement?.target).toMatchObject({ kind: 'track-marker' });
    act(() => {
      completeMarkerPlacement({ longitude: 44.02, latitude: 42.02 }, 'Map marker');
    });
    const markerDialog = await screen.findByRole('dialog', {
      name: 'Create track marker',
    });
    expect(
      within(markerDialog).queryByRole('group', { name: 'Marker color' }),
    ).not.toBeInTheDocument();
    await user.click(within(markerDialog).getByRole('button', { name: 'Create' }));
    expect(await within(details).findByText('Map marker')).toBeVisible();

    const importedMarkerRow = within(details)
      .getByText('Imported summit')
      .closest('li');
    expect(importedMarkerRow).not.toBeNull();
    if (importedMarkerRow === null) return;
    await user.click(within(importedMarkerRow).getByRole('button', { name: 'Rename' }));
    const markerName = within(details).getByRole('textbox', {
      name: 'Marker name',
    });
    await user.clear(markerName);
    await user.type(markerName, 'Renamed summit{Enter}');
    expect(await within(details).findByText('Renamed summit')).toBeVisible();

    const addedMarkerRow = within(details).getByText('Map marker').closest('li');
    expect(addedMarkerRow).not.toBeNull();
    if (addedMarkerRow === null) return;
    await user.click(
      within(addedMarkerRow).getByRole('button', { name: 'Delete Map marker' }),
    );
    await user.click(
      within(addedMarkerRow).getByRole('button', {
        name: 'Confirm deletion of Map marker',
      }),
    );
    await waitFor(() => {
      expect(within(details).queryByText('Map marker')).not.toBeInTheDocument();
    });
    const elevationProfile = within(details).getByRole('img', {
      name: 'Elevation profile from 1,000 to 1,120 metres',
    });
    expect(elevationProfile).toBeVisible();
    await waitFor(() => {
      const highlightedSegments = setImportedTrackHighlight.mock.lastCall?.[0];
      expect(highlightedSegments).not.toBeNull();
      expect(highlightedSegments?.length).toBeGreaterThan(0);
      expect(
        new Set(highlightedSegments?.map((segment) => segment.color)).size,
      ).toBeGreaterThan(1);
    });
    const highlightedSegments = setImportedTrackHighlight.mock.lastCall?.[0];
    if (highlightedSegments === undefined || highlightedSegments === null) {
      throw new Error(
        'Expected the prepared elevation profile to publish grade bands.',
      );
    }
    const highlightCallCount = setImportedTrackHighlight.mock.calls.length;
    const trackFitCommand = mapInteractionStore.getState().fitBoundsCommand;
    expect(trackFitCommand).toMatchObject({
      bounds: { west: 44, south: 42, east: 44.03, north: 42.03 },
    });
    expect(trackFitCommand?.padding).toBeUndefined();
    expect(trackFitCommand?.path).toMatchObject({
      from: { longitude: 44, latitude: 42 },
      to: { longitude: 44.03, latitude: 42.03 },
    });
    const elevationDisclosure = within(details).getByRole('button', {
      name: 'Climbs & Descents',
    });
    expect(elevationDisclosure).toHaveAttribute('aria-expanded', 'false');
    await user.click(elevationDisclosure);
    const climb = within(details).getByRole('button', { name: /^Climb 1/u });
    await user.hover(climb);
    const focusedSegments = setImportedTrackFocus.mock.lastCall?.[0];
    expect(focusedSegments?.length).toBeGreaterThan(0);
    expect(focusedSegments?.[0]?.coordinates[0]).toEqual([44, 42]);
    await user.click(climb);
    expect(climb).toHaveAttribute('aria-pressed', 'true');
    expect(mapInteractionStore.getState().fitBoundsCommand).toMatchObject({
      bounds: { west: 44, south: 42, east: 44.03, north: 42.03 },
      maxZoom: 16,
      path: {
        from: { longitude: 44, latitude: 42 },
        to: { longitude: 44.03, latitude: 42.03 },
      },
    });
    await user.unhover(climb);
    expect(setImportedTrackFocus).toHaveBeenLastCalledWith(null);
    expect(setImportedTrackHighlight).toHaveBeenCalledTimes(highlightCallCount);
    expect(setImportedTrackHighlight.mock.lastCall?.[0]).toEqual(highlightedSegments);
    await user.click(screen.getByRole('tab', { name: 'Satellite' }));
    expect(setImportedTrackHighlight.mock.lastCall?.[0]).toEqual(highlightedSegments);
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    details = screen.getByRole('complementary', { name: 'Track details' });
    const elevationGain = within(details).getByLabelText(
      /^Elevation gain: (?:23[5-9]|24[0-5]) m$/u,
    );
    expect(elevationGain).toBeVisible();
    const elevationGainIcon = elevationGain.querySelector('svg');
    expect(elevationGainIcon).not.toBeNull();
    if (elevationGainIcon !== null) {
      await user.hover(elevationGainIcon);
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Elevation gain');
      await user.unhover(elevationGainIcon);
    }
    expect(
      within(details).queryByLabelText(/^Average speed:/u),
    ).not.toBeInTheDocument();
    expect(within(details).getByText(/\d+ points · 1 segment/u)).toBeVisible();
    const discard = screen.getByRole('button', { name: 'Discard' });
    const save = screen.getByRole('button', { name: 'Save' });
    expect(
      discard.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const leaveEvent = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(leaveEvent)).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Saved tracks' })).getByRole('button', {
          name: /^Fixture trail/u,
        }),
      ).toBeVisible();
    });
    await waitFor(() => {
      expect(trackSaved).toHaveBeenCalledOnce();
    });
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Saved tracks' })).getByLabelText(
        /^Elevation gain: (?:23[5-9]|24[0-5]) m$/u,
      ),
    ).toBeVisible();
    expect(
      within(details).getByRole('heading', { name: 'Fixture trail' }),
    ).toBeVisible();
    expect(
      within(details).getByText(/^Saved \d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}$/u),
    ).toBeVisible();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(
      true,
    );
    // The disclosure opened on the preview stays open for every track.
    expect(within(details).getByRole('button', { name: 'Markers' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const savedMarkerRow = within(details).getByText('Renamed summit').closest('li');
    expect(savedMarkerRow).not.toBeNull();
    if (savedMarkerRow === null) return;
    await user.click(within(savedMarkerRow).getByRole('button', { name: 'Rename' }));
    const savedMarkerName = within(details).getByRole('textbox', {
      name: 'Marker name',
    });
    await user.clear(savedMarkerName);
    await user.type(savedMarkerName, 'Synchronized summit{Enter}');
    expect(await within(details).findByText('Synchronized summit')).toBeVisible();
    await waitFor(() => {
      expect(trackMetadataChanged).toHaveBeenCalledOnce();
    });

    await user.click(within(details).getByRole('button', { name: 'Track actions' }));
    expect(
      await screen.findByRole('menuitem', { name: 'Add to favorites' }),
    ).toBeVisible();
    await user.click(screen.getByRole('menuitem', { name: 'Add to favorites' }));
    await waitFor(() => {
      expect(trackMetadataChanged).toHaveBeenCalledTimes(2);
    });
    await user.click(within(details).getByRole('button', { name: 'Track actions' }));
    expect(
      await screen.findByRole('menuitem', { name: 'Remove from favorites' }),
    ).toBeVisible();
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('textbox', { name: 'Track name' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Use relief elevation')).not.toBeInTheDocument();
    expect(screen.queryByText('Source file')).not.toBeInTheDocument();
    expect(
      within(details).getByRole('img', {
        name: 'Elevation profile from 1,000 to 1,120 metres',
      }),
    ).toBeVisible();

    await user.click(within(details).getByRole('button', { name: 'Track actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const nameInput = await screen.findByRole('textbox', { name: 'Track name' });
    await user.clear(nameInput);
    await user.type(nameInput, 'Rejected trail');
    vi.spyOn(services.database, 'renameLocalTrack').mockRejectedValueOnce(
      new Error('Rename unavailable'),
    );
    await user.click(screen.getByRole('button', { name: 'Confirm rename' }));
    expect(await screen.findByText('The track could not be renamed.')).toBeVisible();
    expect(nameInput).toHaveValue('Rejected trail');
    await user.clear(nameInput);
    await user.type(nameInput, 'Final trail');
    await user.keyboard('{Enter}');
    expect(
      await within(details).findByRole('heading', { name: 'Final trail' }),
    ).toBeVisible();
    await waitFor(() => {
      expect(trackMetadataChanged).toHaveBeenCalledTimes(3);
    });

    await user.click(within(details).getByRole('button', { name: 'Track actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete track' }));
    const detailConfirm = screen.getByRole('button', { name: 'Confirm delete' });
    expect(detailConfirm).toBeVisible();
    if (detailConfirm.parentElement !== null) {
      fireEvent.mouseLeave(detailConfirm.parentElement);
    }
    expect(
      within(details).getByRole('button', { name: 'Track actions' }),
    ).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Close track' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('complementary', { name: 'Track details' }),
      ).not.toBeInTheDocument();
    });
    const savedTracks = screen.getByRole('list', { name: 'Saved tracks' });
    const deleteTrack = within(savedTracks).getByRole('button', {
      name: 'Delete Final trail',
    });
    const savedRow = deleteTrack.closest('li');
    expect(savedRow).not.toBeNull();
    if (savedRow !== null) await user.hover(savedRow);
    const deleteLocalTrack = vi.spyOn(services.database, 'deleteLocalTrack');
    fireEvent.click(deleteTrack);
    expect(deleteLocalTrack).not.toHaveBeenCalled();
    expect(
      within(savedTracks).getByRole('button', {
        name: 'Confirm deletion of Final trail',
      }),
    ).toBeVisible();

    if (savedRow !== null) fireEvent.mouseLeave(savedRow);
    expect(
      within(savedTracks).getByRole('button', { name: 'Delete Final trail' }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(savedTracks).getByRole('button', { name: 'Delete Final trail' }),
    );
    fireEvent.keyDown(
      within(savedTracks).getByRole('button', {
        name: 'Confirm deletion of Final trail',
      }),
      { key: 'Escape' },
    );
    expect(
      within(savedTracks).getByRole('button', { name: 'Delete Final trail' }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(savedTracks).getByRole('button', { name: 'Delete Final trail' }),
    );
    fireEvent.click(document.body);
    expect(
      within(savedTracks).getByRole('button', { name: 'Delete Final trail' }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(savedTracks).getByRole('button', { name: 'Delete Final trail' }),
    );
    fireEvent.click(
      within(savedTracks).getByRole('button', {
        name: 'Confirm deletion of Final trail',
      }),
    );
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Saved tracks' })).queryByRole(
          'button',
          { name: /^Final trail/u },
        ),
      ).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(trackDeleted).toHaveBeenCalledOnce();
    });
  }, 30_000);
});
