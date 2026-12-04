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
  SAVED_MARKER_SCHEMA_VERSION,
  MapWorkspace,
  mapInteractionStore,
  requestWeatherForecast,
  useUiStore,
  FakeMapFacade,
  createTestServices,
  services,
  setServices,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  savedTrackSummary,
  savedTrackContent,
  testViewport,
  catalogGatewayReturning,
  syntheticSatelliteScene,
  gpxFile,
  deferred,
  mockViewportWidth,
  type ElevationCoordinate,
  type ElevationProvider,
  type ElevationSample,
  type ElevationSamplingProgressListener,
  type TrailRouter,
  type TrailRouteResult,
} from '@test/helpers/workspaceShellTestSupport';
import { PlaceSearchFailure } from '@/application/ports/PlaceSearchGateway';

describe('WorkspaceShell', () => {
  setupWorkspaceShellTest();
  it('opens smartphone tools over the mounted map without persisting navigation state', async () => {
    mockViewportWidth(899);
    const user = userEvent.setup();
    const saveUiPreferences = vi.spyOn(services.database, 'saveUiPreferences');
    const { container } = renderWorkspaceShell();
    const map = screen.getByLabelText('Fake map');
    const openWorkspace = screen.getByRole('button', { name: 'Open workspace' });

    expect(openWorkspace).toHaveAttribute('aria-controls', 'mobile-workspace');
    expect(openWorkspace).toHaveAttribute('aria-expanded', 'false');
    expect(map).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Satellite imagery', level: 1 }),
    ).not.toBeInTheDocument();

    await user.click(openWorkspace);

    expect(openWorkspace).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('heading', { name: 'Satellite imagery', level: 1 }),
    ).toBeVisible();
    expect(
      screen
        .getByRole('button', { name: 'Show map' })
        .querySelector('[data-testid="ChevronLeftOutlinedIcon"]'),
    ).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show map' }));

    expect(screen.getByLabelText('Fake map')).toBe(map);
    expect(useUiStore.getState().navigationCollapsed).toBe(false);
    expect(saveUiPreferences).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
    expect(container.querySelector('#mobile-workspace')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
  });
  it('keeps Weather active through the smartphone map-selection round trip', async () => {
    mockViewportWidth(899);
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(screen.getByRole('tab', { name: 'Weather' }));
    await user.click(screen.getByRole('button', { name: 'Select forecast point' }));
    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'weather',
      mobileWorkspaceOpen: false,
    });
    expect(screen.getByLabelText('Fake map')).toBeVisible();
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(true);

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Open workspace' }));

    expect(screen.getByRole('heading', { name: 'Weather', level: 1 })).toBeVisible();
    const location = await screen.findByRole('button', {
      name: 'Center map on forecast location',
    });
    expect(within(location).getByText('41.71510, 44.82710')).toBeVisible();
    expect(within(location).getByText('1,234 m')).toBeVisible();
  });
  it('returns smartphone marker selection to the map', async () => {
    await services.database.saveSavedMarker({
      schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
      id: 'mobile-marker',
      name: 'Mobile marker',
      normalizedName: 'mobile marker',
      coordinate: [44.9, 41.8],
      elevationMeters: null,
      iconKey: 'place',
      colorKey: 'blue',
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
    });
    useUiStore.setState({ activeTab: 'markers' });
    mockViewportWidth(899);
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    expect(screen.getByRole('heading', { name: 'Markers', level: 1 })).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Marker weather settings. Forecast days: Sat, Sun',
      }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'New marker' })).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Sort markers. Current: Newest' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show map' })).toBeVisible();
    await user.click(await screen.findByRole('button', { name: /^Mobile marker/ }));

    expect(mapInteractionStore.getState().navigationCommand?.target).toEqual({
      longitude: 44.9,
      latitude: 41.8,
    });
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(false);
    expect(container.querySelector('#mobile-workspace')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
  });

  it('returns smartphone track imports to a collapsible map disclosure', async () => {
    mockViewportWidth(899);
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm');
    const { container } = renderWorkspaceShell();
    const map = screen.getByLabelText('Fake map');

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    expect(getComputedStyle(screen.getByRole('navigation')).borderRadius).toBe('0px');
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;
    await user.upload(input, gpxFile());

    const disclosure = await screen.findByRole('button', {
      name: 'Expand unsaved track details',
    });
    expect(screen.getByRole('textbox', { name: 'Track name' })).toHaveValue(
      'Fixture trail',
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(disclosure).getByLabelText('Distance: 1.4 km')).toBeVisible();
    expect(within(disclosure).getByLabelText('Elevation gain: 120 m')).toBeVisible();
    expect(within(disclosure).getByLabelText('Elevation loss: 0 m')).toBeVisible();
    expect(within(disclosure).getByTestId('compact-elevation-profile')).toBeVisible();
    expect(screen.getByLabelText('Fake map')).toBe(map);
    expect(
      screen.queryByRole('complementary', { name: 'Track details' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'New track' }),
    ).not.toBeInTheDocument();

    await user.click(disclosure);

    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    const collapse = within(details).getByRole('button', {
      name: 'Collapse track details',
    });
    const close = within(details).getByRole('button', { name: 'Close track' });
    expect(collapse).toBeVisible();
    expect(close).toBeVisible();

    await user.click(collapse);

    expect(confirm).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('complementary', { name: 'Track details' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Expand unsaved track details' }),
    ).toBeVisible();
    expect(screen.getByLabelText('Fake map')).toBe(map);

    await user.click(
      screen.getByRole('button', { name: 'Expand unsaved track details' }),
    );
    confirm.mockReturnValueOnce(false);
    await user.click(screen.getByRole('button', { name: 'Close track' }));
    expect(confirm).toHaveBeenCalledWith('Discard this unsaved track?');
    expect(screen.getByRole('complementary', { name: 'Track details' })).toBeVisible();

    confirm.mockReturnValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Close track' }));
    expect(
      screen.queryByRole('complementary', { name: 'Track details' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Expand unsaved track details' }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Fake map')).toBe(map);
  });

  it('saves a named preview from the smartphone disclosure', async () => {
    mockViewportWidth(899);
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;
    await user.upload(input, gpxFile());

    // Elevation preparation and name lookup re-render the preview; editing during them
    // raced the typed text on slow CI runners, so edit the settled preview.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
      expect(
        screen.queryByLabelText('Looking up representative places'),
      ).not.toBeInTheDocument();
    });
    const nameInput = screen.getByRole('textbox', { name: 'Track name' });
    await user.clear(nameInput);
    await user.type(nameInput, 'Mobile trail');
    expect(nameInput).toHaveValue('Mobile trail');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => {
      await expect(services.database.listLocalTracks()).resolves.toEqual([
        expect.objectContaining({ name: 'Mobile trail' }),
      ]);
    });
    await waitFor(() => {
      expect(
        screen.queryByRole('textbox', { name: 'Track name' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    });
    const disclosure = screen.getByRole('button', {
      name: 'Expand track details',
    });
    expect(within(disclosure).getByLabelText('Distance: 1.4 km')).toBeVisible();
  });

  it('explains a missing generated name caused by a rate-limited landmark lookup', async () => {
    const places = services.trackNamingPlaces;
    expect(places).not.toBeNull();
    if (places === null) return;
    vi.spyOn(places, 'nearby').mockRejectedValue(
      new PlaceSearchFailure('rate-limited', 'Rate limited.'),
    );
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;
    await user.upload(input, gpxFile('Rate limited.gpx'));

    expect(
      await screen.findByText(
        /No generated name is available\. Saving is unaffected\. Nearby landmark lookup was rate-limited by the provider \(HTTP 429\)/u,
      ),
    ).toBeVisible();
  });

  it('opens active saved track details from the smartphone track list', async () => {
    const summary = savedTrackSummary('local:mobile-active', 'Mobile active trail');
    await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
    await services.database.saveLatestOpenedTrackId(summary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    mockViewportWidth(899);
    const user = userEvent.setup();
    const loadLocalTrackContent = vi.spyOn(services.database, 'loadLocalTrackContent');
    renderWorkspaceShell();

    await screen.findByRole('button', { name: 'Expand track details' });
    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    loadLocalTrackContent.mockClear();
    await user.click(
      within(screen.getByRole('list', { name: 'Saved tracks' })).getByRole('button', {
        name: /^Mobile active trail/u,
      }),
    );

    const details = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    expect(
      within(details).getByRole('heading', { name: 'Mobile active trail' }),
    ).toBeVisible();
    expect(loadLocalTrackContent).not.toHaveBeenCalled();
  });

  it('keeps the smartphone editor open after saving a preview from it', async () => {
    mockViewportWidth(899);
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;
    await user.upload(input, gpxFile());
    await user.click(
      await screen.findByRole('button', { name: 'Expand unsaved track details' }),
    );
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    const save = within(details).getByRole('button', { name: 'Save' });
    await waitFor(() => {
      expect(save).toBeEnabled();
    });

    await user.click(save);

    await waitFor(() => {
      expect(
        within(
          screen.getByRole('complementary', { name: 'Track details' }),
        ).queryByRole('button', { name: 'Save' }),
      ).not.toBeInTheDocument();
    });
    await expect(services.database.listLocalTracks()).resolves.toHaveLength(1);
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(true);
    expect(screen.getByRole('complementary', { name: 'Track details' })).toBeVisible();
  });

  it('returns smartphone saved-track selection and track-marker placement to the map', async () => {
    const first = savedTrackSummary('local:mobile-first', 'Mobile first trail');
    const second = savedTrackSummary('local:mobile-second', 'Mobile second trail');
    await services.database.saveLocalTrack(first, savedTrackContent(first.id));
    await services.database.saveLocalTrack(second, savedTrackContent(second.id));
    useUiStore.setState({ activeTab: 'tracks' });
    mockViewportWidth(899);
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(
      await within(screen.getByRole('list', { name: 'Saved tracks' })).findByRole(
        'button',
        { name: /^Mobile second trail/u },
      ),
    );

    const disclosure = await screen.findByRole('button', {
      name: 'Expand track details',
    });
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(false);
    expect(
      screen.queryByRole('complementary', { name: 'Track details' }),
    ).not.toBeInTheDocument();

    await user.click(disclosure);
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await user.click(within(details).getByRole('button', { name: 'Add track marker' }));

    expect(mapInteractionStore.getState().markerPlacement?.target).toEqual({
      kind: 'track-marker',
      trackId: second.id,
    });
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(false);
    expect(screen.getByRole('button', { name: 'Expand track details' })).toBeVisible();
  });

  it('keeps the smartphone track list open when leaving multi-track mode', async () => {
    const summary = savedTrackSummary('local:mobile-multi', 'Mobile multi trail');
    await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
    await services.database.saveLatestOpenedTrackId(summary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    mockViewportWidth(899);
    const user = userEvent.setup();
    renderWorkspaceShell();

    await screen.findByRole('button', { name: 'Expand track details' });
    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    const multiTrack = screen.getByRole('button', { name: 'Select multiple tracks' });
    await user.click(multiTrack);
    await waitFor(() => {
      expect(multiTrack).toHaveAttribute('aria-pressed', 'true');
    });
    await user.click(multiTrack);
    await waitFor(() => {
      expect(multiTrack).toHaveAttribute('aria-pressed', 'false');
    });
    await act(async () => {
      const frame = deferred<number>();
      window.requestAnimationFrame(frame.resolve);
      await frame.promise;
    });

    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(true);
    expect(screen.getByRole('list', { name: 'Saved tracks' })).toBeVisible();
  });

  it('keeps smartphone map-search tracks on the map unless loading fails', async () => {
    const alpha = savedTrackSummary('local:mobile-search-alpha', 'Mobile search alpha');
    const beta = savedTrackSummary('local:mobile-search-beta', 'Mobile search beta');
    await services.database.saveLocalTrack(alpha, savedTrackContent(alpha.id));
    await services.database.saveLocalTrack(beta, savedTrackContent(beta.id));
    mockViewportWidth(899);
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.type(
      screen.getByRole('textbox', { name: 'Search places or coordinates' }),
      'mobile search{Enter}',
    );
    const results = await screen.findByRole('list', {
      name: 'Local track search results',
    });
    await user.click(
      within(results).getByRole('button', { name: /^Mobile search alpha/u }),
    );

    expect(
      await screen.findByRole('button', { name: 'Expand track details' }),
    ).toBeVisible();
    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'tracks',
      mobileWorkspaceOpen: false,
    });

    vi.spyOn(services.database, 'loadLocalTrackContent').mockRejectedValueOnce(
      new Error('Synthetic track load failure.'),
    );
    await user.click(
      within(results).getByRole('button', { name: /^Mobile search beta/u }),
    );

    expect(await screen.findByText('The track could not be opened.')).toBeVisible();
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(true);
  });

  it('shows mobile track preparation in the collapsed disclosure until metrics are ready', async () => {
    mockViewportWidth(899);
    const provider = services.elevationProvider;
    expect(provider).not.toBeNull();
    if (provider === null) return;
    const pending = deferred<readonly ElevationSample[]>();
    vi.spyOn(provider, 'sampleMany').mockImplementation(() => pending.promise);
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFile('Preparing.gpx'));

    const disclosure = await screen.findByRole('button', {
      name: 'Expand unsaved track details',
    });
    const status = within(disclosure).getByRole('status');
    expect(within(status).getByText('Preparing elevation…')).toBeVisible();
    expect(within(status).getByRole('progressbar')).toBeVisible();

    act(() => {
      pending.resolve([{ status: 'unavailable' }, { status: 'unavailable' }]);
    });

    await waitFor(() => {
      expect(within(disclosure).getByLabelText('Distance: 1.4 km')).toBeVisible();
    });
    expect(within(disclosure).getByLabelText('Elevation gain: 120 m')).toBeVisible();
    expect(within(disclosure).queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows route instructions and progress in the smartphone disclosure', async () => {
    mockViewportWidth(899);
    const A: [number, number] = [44.64, 42.66];
    const B: [number, number] = [44.65, 42.67];
    const C: [number, number] = [44.66, 42.68];
    const secondRoute = deferred<TrailRouteResult>();
    const secondElevation = deferred<readonly ElevationSample[]>();
    const secondElevationState: {
      coordinates: readonly ElevationCoordinate[];
      reportProgress: ElevationSamplingProgressListener | undefined;
    } = {
      coordinates: [],
      reportProgress: undefined,
    };
    const route = vi
      .fn<TrailRouter['route']>()
      .mockResolvedValueOnce({
        status: 'ready',
        legs: [
          {
            geometry: { type: 'LineString', coordinates: [A, B] },
            networkDistanceMeters: 1_200,
            snappedStart: A,
            snappedDestination: B,
          },
        ],
        loadedTileCount: 1,
        graphNodeCount: 2,
        graphEdgeCount: 1,
        expandedAreaRetryUsed: false,
      })
      .mockImplementationOnce(() => secondRoute.promise);
    const trailRouter: TrailRouter = { route, dispose: vi.fn() };
    const sampleMany = vi
      .fn<ElevationProvider['sampleMany']>()
      .mockImplementationOnce((coordinates) =>
        Promise.resolve(
          coordinates.map((_, index) => ({
            status: 'available' as const,
            meters: 1_000 + index * 100,
          })),
        ),
      )
      .mockImplementationOnce((coordinates, _signal, onProgress) => {
        secondElevationState.coordinates = coordinates;
        secondElevationState.reportProgress = onProgress;
        return secondElevation.promise;
      });
    const elevationProvider: ElevationProvider = {
      sample: vi.fn().mockResolvedValue({ status: 'unavailable' }),
      sampleMany,
    };
    setServices({
      ...createTestServices({ trailRouter }),
      elevationProvider,
    });
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));

    const disclosure = await screen.findByRole('button', {
      name: 'Expand track details',
    });
    expect(
      within(disclosure).getByText(
        'Click the map to choose the route start and destination.',
      ),
    ).toBeVisible();
    expect(within(disclosure).queryByLabelText(/^Distance:/u)).not.toBeInTheDocument();
    expect(
      within(disclosure).queryByTestId('compact-elevation-profile'),
    ).not.toBeInTheDocument();

    act(() => {
      facade.emitPlanningClick({ longitude: A[0], latitude: A[1] });
    });
    expect(
      within(disclosure).getByText(
        'Click the map to choose the route start and destination.',
      ),
    ).toBeVisible();
    expect(within(disclosure).queryByLabelText(/^Distance:/u)).not.toBeInTheDocument();
    expect(
      within(disclosure).queryByTestId('compact-elevation-profile'),
    ).not.toBeInTheDocument();

    act(() => {
      facade.emitPlanningClick({ longitude: B[0], latitude: B[1] });
    });
    await waitFor(() => {
      expect(within(disclosure).getByLabelText(/^Distance:/u)).toBeVisible();
      expect(within(disclosure).getByTestId('compact-elevation-profile')).toBeVisible();
    });
    const firstDistance = within(disclosure)
      .getByLabelText(/^Distance:/u)
      .getAttribute('aria-label');
    expect(firstDistance).not.toBeNull();
    if (firstDistance === null) return;

    act(() => {
      facade.emitPlanningClick({ longitude: C[0], latitude: C[1] });
    });
    await waitFor(() => {
      expect(route).toHaveBeenCalledTimes(2);
    });
    const reportRouteProgress = route.mock.calls[1]?.[2];
    act(() => {
      reportRouteProgress?.({
        phase: 'loading-tiles',
        attempt: 1,
        loadedTileCount: 8,
        totalTileCount: 16,
        graphProgress: 0,
      });
    });
    const routeProgress = await within(disclosure).findByRole('progressbar', {
      name: 'Loading route tiles… 8/16',
    });
    expect(routeProgress).toHaveAttribute('aria-valuenow', '50');
    expect(within(disclosure).queryByLabelText(firstDistance)).not.toBeInTheDocument();
    expect(
      within(disclosure).queryByTestId('compact-elevation-profile'),
    ).not.toBeInTheDocument();

    act(() => {
      secondRoute.resolve({
        status: 'ready',
        legs: [
          {
            geometry: { type: 'LineString', coordinates: [B, C] },
            networkDistanceMeters: 1_200,
            snappedStart: B,
            snappedDestination: C,
          },
        ],
        loadedTileCount: 1,
        graphNodeCount: 2,
        graphEdgeCount: 1,
        expandedAreaRetryUsed: false,
      });
    });
    await waitFor(() => {
      expect(sampleMany).toHaveBeenCalledTimes(2);
      expect(secondElevationState.reportProgress).toBeDefined();
    });
    const elevationProgressReporter = secondElevationState.reportProgress;
    if (elevationProgressReporter === undefined)
      throw new Error('Expected elevation progress.');
    act(() => {
      elevationProgressReporter({
        completedSamples: 1,
        totalSamples: 2,
        indices: [],
        samples: [],
      });
    });
    const elevationProgress = await within(disclosure).findByRole('progressbar', {
      name: 'Loading elevation: 50%',
    });
    expect(elevationProgress).toHaveAttribute('aria-valuenow', '50');
    expect(within(disclosure).queryByLabelText(firstDistance)).not.toBeInTheDocument();
    expect(
      within(disclosure).queryByTestId('compact-elevation-profile'),
    ).not.toBeInTheDocument();

    act(() => {
      secondElevation.resolve(
        secondElevationState.coordinates.map((_, index) => ({
          status: 'available' as const,
          meters: 1_000 + index * 100,
        })),
      );
    });
    await waitFor(() => {
      expect(within(disclosure).queryByRole('progressbar')).not.toBeInTheDocument();
      expect(within(disclosure).getByLabelText(/^Distance:/u)).toBeVisible();
      expect(within(disclosure).getByTestId('compact-elevation-profile')).toBeVisible();
    });
  });

  it('overlays track details below 1900px and keeps them adjacent at 1900px and 1920px', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockViewportWidth(1899);
    let user = userEvent.setup();
    let rendered = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    let input =
      rendered.container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;
    await user.upload(input, gpxFile('Overlay track.gpx'));

    const overlayDetails = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    expect(
      within(overlayDetails).getByRole('button', { name: 'Back to tracks' }),
    ).toBeVisible();
    expect(screen.getByRole('navigation')).toBeVisible();
    expect(
      screen.queryByRole('complementary', { name: 'Tracks tools' }),
    ).not.toBeInTheDocument();
    await user.click(
      within(overlayDetails).getByRole('button', { name: 'Back to tracks' }),
    );
    expect(confirm).toHaveBeenCalledWith('Discard this unsaved track?');
    expect(screen.getByRole('region', { name: 'Import track file' })).toBeVisible();
    rendered.unmount();

    for (const width of [1900, 1920]) {
      mockViewportWidth(width);
      window.history.replaceState(null, '', '/#satellite');
      useUiStore.setState({ activeTab: 'satellite' });
      user = userEvent.setup();
      rendered = renderWorkspaceShell();
      await user.click(screen.getByRole('tab', { name: 'Tracks' }));
      input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]');
      expect(input).not.toBeNull();
      if (input === null) return;
      await user.upload(input, gpxFile(`Adjacent ${String(width)}.gpx`));
      const adjacentDetails = await screen.findByRole('complementary', {
        name: 'Track details',
      });
      expect(
        within(adjacentDetails).getByRole('button', { name: 'Close track' }),
      ).toBeVisible();
      expect(screen.getByRole('complementary', { name: 'Tracks tools' })).toBeVisible();
      if (width === 1900) {
        await user.click(
          screen.getByRole('button', {
            name: 'Hide navigation from Trail Planner logo',
          }),
        );
        expect(adjacentDetails).not.toBeVisible();
        expect(
          screen.queryByRole('heading', { name: 'New track' }),
        ).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Show navigation' }));
        expect(adjacentDetails).toBeVisible();
      }
      await user.click(
        within(adjacentDetails).getByRole('button', { name: 'Close track' }),
      );
      rendered.unmount();
    }
  });

  it('overlays imagery results below 1900px and keeps them adjacent at 1900px', async () => {
    services.database.close();
    await services.database.delete();
    setServices(
      createTestServices({
        satelliteCatalogGateway: catalogGatewayReturning({
          totalMatched: 1,
          scenes: [
            syntheticSatelliteScene('responsive-scene', '2026-07-12T10:12:00.000Z'),
          ],
        }),
      }),
    );
    services.mapViewport.update(testViewport);
    mockViewportWidth(1899);
    let user = userEvent.setup();
    let rendered = renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Search images' }));
    const overlayResults = await screen.findByRole('complementary', {
      name: 'Sentinel imagery results',
    });
    expect(
      within(overlayResults).getByRole('button', {
        name: 'Back to satellite search',
      }),
    ).toBeVisible();
    expect(screen.getByRole('navigation')).toBeVisible();
    expect(
      screen.queryByRole('complementary', { name: 'Satellite imagery tools' }),
    ).not.toBeInTheDocument();
    await user.click(
      within(overlayResults).getByRole('button', {
        name: 'Back to satellite search',
      }),
    );
    expect(screen.getByRole('button', { name: 'Search images' })).toBeVisible();
    rendered.unmount();

    mockViewportWidth(1900);
    user = userEvent.setup();
    rendered = renderWorkspaceShell();
    await user.click(screen.getByRole('button', { name: 'Search images' }));
    const adjacentResults = await screen.findByRole('complementary', {
      name: 'Sentinel imagery results',
    });
    expect(
      within(adjacentResults).getByRole('button', {
        name: 'Close imagery results',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('complementary', { name: 'Satellite imagery tools' }),
    ).toBeVisible();
    await user.click(
      within(adjacentResults).getByRole('button', {
        name: 'Apply Jul 12, 2026 imagery',
      }),
    );
    expect(adjacentResults).toBeVisible();
    expect(
      screen.getByRole('complementary', { name: 'Satellite imagery tools' }),
    ).toBeVisible();
    rendered.unmount();
  });

  it('returns smartphone satellite scene selection to the map', async () => {
    services.database.close();
    await services.database.delete();
    setServices(
      createTestServices({
        satelliteCatalogGateway: catalogGatewayReturning({
          totalMatched: 1,
          scenes: [syntheticSatelliteScene('mobile-scene', '2026-07-09T10:12:00.000Z')],
        }),
      }),
    );
    services.mapViewport.update(testViewport);
    mockViewportWidth(899);
    const user = userEvent.setup();
    renderWorkspaceShell();
    const map = screen.getByLabelText('Fake map');

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(screen.getByRole('button', { name: 'Search images' }));
    await user.click(
      await screen.findByRole('button', { name: 'Apply Jul 9, 2026 imagery' }),
    );

    expect(screen.getByLabelText('Fake map')).toBe(map);
    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(false);
    expect(screen.getByRole('button', { name: 'Open workspace' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(
      screen.queryByRole('complementary', { name: 'Sentinel imagery results' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    expect(
      screen.getByRole('complementary', { name: 'Sentinel imagery results' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Search images' }),
    ).not.toBeInTheDocument();
  });
});
