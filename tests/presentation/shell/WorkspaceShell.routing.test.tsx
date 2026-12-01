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
  MapWorkspace,
  useUiStore,
  FakeMapFacade,
  createTestServices,
  services,
  setServices,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  savedTrackSummary,
  savedTrackContent,
  gpxFile,
  gpxFileWithCompanionRoute,
  deferred,
  type ElevationCoordinate,
  type ElevationProvider,
  type ElevationSample,
  type TrailRouter,
  type TrailRouteResult,
} from '@test/helpers/workspaceShellTestSupport';

import type { PlaceSearchResult } from '@/application/ports/PlaceSearchGateway';
import type { TrailRouteSearchTrace } from '@/application/ports/TrailRouter';
import type { TrackNamingPlaces } from '@/application/tracks/suggestTrackName';

/** The Points list's insertion row owns the mode of new points while planning. */
function newPointsMode(name: 'Line' | 'Routes'): HTMLElement {
  return within(screen.getByRole('group', { name: 'New points mode' })).getByRole(
    'button',
    { name },
  );
}

describe('WorkspaceShell', () => {
  setupWorkspaceShellTest();

  it('plans routed and direct track segments through the workspace', async () => {
    const routePending = deferred<TrailRouteResult>();
    const route = vi.fn<TrailRouter['route']>(() => routePending.promise);
    const trailRouter: TrailRouter = {
      route,
      dispose: vi.fn(),
    };
    setServices(createTestServices({ trailRouter }));
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    const A = [44.64, 42.66] as const;
    const B = [44.65, 42.67] as const;
    const C = [44.66, 42.68] as const;
    const snappedA = [44.6405, 42.6605] as const;
    const routedMiddle = [44.645, 42.665] as const;
    const snappedB = [44.6495, 42.6695] as const;
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const tracksHeading = screen.getByRole('heading', { name: 'Tracks' });
    const planRouteButton = screen.getByRole('button', { name: 'Plan route' });
    expect(planRouteButton.parentElement?.parentElement).toBe(
      tracksHeading.parentElement?.parentElement,
    );
    await user.click(planRouteButton);
    const emptyDetails = screen.getByText(
      'Add at least two route points to see track details.',
    );
    // Two stat rows are reserved, so the stats arriving with elevation move nothing.
    expect(emptyDetails.parentElement).toHaveStyle({ minHeight: '60px' });
    const emptyElevation = screen.getByText(
      'Add at least two route points to see the elevation profile.',
    );
    expect(emptyElevation.parentElement).toHaveStyle({ height: '264px' });
    expect(screen.getByRole('heading', { name: 'Elevation profile' })).toBeVisible();

    act(() => {
      facade.emitPlanningClick({ longitude: A[0], latitude: A[1] });
    });
    expect(
      await screen.findByText('Click the map to choose the next point.'),
    ).toBeVisible();
    act(() => {
      facade.emitPlanningClick({ longitude: B[0], latitude: B[1] });
    });
    expect(await screen.findByText('Loading route tiles…')).toBeVisible();
    expect(route).toHaveBeenCalledWith(
      { waypoints: [A, B], includeSearchTrace: false },
      expect.any(AbortSignal),
      expect.any(Function),
    );
    const reportProgress = route.mock.calls[0]?.[2];
    act(() => {
      reportProgress?.({
        phase: 'loading-tiles',
        attempt: 1,
        loadedTileCount: 8,
        totalTileCount: 16,
        graphProgress: 0,
      });
    });
    expect(await screen.findByText('Loading route tiles… 8/16')).toBeVisible();
    act(() => {
      reportProgress?.({
        phase: 'building-graph',
        attempt: 1,
        loadedTileCount: 16,
        totalTileCount: 16,
        graphProgress: 0.6,
      });
    });
    expect(await screen.findByText('Building route graph… 60%')).toBeVisible();
    act(() => {
      reportProgress?.({
        phase: 'loading-terrain',
        attempt: 1,
        loadedTileCount: 16,
        totalTileCount: 16,
        graphProgress: 1,
      });
    });
    expect(await screen.findByText('Loading route terrain…')).toBeVisible();
    act(() => {
      reportProgress?.({
        phase: 'searching-route',
        attempt: 1,
        loadedTileCount: 16,
        totalTileCount: 16,
        graphProgress: 1,
      });
    });
    expect(await screen.findByText('Searching for a route…')).toBeVisible();

    routePending.resolve({
      status: 'ready',
      legs: [
        {
          geometry: {
            type: 'LineString',
            coordinates: [
              [snappedA[0], snappedA[1]],
              [routedMiddle[0], routedMiddle[1]],
              [snappedB[0], snappedB[1]],
            ],
          },
          networkDistanceMeters: 1_200,
          snappedStart: snappedA,
          snappedDestination: snappedB,
        },
      ],
      loadedTileCount: 9,
      graphNodeCount: 100,
      graphEdgeCount: 120,
      expandedAreaRetryUsed: false,
    });
    await waitFor(() => {
      expect(newPointsMode('Line')).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });
    await user.click(newPointsMode('Line'));
    act(() => {
      facade.emitPlanningClick({ longitude: C[0], latitude: C[1] });
    });
    await waitFor(() => {
      expect(route).toHaveBeenCalledOnce();
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(newPointsMode('Line')).toHaveAttribute('aria-pressed', 'true');
    });
    act(() => {
      facade.emitPlanningClick({ longitude: C[0], latitude: C[1] });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => {
      await expect(services.database.listLocalTracks()).resolves.toHaveLength(1);
    });
    const [summary] = await services.database.listLocalTracks();
    if (summary === undefined) throw new Error('Expected one saved planned route.');
    expect(summary.geometryKind).toBe('route');
    const content = await services.database.loadLocalTrackContent(summary.id);
    expect(content.trackPoints[0]?.map((point) => point.coordinate)).toEqual([
      A,
      snappedA,
      routedMiddle,
      snappedB,
      B,
      C,
    ]);
    expect(route).toHaveBeenCalledOnce();
  }, 30_000);

  it('keeps failed route geometry editable and confirms discard', async () => {
    const route = vi.fn<TrailRouter['route']>().mockResolvedValue({
      status: 'failed',
      reason: 'no-route',
    });
    const trailRouter: TrailRouter = {
      route,
      dispose: vi.fn(),
    };
    setServices(createTestServices({ trailRouter }));
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    expect(
      await screen.findByText(
        'No connected route was found. Add a closer point or use Line for this segment.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    await user.click(newPointsMode('Line'));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(
      await screen.findByText('Click the map to choose the route start.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(newPointsMode('Line')).toHaveAttribute('aria-pressed', 'true');

    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    const confirmDiscard = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(confirmDiscard).toHaveBeenCalledWith('Discard this unsaved track?');
    expect(screen.getByRole('heading', { name: 'New track' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('heading', { name: 'New track' }),
      ).not.toBeInTheDocument();
    });
  }, 30_000);

  it('plans a direct multi-point route, enriches elevation, and saves local GPX content', async () => {
    const route = vi
      .fn()
      .mockRejectedValue(new Error('Line mode must not invoke routing.'));
    const trailRouter: TrailRouter = {
      route,
      dispose: vi.fn(),
    };
    const elevationProvider: ElevationProvider = {
      sample: vi.fn().mockResolvedValue({ status: 'available', meters: 1_000 }),
      sampleMany: vi.fn((coordinates: readonly ElevationCoordinate[]) =>
        Promise.resolve(
          coordinates.map((_, index) => ({
            status: 'available' as const,
            meters: 1_000 + index,
          })),
        ),
      ),
    };
    const baseServices = createTestServices({ trailRouter });
    setServices({ ...baseServices, elevationProvider });
    const existingSummary = savedTrackSummary('local:existing', 'Existing trail');
    await services.database.saveLocalTrack(
      existingSummary,
      savedTrackContent(existingSummary.id),
    );
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    await user.click(newPointsMode('Line'));

    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    expect(
      await screen.findByText('Click the map to choose the next point.'),
    ).toBeVisible();
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });
    const elevationProfile = await screen.findByRole('img', {
      name: /Elevation profile from [\d,]+ to [\d,]+ metres/u,
    });
    expect(elevationProfile).toBeVisible();
    expect(elevationProfile).toHaveStyle({ height: '264px' });
    expect(
      screen.getByRole('heading', {
        name: /^Elevation profile \([\d,]+ – [\d,]+ m\)$/u,
      }),
    ).toBeVisible();
    expect(elevationProfile.querySelectorAll('.recharts-cartesian-axis')).toHaveLength(
      2,
    );
    expect(elevationProfile.querySelector('.recharts-cartesian-grid')).not.toBeNull();
    expect(elevationProfile.querySelector('.recharts-tooltip-wrapper')).not.toBeNull();
    const nameInput = screen.getByRole('textbox', { name: 'Track name' });
    await user.clear(nameInput);
    await user.type(nameInput, 'Planned ridge');
    const savePending = deferred<undefined>();
    const saveLocalTrack = services.database.saveLocalTrack.bind(services.database);
    vi.spyOn(services.database, 'saveLocalTrack').mockImplementation(
      async (summary, content) => {
        await savePending.promise;
        await saveLocalTrack(summary, content);
      },
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saving route…')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Track name' })).toBeDisabled();
    const confirmDiscard = vi.spyOn(window, 'confirm');
    await user.click(screen.getByRole('button', { name: 'Close track' }));
    await user.click(screen.getByRole('button', { name: /^Existing trail/ }));
    expect(confirmDiscard).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'New track' })).toBeVisible();
    expect(screen.getByText('Saving route…')).toBeVisible();
    await waitFor(() => {
      expect(facade.interactionModes.at(-1)).toBe('default');
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.66, latitude: 42.68 });
    });
    savePending.resolve(undefined);

    await waitFor(async () => {
      await expect(services.database.listLocalTracks()).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Planned ridge',
            sourceFilename: 'Planned ridge.gpx',
            sourceFormat: 'gpx',
            geometryKind: 'route',
          }),
        ]),
      );
    });
    const summary = (await services.database.listLocalTracks()).find(
      (candidate) => candidate.name === 'Planned ridge',
    );
    if (summary === undefined) throw new Error('Expected saved planned route.');
    const content = await services.database.loadLocalTrackContent(summary.id);
    expect(content.trackPoints[0]).toHaveLength(2);
    expect(
      content.trackPoints[0]?.every((point) => point.elevationMeters !== undefined),
    ).toBe(true);
    expect(route).not.toHaveBeenCalled();
  }, 30_000);

  it('suggests a place name for a route plan again after each route edit', async () => {
    const trailRouter: TrailRouter = {
      route: vi.fn().mockRejectedValue(new Error('Line mode must not invoke routing.')),
      dispose: vi.fn(),
    };
    const elevationProvider: ElevationProvider = {
      sample: vi.fn().mockResolvedValue({ status: 'available', meters: 1_000 }),
      sampleMany: vi.fn((coordinates: readonly ElevationCoordinate[]) =>
        Promise.resolve(
          coordinates.map(() => ({ status: 'available' as const, meters: 1_000 })),
        ),
      ),
    };
    const villages = (
      [
        ['Alpha', 44.64, 42.66],
        ['Beta', 44.65, 42.67],
        ['Gamma', 44.66, 42.68],
      ] as const
    ).map(([label, longitude, latitude]): PlaceSearchResult => ({
      id: `place:village/${label}`,
      label,
      category: 'place:village',
      kind: 'settlement',
      coordinate: { longitude, latitude },
      bounds: null,
    }));
    const trackNamingPlaces: TrackNamingPlaces = {
      reverseSettlement: ({ longitude, latitude }) => {
        const distance = (village: PlaceSearchResult) =>
          Math.hypot(
            village.coordinate.longitude - longitude,
            village.coordinate.latitude - latitude,
          );
        const nearest = villages.reduce((best, village) =>
          distance(village) < distance(best) ? village : best,
        );
        return Promise.resolve(nearest);
      },
      nearby: () => Promise.resolve([]),
      nearbySupplement: () => Promise.resolve([]),
    };
    setServices({
      ...createTestServices({ trailRouter }),
      elevationProvider,
      trackNamingPlaces,
    });
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    await user.click(newPointsMode('Line'));
    expect(screen.queryByText('Looking up representative places…')).toBeNull();

    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'English place name' })).toHaveValue(
        'Alpha → Beta',
      );
    });

    act(() => {
      facade.emitPlanningClick({ longitude: 44.66, latitude: 42.68 });
    });
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'English place name' })).toHaveValue(
        'Alpha → Gamma',
      );
    });
    expect(screen.getByRole('textbox', { name: 'Track name' })).toHaveValue(
      'New route',
    );
    await user.click(screen.getByRole('button', { name: 'Apply generated name' }));
    expect(screen.getByRole('textbox', { name: 'Track name' })).toHaveValue(
      'Alpha → Gamma',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => {
      await expect(services.database.listLocalTracks()).resolves.toEqual([
        expect.objectContaining({
          name: 'Alpha → Gamma',
          generatedName: 'Alpha → Gamma',
          geometryKind: 'route',
        }),
      ]);
    });
  }, 30_000);

  it('switches segment mode and undoes points from collapsed navigation', async () => {
    const route = vi.fn<TrailRouter['route']>();
    setServices(createTestServices({ trailRouter: { route, dispose: vi.fn() } }));
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    await user.click(
      screen.getByRole('button', { name: 'Hide navigation from Trail Planner logo' }),
    );

    const quickControls = screen.getByRole('toolbar', { name: 'Route planning' });
    expect(within(quickControls).getByRole('button', { name: 'Undo' })).toBeDisabled();
    await user.click(within(quickControls).getByRole('button', { name: 'Line' }));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    const summary = await screen.findByRole('button', { name: 'Open tracks' });
    expect(within(summary).getByLabelText(/^Distance:/u)).toBeVisible();
    expect(route).not.toHaveBeenCalled();

    await user.click(within(quickControls).getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Open tracks' }),
      ).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Show navigation' }));
    expect(
      screen.queryByRole('toolbar', { name: 'Route planning' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Click the map to choose the next point.')).toBeVisible();
    expect(newPointsMode('Line')).toHaveAttribute('aria-pressed', 'true');
  });

  it('undoes the last route point with Ctrl+Z, or Cmd+Z on macOS, outside text fields', async () => {
    const route = vi.fn<TrailRouter['route']>();
    setServices(createTestServices({ trailRouter: { route, dispose: vi.fn() } }));
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    await user.click(newPointsMode('Line'));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    const nameInput = screen.getByRole('textbox', { name: 'Track name' });
    await user.click(nameInput);
    await user.keyboard('{Control>}z{/Control}');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    act(() => {
      nameInput.blur();
    });
    // Cmd is not the command modifier outside macOS.
    await user.keyboard('{Meta>}z{/Meta}');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    await user.keyboard('{Control>}z{/Control}');
    expect(
      await screen.findByText('Click the map to choose the next point.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    );
    await user.keyboard('{Meta>}z{/Meta}');
    expect(
      await screen.findByText('Click the map to choose the route start.'),
    ).toBeVisible();
  });

  it('starts, fits, and saves a route plan from the keyboard', async () => {
    const route = vi.fn<TrailRouter['route']>();
    setServices(createTestServices({ trailRouter: { route, dispose: vi.fn() } }));
    const facade = new FakeMapFacade();
    facade.setSnapshot({ lifecycle: 'ready' });
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await screen.findByText('Route planning map');

    // The suite starts on Satellite; T switches to Tracks and opens a new plan.
    await user.keyboard('t');
    expect(screen.getByRole('tab', { name: 'Tracks' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    await user.click(newPointsMode('Line'));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    const fitsBefore = facade.fitBoundsRequests.length;
    await user.keyboard('m');
    await waitFor(() => {
      expect(facade.fitBoundsRequests.length).toBeGreaterThan(fitsBefore);
    });

    await user.keyboard('{Control>}s{/Control}');
    await waitFor(async () => {
      await expect(services.database.listLocalTracks()).resolves.toEqual([
        expect.objectContaining({ geometryKind: 'route' }),
      ]);
    });
    expect(route).not.toHaveBeenCalled();
  });

  it('requests and draws the route search only while the developer option is on', async () => {
    const trace: TrailRouteSearchTrace = {
      forward: [
        [
          [44.64, 42.66],
          [44.641, 42.661],
        ],
      ],
      backward: [
        [
          [44.65, 42.67],
          [44.649, 42.669],
        ],
      ],
    };
    const route = vi
      .fn<TrailRouter['route']>()
      .mockResolvedValueOnce({
        status: 'failed',
        reason: 'no-route',
        searchTrace: trace,
      })
      .mockResolvedValue({ status: 'failed', reason: 'no-route' });
    setServices(createTestServices({ trailRouter: { route, dispose: vi.fn() } }));
    const { mapLayers } = services;
    if (mapLayers === null) throw new Error('Expected map layer services.');
    const setRouteSearchTrace = vi.spyOn(mapLayers, 'setRouteSearchTrace');
    useUiStore.setState({
      developerMode: true,
      mapDebugOptions: {
        showCollisionBoxes: false,
        showTileBoundaries: false,
        showRouteSearch: true,
      },
    });
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    await waitFor(() => {
      expect(setRouteSearchTrace).toHaveBeenLastCalledWith(trace);
    });
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeSearchTrace: true }),
      expect.any(AbortSignal),
      expect.any(Function),
    );

    act(() => {
      useUiStore.setState({
        mapDebugOptions: {
          showCollisionBoxes: false,
          showTileBoundaries: false,
          showRouteSearch: false,
        },
      });
    });
    expect(setRouteSearchTrace).toHaveBeenLastCalledWith(null);
    act(() => {
      facade.emitPlanningClick({ longitude: 44.66, latitude: 42.68 });
    });
    await waitFor(() => {
      expect(route).toHaveBeenCalledTimes(2);
    });
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeSearchTrace: false }),
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });

  it('drops a search trace that arrives after the developer option was turned off', async () => {
    const trace: TrailRouteSearchTrace = {
      forward: [
        [
          [44.64, 42.66],
          [44.641, 42.661],
        ],
      ],
      backward: [],
    };
    // The test TypeScript lib predates Promise.withResolvers.
    let finishRoute: (result: TrailRouteResult) => void = () => undefined;
    const route = vi.fn<TrailRouter['route']>(
      () =>
        new Promise((resolve) => {
          finishRoute = resolve;
        }),
    );
    setServices(createTestServices({ trailRouter: { route, dispose: vi.fn() } }));
    const { mapLayers } = services;
    if (mapLayers === null) throw new Error('Expected map layer services.');
    const setRouteSearchTrace = vi.spyOn(mapLayers, 'setRouteSearchTrace');
    const debugOptions = {
      showCollisionBoxes: false,
      showTileBoundaries: false,
      showRouteSearch: true,
    };
    useUiStore.setState({ developerMode: true, mapDebugOptions: debugOptions });
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });
    await waitFor(() => {
      expect(route).toHaveBeenCalledOnce();
    });

    act(() => {
      useUiStore.setState({
        mapDebugOptions: { ...debugOptions, showRouteSearch: false },
      });
    });
    await act(async () => {
      finishRoute({
        status: 'failed',
        reason: 'no-route',
        searchTrace: trace,
      });
      await Promise.resolve();
    });
    expect(await screen.findByText(/No connected route was found/u)).toBeVisible();
    expect(setRouteSearchTrace).not.toHaveBeenCalledWith(trace);
  });

  it('saves accepted route geometry without waiting for elevation', async () => {
    const sampling = { signal: null as AbortSignal | null };
    const sampleMany = vi.fn(
      (_coordinates: readonly ElevationCoordinate[], signal: AbortSignal) => {
        sampling.signal = signal;
        return new Promise<readonly ElevationSample[]>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new DOMException('Elevation sampling aborted.', 'AbortError'));
            },
            { once: true },
          );
        });
      },
    );
    const elevationProvider: ElevationProvider = {
      sample: vi.fn().mockResolvedValue({ status: 'unavailable' }),
      sampleMany,
    };
    const trailRouter: TrailRouter = {
      route: vi.fn().mockRejectedValue(new Error('Line mode must not invoke routing.')),
      dispose: vi.fn(),
    };
    setServices({ ...createTestServices({ trailRouter }), elevationProvider });
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    await user.click(newPointsMode('Line'));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    expect(
      await screen.findByText('Click the map to choose the next point.'),
    ).toBeVisible();
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });

    expect(await screen.findByText('Preparing elevation…')).toBeVisible();
    const nameInput = screen.getByRole('textbox', { name: 'Track name' });
    await user.clear(nameInput);
    await user.type(nameInput, 'Metadata edit');
    expect(sampleMany).toHaveBeenCalledOnce();
    expect(sampling.signal?.aborted).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(sampling.signal?.aborted).toBe(true);
    await waitFor(async () => {
      const tracks = await services.database.listLocalTracks();
      expect(tracks).toHaveLength(1);
    });
    const [summary] = await services.database.listLocalTracks();
    if (summary === undefined) throw new Error('Expected saved planned route.');
    const content = await services.database.loadLocalTrackContent(summary.id);
    expect(
      content.trackPoints[0]?.every((point) => point.elevationMeters === undefined),
    ).toBe(true);
  });

  it('restarts route elevation after a save failure', async () => {
    const samplingSignals: AbortSignal[] = [];
    const sampleMany = vi.fn(
      (_coordinates: readonly ElevationCoordinate[], signal: AbortSignal) => {
        samplingSignals.push(signal);
        return new Promise<readonly ElevationSample[]>(() => undefined);
      },
    );
    const elevationProvider: ElevationProvider = {
      sample: vi.fn().mockResolvedValue({ status: 'unavailable' }),
      sampleMany,
    };
    const trailRouter: TrailRouter = {
      route: vi.fn().mockRejectedValue(new Error('Line mode must not invoke routing.')),
      dispose: vi.fn(),
    };
    setServices({ ...createTestServices({ trailRouter }), elevationProvider });
    vi.spyOn(services.database, 'saveLocalTrack').mockRejectedValueOnce(
      new Error('Storage unavailable'),
    );
    const facade = new FakeMapFacade();
    const user = userEvent.setup();
    renderWorkspaceShell(
      <MapWorkspace facade={facade} mapCanvas={<div>Route planning map</div>} />,
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(screen.getByRole('button', { name: 'Plan route' }));
    await user.click(newPointsMode('Line'));
    act(() => {
      facade.emitPlanningClick({ longitude: 44.64, latitude: 42.66 });
    });
    expect(
      await screen.findByText('Click the map to choose the next point.'),
    ).toBeVisible();
    act(() => {
      facade.emitPlanningClick({ longitude: 44.65, latitude: 42.67 });
    });

    expect(await screen.findByText('Preparing elevation…')).toBeVisible();
    expect(sampleMany).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The route could not be saved.')).toBeVisible();
    await waitFor(() => {
      expect(sampleMany).toHaveBeenCalledTimes(2);
    });
    expect(samplingSignals[0]?.aborted).toBe(true);
    expect(samplingSignals[1]?.aborted).toBe(false);
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('explains GPX validation warnings with their parser code and message', async () => {
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, gpxFileWithCompanionRoute());

    expect(await screen.findByText('track-preferred-over-route')).toBeVisible();
    expect(
      screen.getByText(
        /Detailed track geometry was used instead of companion route geometry\./u,
      ),
    ).toBeVisible();
    expect(screen.getByText('Track and route.gpx · GPX')).toBeVisible();
    expect(screen.getByLabelText(/^Average speed:/u)).toBeVisible();
  }, 10_000);

  it('keeps import errors inside the drop zone and dismisses them', () => {
    vi.useFakeTimers();
    try {
      const { container } = renderWorkspaceShell();
      fireEvent.click(screen.getByRole('tab', { name: 'Tracks' }));
      const input = container.querySelector<HTMLInputElement>('input[type="file"]');
      expect(input).not.toBeNull();
      if (input === null) return;

      fireEvent.change(input, {
        target: { files: [new File(['not gpx'], 'notes.txt')] },
      });

      const importZone = screen.getByRole('region', { name: 'Import track file' });
      expect(within(importZone).getByRole('alert')).toHaveTextContent(
        'Choose a file with a .gpx, .fit, or .kml extension.',
      );
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(within(importZone).queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
  });

  it('shows the track drop target over another tab and opens the imported track', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { container } = renderWorkspaceShell();
    const workspace = container.firstElementChild;
    expect(workspace).not.toBeNull();
    if (workspace === null) return;
    const file = gpxFile('Dropped.gpx');

    fireEvent.dragEnter(workspace, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    const dropTarget = screen.getByRole('region', { name: 'Drop track file' });
    expect(dropTarget).toBeVisible();
    expect(
      screen.getByRole('heading', { name: 'Satellite imagery', level: 1 }),
    ).toBeVisible();
    expect(screen.getByLabelText('Fake map')).toBeVisible();

    fireEvent.drop(dropTarget, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    expect(screen.getByRole('heading', { name: 'Tracks', level: 1 })).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Close track' }));
    expect(confirm).toHaveBeenCalledWith('Discard this unsaved track?');
  });

  it('shows the track drop target while navigation is collapsed and expands for the imported track', async () => {
    useUiStore.setState({ navigationCollapsed: true });
    const { container } = renderWorkspaceShell();
    const workspace = container.firstElementChild;
    expect(workspace).not.toBeNull();
    if (workspace === null) return;
    const file = gpxFile('Collapsed.gpx');

    fireEvent.dragEnter(workspace, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    const dropTarget = screen.getByRole('region', { name: 'Drop track file' });
    expect(dropTarget).toBeVisible();

    fireEvent.drop(dropTarget, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    expect(screen.getByRole('heading', { name: 'Tracks', level: 1 })).toBeVisible();
    expect(await screen.findByRole('heading', { name: 'New track' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide navigation' })).toBeVisible();
  });

  it('ignores a file drop outside the track drop target', () => {
    useUiStore.setState({ navigationCollapsed: true });
    const { container } = renderWorkspaceShell();
    const workspace = container.firstElementChild;
    expect(workspace).not.toBeNull();
    if (workspace === null) return;
    const file = gpxFile('Outside.gpx');

    fireEvent.dragEnter(workspace, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    expect(screen.getByRole('region', { name: 'Drop track file' })).toBeVisible();

    fireEvent.drop(workspace, {
      dataTransfer: { types: ['Files'], files: [file] },
    });
    expect(
      screen.queryByRole('region', { name: 'Drop track file' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'New track' }),
    ).not.toBeInTheDocument();
    expect(useUiStore.getState().activeTab).toBe('satellite');
    expect(useUiStore.getState().navigationCollapsed).toBe(true);
  });
});
