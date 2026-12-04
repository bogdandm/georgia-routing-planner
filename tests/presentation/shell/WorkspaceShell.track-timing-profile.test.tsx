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
  useUiStore,
  appColors,
  services,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  savedTrackSummary,
  savedTrackContent,
  gpxFile,
  flatGpxFile,
  deferred,
  TestResizeObserver,
  type LocalTrackSummary,
} from '@test/helpers/workspaceShellTestSupport';
import {
  defaultTrackRouteTiming,
  type TrackWeatherPreferences,
} from '@/application/weather/TrackWeatherForecast';
import {
  DIN_HIKING_TIME_PRESET_ID,
  defaultHikingTimePresetSettings,
} from '@/domain/tracks/hikingTime';

describe('WorkspaceShell', () => {
  setupWorkspaceShellTest();
  it("keeps an early forecast disclosure and shows the track's own route timing", async () => {
    const source: LocalTrackSummary = {
      ...savedTrackSummary('local:ridge', 'Ridge trail'),
      routeTiming: { ...defaultTrackRouteTiming, startHour: 7 },
    };
    await services.database.saveLocalTrack(source, savedTrackContent(source.id));
    await services.database.saveLatestOpenedTrackId(source.id);
    const stored: TrackWeatherPreferences = { expanded: false, weekday: 6 };
    const load = deferred<TrackWeatherPreferences>();
    vi.spyOn(services.database, 'loadTrackWeatherPreferences').mockReturnValueOnce(
      load.promise,
    );
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    renderWorkspaceShell();
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await within(details).findByRole('heading', { name: 'Ridge trail' });

    await user.click(within(details).getByRole('button', { name: 'Weather forecast' }));
    act(() => {
      load.resolve(stored);
    });

    expect(
      await within(details).findByRole('slider', { name: 'Route start' }),
    ).toHaveAttribute('aria-valuetext', '07:00');
    await waitFor(async () => {
      expect(await services.database.loadTrackWeatherPreferences()).toEqual({
        ...stored,
        expanded: true,
      });
    });
  });

  it('keeps the forecast start chosen for a preview once it is saved', async () => {
    const user = userEvent.setup();
    const { container } = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;
    await user.upload(input, gpxFile('Morning ridge.gpx'));

    await user.click(await screen.findByRole('button', { name: 'Weather forecast' }));
    const start = await screen.findByRole('slider', { name: 'Route start' });
    start.focus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(start).toHaveAttribute('aria-valuetext', '08:00');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    });

    expect(screen.getByRole('slider', { name: 'Route start' })).toHaveAttribute(
      'aria-valuetext',
      '08:00',
    );
    await waitFor(async () => {
      const [saved] = await services.database.listLocalTracks();
      expect(saved?.routeTiming).toEqual({
        ...defaultTrackRouteTiming,
        startHour: 8,
      });
    });
  });

  it('labels the open track with clock times unless the track turns them off', async () => {
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setImportedTrackTimeLabels = vi.spyOn(
      mapLayers,
      'setImportedTrackTimeLabels',
    );
    const source = savedTrackSummary('local:ridge', 'Ridge trail');
    const content = savedTrackContent(source.id);
    await services.database.saveLocalTrack(source, content);
    await services.database.saveLatestOpenedTrackId(source.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    renderWorkspaceShell();
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await within(details).findByRole('heading', { name: 'Ridge trail' });

    const points = content.trackPoints.flat();
    await waitFor(() => {
      expect(setImportedTrackTimeLabels.mock.lastCall?.[0]).toEqual(
        expect.arrayContaining([
          { placement: 'left', coordinate: points[0]?.coordinate, time: '09:00' },
          expect.objectContaining({
            placement: 'right',
            coordinate: points.at(-1)?.coordinate,
          }),
        ]),
      );
    });

    await user.click(within(details).getByRole('button', { name: 'Weather forecast' }));
    const toggle = await within(details).findByRole('checkbox', {
      name: 'Show times on the map',
    });
    expect(toggle).toBeChecked();
    await user.click(toggle);

    expect(setImportedTrackTimeLabels).toHaveBeenLastCalledWith([]);
    await waitFor(async () => {
      const [saved] = await services.database.listLocalTracks();
      expect(saved?.routeTiming).toEqual({
        ...defaultTrackRouteTiming,
        timeMarkers: false,
      });
    });
    // The track's own choice outlives a change of the Layers default.
    act(() => {
      mapLayers.setTrackTimeMarkers(true);
    });
    expect(toggle).not.toBeChecked();
  });

  it('updates active marker passage times from every timing control without moving markers', async () => {
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setTrackMarkers = vi.spyOn(mapLayers, 'setTrackMarkers');
    const base = savedTrackSummary('local:ridge', 'Ridge trail');
    const source = {
      ...base,
      // Ignoring the recording uses the DIN 33466 default preset on the stored 600 m
      // ascent: 2 h climbing plus half the horizontal time.
      metrics: {
        ...base.metrics,
        elapsedSeconds: 3600,
        ascentMeters: 600,
        descentMeters: 0,
      },
    };
    const nearMarker = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Summit flag',
      coordinate: [44.0101, 42.0101] as const,
    };
    const farMarker = {
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Distant camp',
      coordinate: [45, 43] as const,
    };
    const content = {
      ...savedTrackContent(source.id),
      trackPoints: [
        [
          {
            coordinate: [44, 42] as const,
            elevationMeters: 1000,
            recordedAt: '2026-07-22T06:00:00.000Z',
          },
          {
            coordinate: [44.01, 42.01] as const,
            elevationMeters: 1120,
            recordedAt: '2026-07-22T07:00:00.000Z',
          },
        ],
      ],
      markers: [nearMarker, farMarker],
    };
    await services.database.saveLocalTrack(source, content);
    await services.database.saveLatestOpenedTrackId(source.id);
    // Stored as `main.tsx` would have hydrated it: the shell rereads presets on mount.
    const hikingTimePresets = {
      ...defaultHikingTimePresetSettings,
      defaultPresetId: DIN_HIKING_TIME_PRESET_ID,
    };
    await services.database.saveHikingTimePresets(hikingTimePresets);
    useUiStore.setState({ activeTab: 'tracks', hikingTimePresets });
    const user = userEvent.setup();
    renderWorkspaceShell();
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await within(details).findByRole('heading', { name: 'Ridge trail' });
    await user.click(within(details).getByRole('button', { name: 'Markers' }));
    const markerList = within(details).getByRole('list', { name: 'Track markers' });
    expect(await within(markerList).findByText('10:00')).toBeVisible();
    expect(within(markerList).getByText(farMarker.name)).toBeVisible();
    await waitFor(() => {
      expect(setTrackMarkers).toHaveBeenLastCalledWith([
        { ...nearMarker, passageTime: '10:00' },
        farMarker,
      ]);
    });

    act(() => {
      mapLayers.setTrackTimeMarkers(false);
    });
    expect(within(markerList).queryByText('10:00')).not.toBeInTheDocument();
    expect(setTrackMarkers).toHaveBeenLastCalledWith(content.markers);
    act(() => {
      mapLayers.setTrackTimeMarkers(true);
    });
    expect(within(markerList).getByText('10:00')).toBeVisible();

    within(details).getByRole('slider', { name: 'Route start' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(within(markerList).getByText('10:30')).toBeVisible();
    within(details).getByRole('slider', { name: 'Adjust pace' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(within(markerList).getByText('10:33')).toBeVisible();
    await user.click(
      within(details).getByRole('checkbox', { name: 'Ignore recorded time' }),
    );
    expect(within(markerList).getByText('11:46')).toBeVisible();
    await user.click(
      within(details).getByRole('checkbox', {
        name: 'Count map times from 00:00 at the start',
      }),
    );
    expect(within(markerList).getByText('02:16')).toBeVisible();
    expect(setTrackMarkers).toHaveBeenLastCalledWith([
      { ...nearMarker, passageTime: '02:16' },
      farMarker,
    ]);
    await user.click(
      within(details).getByRole('checkbox', { name: 'Show times on the map' }),
    );
    expect(within(markerList).queryByText('02:16')).not.toBeInTheDocument();
    expect(within(markerList).getByText(nearMarker.name)).toBeVisible();
    expect(within(markerList).getByText(farMarker.name)).toBeVisible();
    expect(setTrackMarkers).toHaveBeenLastCalledWith(content.markers);
    expect((await services.database.loadLocalTrackContent(source.id)).markers).toEqual(
      content.markers,
    );
  });

  it('keeps marker and endpoint times on the full recording when elevation covers only its middle', async () => {
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const labels = vi.spyOn(mapLayers, 'setImportedTrackTimeLabels');
    const base = savedTrackSummary('local:partial', 'Partial elevation');
    // Georgia route-local hours, independent of the browser/CI timezone.
    const at = (hour: number) =>
      new Date(`2026-07-22T${String(hour).padStart(2, '0')}:00:00+04:00`).toISOString();
    const source = {
      ...base,
      metrics: {
        ...base.metrics,
        elapsedSeconds: 10800,
        recordedStartAt: at(5),
      },
    };
    const content = {
      ...savedTrackContent(source.id),
      trackPoints: [
        [
          { coordinate: [44, 42] as const, recordedAt: at(5) },
          {
            coordinate: [44.02, 42] as const,
            elevationMeters: 1000,
            recordedAt: at(6),
          },
          {
            coordinate: [44.04, 42] as const,
            elevationMeters: 1000,
            recordedAt: at(7),
          },
          { coordinate: [44.06, 42] as const, recordedAt: at(8) },
        ],
      ],
      markers: [
        {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Before elevation',
          coordinate: [44, 42] as const,
        },
        {
          id: '00000000-0000-4000-8000-000000000002',
          name: 'First elevation',
          coordinate: [44.02, 42] as const,
        },
      ],
    };
    await services.database.saveLocalTrack(source, content);
    await services.database.saveLatestOpenedTrackId(source.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    renderWorkspaceShell();
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await within(details).findByRole('heading', { name: source.name });
    await user.click(within(details).getByRole('button', { name: 'Markers' }));
    const markerList = within(details).getByRole('list', { name: 'Track markers' });
    expect(await within(markerList).findByText('05:00')).toBeVisible();
    expect(within(markerList).getByText('06:00')).toBeVisible();
    // The sun graph's hike span covers the full three-hour recording.
    expect(await within(details).findByText('05:00–08:00')).toBeVisible();
    await waitFor(() => {
      expect(labels).toHaveBeenLastCalledWith([
        { placement: 'left', coordinate: [44, 42], time: '05:00' },
        { placement: 'right', coordinate: [44.06, 42], time: '08:00' },
        { placement: 'hour', coordinate: [44.02, 42], time: '06:00' },
        { placement: 'hour', coordinate: [44.04, 42], time: '07:00' },
      ]);
    });
    await user.click(within(details).getByRole('button', { name: 'Weather forecast' }));
    const forecast = within(details).getByRole('list', {
      name: 'Forecast along the route',
    });
    expect(within(forecast).getByText('05:00')).toBeVisible();
    expect(within(forecast).getByText('08:00')).toBeVisible();
    expect(
      await within(forecast).findAllByRole('article', { name: /forecast$/ }),
    ).toHaveLength(2);
  });

  it('publishes whole-track grade colors for flat macro ranges', async () => {
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setImportedTrackHighlight = vi.spyOn(mapLayers, 'setImportedTrackHighlight');
    const { container } = renderWorkspaceShell();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 420, 264),
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, flatGpxFile());
    await waitFor(() => {
      const highlightedSegments = setImportedTrackHighlight.mock.lastCall?.[0];
      expect(highlightedSegments).toHaveLength(1);
      expect(highlightedSegments?.[0]?.color).toBe(appColors.elevationGrade.flat);
      expect(highlightedSegments?.[0]?.coordinates).toHaveLength(16);
      expect(highlightedSegments?.[0]?.coordinates[0]).toEqual([44, 42]);
      expect(highlightedSegments?.[0]?.coordinates.at(-1)).toEqual([44.015, 42]);
    });
  });

  it('hands the map the next climb or descent directly when the pointer moves rows', async () => {
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setImportedTrackFocus = vi.spyOn(mapLayers, 'setImportedTrackFocus');
    const { container } = renderWorkspaceShell();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 420, 264),
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;
    const points = [1_000, 1_200, 1_400, 1_200, 1_000]
      .map(
        (elevation, index) =>
          `<trkpt lat="${String(42 + index * 0.01)}" lon="44"><ele>${String(elevation)}</ele></trkpt>`,
      )
      .join('');
    const xml = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Ridge</name><trkseg>${points}</trkseg></trk></gpx>`;
    const file = new File([xml], 'Ridge.gpx', { type: 'application/gpx+xml' });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(xml) });

    await user.upload(input, file);
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await user.click(
      await within(details).findByRole('button', { name: 'Climbs & Descents' }),
    );
    const climb = within(details).getByRole('button', { name: /^Climb 1/u });
    const descent = within(details).getByRole('button', { name: /^Descent 1/u });
    await user.hover(climb);
    setImportedTrackFocus.mockClear();
    // user-event omits `relatedTarget`, which React reads as leaving the whole list;
    // a browser names the row the pointer moves to.
    fireEvent.pointerOut(climb, { relatedTarget: descent });
    fireEvent.pointerOver(descent, { relatedTarget: climb });

    // A `null` in between would turn the map's cross-fade into a fade out and back in.
    expect(
      setImportedTrackFocus.mock.calls.map(([segments]) => segments),
    ).not.toContain(null);
    expect(
      setImportedTrackFocus.mock.lastCall?.[0]?.at(-1)?.coordinates.at(-1),
    ).toEqual([44, 42.04]);
    await user.unhover(descent);
    expect(setImportedTrackFocus).toHaveBeenLastCalledWith(null);
  });

  it('publishes a hovered elevation sample to the map trace only when it changes', async () => {
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setTracePoint = vi.spyOn(mapLayers, 'setImportedTrackTracePoint');
    const { container } = renderWorkspaceShell();
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    vi.stubGlobal('ResizeObserver', TestResizeObserver);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 420, 264),
    );
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    if (input === null) return;

    await user.upload(input, flatGpxFile());
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    const chartSurface = (
      await within(details).findByRole('img', { name: /^Elevation profile from /u })
    ).querySelector('svg');
    if (chartSurface === null) {
      throw new Error('Expected the elevation chart surface to render.');
    }
    setTracePoint.mockClear();

    fireEvent.mouseEnter(chartSurface, { clientX: 120, clientY: 80 });
    fireEvent.mouseMove(chartSurface, { clientX: 120, clientY: 80 });
    await waitFor(() => {
      expect(setTracePoint).toHaveBeenCalledTimes(1);
    });
    // Recharts coalesces moves per animation frame; let the repeat settle on its own.
    fireEvent.mouseMove(chartSurface, { clientX: 120, clientY: 90 });
    await act(() => {
      const { promise, resolve } = deferred<undefined>();
      setTimeout(() => {
        resolve(undefined);
      }, 50);
      return promise;
    });
    fireEvent.mouseMove(chartSurface, { clientX: 330, clientY: 80 });
    await waitFor(() => {
      expect(setTracePoint.mock.calls.length).toBeGreaterThan(1);
    });
    expect(setTracePoint).toHaveBeenCalledTimes(2);
    const first = setTracePoint.mock.calls[0]?.[0];
    const second = setTracePoint.mock.calls[1]?.[0];
    expect(first).toEqual(expect.any(Array));
    expect(second).toEqual(expect.any(Array));
    expect(second).not.toEqual(first);

    fireEvent.mouseLeave(chartSurface);
    expect(setTracePoint).toHaveBeenLastCalledWith(null);
    expect(setTracePoint).toHaveBeenCalledTimes(3);
  });

  it('keeps the saved-track grade highlight while its name is edited', async () => {
    const summary = savedTrackSummary('local:renamed', 'Renamed trail');
    await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
    await services.database.saveLatestOpenedTrackId(summary.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const mapLayers = services.mapLayers;
    expect(mapLayers).not.toBeNull();
    if (mapLayers === null) return;
    const setImportedTrackHighlight = vi.spyOn(mapLayers, 'setImportedTrackHighlight');
    const user = userEvent.setup();
    renderWorkspaceShell();

    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await waitFor(() => {
      expect(setImportedTrackHighlight.mock.lastCall?.[0]?.length).toBeGreaterThan(0);
    });
    const highlightCallCount = setImportedTrackHighlight.mock.calls.length;

    await user.click(within(details).getByRole('button', { name: 'Track actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const nameInput = await screen.findByRole('textbox', { name: 'Track name' });
    await user.type(nameInput, ' draft');

    expect(nameInput).toHaveValue('Renamed trail draft');
    expect(setImportedTrackHighlight).toHaveBeenCalledTimes(highlightCallCount);
  });
});
