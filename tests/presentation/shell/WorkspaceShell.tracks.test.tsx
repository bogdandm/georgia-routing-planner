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
  SAVED_MARKER_SCHEMA_VERSION,
  LOCAL_TRACK_SCHEMA_VERSION,
  MapWorkspace,
  completeMarkerPlacement,
  mapInteractionStore,
  requestWeatherForecast,
  useUiStore,
  appColors,
  FakeMapFacade,
  createTestServices,
  services,
  setServices,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  savedTrackSummary,
  savedTrackContent,
  testViewport,
  savedTrackNames,
  catalogGatewayReturning,
  syntheticSatelliteScene,
  gpxFile,
  elevationFreeGpxFile,
  gpxFileWithGradeBands,
  flatGpxFile,
  gpxFileWithCompanionRoute,
  deferred,
  readBlob,
  requiredBlob,
  mockViewportWidth,
  TestResizeObserver,
  type ElevationCoordinate,
  type ElevationProvider,
  type ElevationSample,
  type ElevationSamplingProgressListener,
  type TrailRouter,
  type TrailRouteResult,
  type LocalTrackSummary,
} from '@test/helpers/workspaceShellTestSupport';
import { PlaceSearchFailure } from '@/application/ports/PlaceSearchGateway';
import {
  defaultTrackRouteTiming,
  type TrackWeatherPreferences,
} from '@/application/weather/TrackWeatherForecast';
import {
  DIN_HIKING_TIME_PRESET_ID,
  defaultHikingTimePresetSettings,
} from '@/domain/tracks/hikingTime';

async function createTrackFolder(
  id: string,
  name: string,
  iconKey: 'folder' | 'hiking' = 'folder',
) {
  const timestamp = '2026-07-22T10:00:00.000Z';
  return services.database.createTrackFolder({
    schemaVersion: 1,
    id,
    name,
    normalizedName: name.toLocaleLowerCase('en'),
    iconKey,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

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
  it('restores every track section disclosure from browser preferences', async () => {
    const source = savedTrackSummary('local:disclosures', 'Disclosure trail');
    await services.database.saveLocalTrack(source, savedTrackContent(source.id));
    await services.database.saveLatestOpenedTrackId(source.id);
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    const first = renderWorkspaceShell();
    const details = await screen.findByRole('complementary', { name: 'Track details' });
    await within(details).findByRole('button', { name: 'Route timing' });
    await user.click(within(details).getByRole('button', { name: 'Weather forecast' }));
    const expected: Record<string, boolean> = {};
    const sections = [
      ['Track details', 'summary'],
      ['Elevation profile', 'elevation'],
      ['Climbs & Descents', 'climbs'],
      ['Markers', 'markers'],
      ['Route timing', 'timing'],
      ['Points', 'points'],
      ['Source details', 'metadata'],
    ] as const;
    for (const [name, key] of sections) {
      const button = within(details).getByRole('button', { name });
      const next = button.getAttribute('aria-expanded') !== 'true';
      await user.click(button);
      // Toggling can remount a heading, so read the current one.
      expect(within(details).getByRole('button', { name })).toHaveAttribute(
        'aria-expanded',
        String(next),
      );
      expected[key] = next;
    }
    await waitFor(async () => {
      expect(
        (await services.database.loadUiPreferences()).trackSectionExpanded,
      ).toEqual(expected);
    });
    first.unmount();
    const restored = await services.database.loadUiPreferences();
    act(() => {
      useUiStore.setState({ trackSectionExpanded: restored.trackSectionExpanded });
    });
    renderWorkspaceShell();
    const reopened = await screen.findByRole('complementary', {
      name: 'Track details',
    });
    await waitFor(() => {
      expect(
        within(reopened).getByRole('button', { name: 'Weather forecast' }),
      ).toHaveAttribute('aria-expanded', 'true');
    });
    for (const [name, key] of sections) {
      expect(within(reopened).getByRole('button', { name })).toHaveAttribute(
        'aria-expanded',
        String(expected[key]),
      );
    }
    expect(
      within(reopened).queryByRole('slider', { name: 'Route start' }),
    ).not.toBeInTheDocument();
    expect(
      within(reopened).queryByRole('img', { name: /Elevation profile from/ }),
    ).not.toBeInTheDocument();
  });

  it('sorts saved tracks within favorite groups and persists the selected order', async () => {
    const summaries = [
      savedTrackSummary('local:zulu', 'Zulu', {
        savedAt: '2026-07-18T00:00:00.000Z',
        favorite: true,
        center: [44.9, 41.7],
      }),
      savedTrackSummary('local:alpha', 'Alpha', {
        savedAt: '2026-07-19T00:00:00.000Z',
        favorite: true,
        center: [45.8, 41.7],
      }),
      savedTrackSummary('local:mike', 'Mike', {
        savedAt: '2026-07-20T00:00:00.000Z',
        favorite: true,
        center: [44.81, 41.7],
      }),
      savedTrackSummary('local:yankee', 'Yankee', {
        savedAt: '2026-07-18T00:00:00.000Z',
        center: [44.9, 41.7],
      }),
      savedTrackSummary('local:bravo', 'Bravo', {
        savedAt: '2026-07-19T00:00:00.000Z',
        center: [45.8, 41.7],
      }),
      savedTrackSummary('local:november', 'November', {
        savedAt: '2026-07-20T00:00:00.000Z',
        center: [44.81, 41.7],
      }),
    ];
    await Promise.all(
      summaries.map(async (summary) => {
        await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
      }),
    );
    services.mapViewport.update({
      bounds: { west: 44.7, south: 41.6, east: 45.9, north: 41.8 },
      center: { longitude: 44.8, latitude: 41.7 },
      zoom: 8,
    });
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));

    const sortButton = await screen.findByRole('button', {
      name: 'Sort tracks. Current: Newest',
    });
    expect(savedTrackNames()).toEqual([
      'Mike',
      'Alpha',
      'Zulu',
      'November',
      'Bravo',
      'Yankee',
    ]);
    await user.click(sortButton);
    const sortMenu = await screen.findByRole('menu');
    expect(
      within(sortMenu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Newest', 'Name', 'Oldest', 'Distance from map center']);
    expect(within(sortMenu).getByRole('menuitem', { name: 'Newest' })).toHaveClass(
      'Mui-selected',
    );

    await user.click(within(sortMenu).getByRole('menuitem', { name: 'Name' }));
    await waitFor(() => {
      expect(savedTrackNames()).toEqual([
        'Alpha',
        'Mike',
        'Zulu',
        'Bravo',
        'November',
        'Yankee',
      ]);
    });

    await user.click(
      screen.getByRole('button', { name: 'Sort tracks. Current: Name' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Oldest' }));
    await waitFor(() => {
      expect(savedTrackNames()).toEqual([
        'Zulu',
        'Alpha',
        'Mike',
        'Yankee',
        'Bravo',
        'November',
      ]);
    });

    await user.click(
      screen.getByRole('button', { name: 'Sort tracks. Current: Oldest' }),
    );
    await user.click(
      screen.getByRole('menuitem', { name: 'Distance from map center' }),
    );
    await waitFor(() => {
      expect(savedTrackNames()).toEqual([
        'Mike',
        'Zulu',
        'Alpha',
        'November',
        'Yankee',
        'Bravo',
      ]);
    });
  });

  it('renders collapsible flat folders and leaves unfiled tracks below them', async () => {
    await createTrackFolder('folder:day-hikes', 'Day hikes', 'hiking');
    const imported = savedTrackSummary('local:imported', 'Imported trail');
    const unfiled = {
      ...savedTrackSummary('local:unfiled', 'Loose trail'),
      folderId: null,
    };
    await services.database.saveLocalTrack(imported, savedTrackContent(imported.id));
    await services.database.saveLocalTrack(unfiled, savedTrackContent(unfiled.id));
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));

    const list = await screen.findByRole('list', { name: 'Saved tracks' });
    const imports = within(list).getByRole('region', { name: 'Imports (1)' });
    const dayHikes = within(list).getByRole('region', { name: 'Day hikes (0)' });
    const unfiledZone = within(list).getByRole('listitem', {
      name: 'Unfiled tracks',
    });
    const loose = within(
      within(unfiledZone).getByRole('list', { name: 'Unfiled tracks' }),
    ).getByRole('button', { name: /^Loose trail/u });
    expect(imports.compareDocumentPosition(dayHikes)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(dayHikes.compareDocumentPosition(unfiledZone)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(within(list).queryByRole('region', { name: /Unfiled/u })).toBeNull();
    expect(within(dayHikes).getByText('Drop tracks here')).toBeVisible();
    expect(
      within(imports).getByRole('button', { name: /^Imported trail/u }),
    ).toBeVisible();
    expect(loose).toBeVisible();

    await user.click(within(imports).getByRole('button', { name: 'Collapse Imports' }));
    expect(
      within(imports).queryByRole('button', { name: /^Imported trail/u }),
    ).toBeNull();
    const expandImports = within(imports).getByRole('button', {
      name: 'Expand Imports',
    });
    expect(expandImports).toHaveAttribute('aria-expanded', 'false');
    await user.click(expandImports);
    expect(
      within(imports).getByRole('button', { name: /^Imported trail/u }),
    ).toBeVisible();
  });

  it('draws loop and one-way thumbnails in saved-track rows', async () => {
    await services.database.saveLocalTrack(
      savedTrackSummary('local:loop', 'Loop trail'),
      {
        ...savedTrackContent('local:loop'),
        trackPoints: [
          [
            { coordinate: [44, 42] },
            { coordinate: [44.01, 42] },
            { coordinate: [44.01, 42.01] },
            { coordinate: [44, 42.01] },
            { coordinate: [44, 42.0005] },
          ],
        ],
      },
    );
    await services.database.saveLocalTrack(
      savedTrackSummary('local:line', 'Line trail'),
      savedTrackContent('local:line'),
    );
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));

    const loop = await screen.findByRole('button', { name: /^Loop trail/u });
    const line = await screen.findByRole('button', { name: /^Line trail/u });
    await waitFor(() => {
      expect(loop.querySelector('svg[data-track-shape="loop"]')).not.toBeNull();
    });
    await waitFor(() => {
      expect(line.querySelector('svg[data-track-shape="one-way"]')).not.toBeNull();
    });
    await expect(services.database.listLocalTrackThumbnails()).resolves.toHaveLength(2);
  });

  it('remembers collapsed folders in this browser after a reload', async () => {
    const imported = savedTrackSummary('local:imported', 'Imported trail');
    await services.database.saveLocalTrack(imported, savedTrackContent(imported.id));
    const user = userEvent.setup();
    const firstRender = renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(await screen.findByRole('button', { name: 'Collapse Imports' }));
    await waitFor(async () => {
      await expect(services.database.loadCollapsedTrackFolderIds()).resolves.toEqual([
        'imports',
      ]);
    });

    firstRender.unmount();
    renderWorkspaceShell();

    const list = await screen.findByRole('list', { name: 'Saved tracks' });
    const imports = await within(list).findByRole('region', { name: 'Imports (1)' });
    expect(
      within(imports).getByRole('button', { name: 'Expand Imports' }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(
      within(imports).queryByRole('button', { name: /^Imported trail/u }),
    ).toBeNull();
  });

  it('creates, edits, and confirms deletion of a track folder', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));

    await user.click(await screen.findByRole('button', { name: 'Create folder' }));
    const createDialog = screen.getByRole('dialog', { name: 'Create folder' });
    await user.type(within(createDialog).getByLabelText('Folder name'), '   ');
    await user.click(within(createDialog).getByRole('button', { name: 'Save' }));
    expect(await within(createDialog).findByText('Enter a folder name.')).toBeVisible();
    await user.type(within(createDialog).getByLabelText('Folder name'), 'Weekend');
    await user.click(within(createDialog).getByRole('button', { name: 'Save' }));

    const list = await screen.findByRole('list', { name: 'Saved tracks' });
    const created = await within(list).findByRole('region', {
      name: 'Weekend (0)',
    });
    // Folder actions are revealed by CSS :hover, which jsdom does not apply.
    fireEvent.click(within(created).getByRole('button', { name: 'Edit Weekend' }));
    const editDialog = screen.getByRole('dialog', { name: 'Edit folder' });
    const nameInput = within(editDialog).getByLabelText('Folder name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Long weekends');
    await user.click(
      within(editDialog).getByRole('button', {
        name: 'Choose folder icon. Current: Folder',
      }),
    );
    await user.click(screen.getByRole('tab', { name: 'Activities' }));
    await user.click(screen.getByRole('option', { name: 'Choose Hiking icon' }));
    await user.click(within(editDialog).getByRole('button', { name: 'Save' }));

    const updated = await within(list).findByRole('region', {
      name: 'Long weekends (0)',
    });
    const stored = (await services.database.listTrackFolders()).find(
      (folder) => folder.name === 'Long weekends',
    );
    expect(stored).toMatchObject({ iconKey: 'hiking' });
    fireEvent.click(
      within(updated).getByRole('button', { name: 'Edit Long weekends' }),
    );
    const deleteDialog = screen.getByRole('dialog', { name: 'Edit folder' });
    await user.click(
      within(deleteDialog).getByRole('button', { name: 'Delete folder' }),
    );
    await user.click(
      within(deleteDialog).getByRole('button', { name: 'Confirm delete' }),
    );
    await waitFor(() => {
      expect(
        within(list).queryByRole('region', { name: 'Long weekends (0)' }),
      ).not.toBeInTheDocument();
    });
  });

  it('keeps the Imports folder editable but not deletable', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const list = await screen.findByRole('list', { name: 'Saved tracks' });
    const imports = await within(list).findByRole('region', { name: 'Imports (0)' });

    fireEvent.click(within(imports).getByRole('button', { name: 'Edit Imports' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit folder' });

    expect(within(dialog).getByLabelText('Folder name')).toHaveValue('Imports');
    expect(
      within(dialog).queryByRole('button', { name: 'Delete folder' }),
    ).not.toBeInTheDocument();
  });

  it('moves tracks and reorders folders with keyboard drag controls', async () => {
    const summary = savedTrackSummary('local:keyboard-drag', 'Keyboard trail');
    await services.database.saveLocalTrack(summary, savedTrackContent(summary.id));
    const destination = await createTrackFolder('folder:day-hikes', 'Day hikes');
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const folderId =
        this.dataset.folderDrop ??
        this.dataset.folderOrder ??
        this.closest<HTMLElement>('[data-folder-drop]')?.dataset.folderDrop;
      const top = folderId === 'imports' ? 0 : folderId === destination.id ? 100 : 200;
      return new DOMRect(0, top, 320, 64);
    });
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    const moveTrack = await screen.findByRole('button', {
      name: 'Move Keyboard trail',
    });

    moveTrack.focus();
    await user.keyboard('[Space]');
    await user.keyboard('[ArrowDown]');
    expect(await screen.findByText('Over Day hikes.')).toBeVisible();
    await user.keyboard('[Space]');

    await waitFor(async () => {
      const moved = (await services.database.listLocalTracks()).find(
        (track) => track.id === summary.id,
      );
      expect(moved?.folderId).toBe(destination.id);
    });
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Move Keyboard trail' }),
    );
    const list = screen.getByRole('list', { name: 'Saved tracks' });
    expect(
      within(within(list).getByRole('region', { name: 'Day hikes (1)' })).getByRole(
        'button',
        { name: /^Keyboard trail/u },
      ),
    ).toBeVisible();

    const unfiledZone = within(list).getByRole('listitem', {
      name: 'Unfiled tracks',
    });
    expect(within(unfiledZone).queryByText('Drop tracks here')).not.toBeInTheDocument();
    const moveTrackBack = screen.getByRole('button', {
      name: 'Move Keyboard trail',
    });
    moveTrackBack.focus();
    await user.keyboard('[Space]');
    expect(await within(unfiledZone).findByText('Drop tracks here')).toBeVisible();
    await user.keyboard('[ArrowDown]');
    expect(await screen.findByText('Over Unfiled.')).toBeVisible();
    await user.keyboard('[Space]');

    await waitFor(async () => {
      const moved = (await services.database.listLocalTracks()).find(
        (track) => track.id === summary.id,
      );
      expect(moved?.folderId).toBeNull();
    });
    expect(
      within(
        within(unfiledZone).getByRole('list', { name: 'Unfiled tracks' }),
      ).getByRole('button', { name: /^Keyboard trail/u }),
    ).toBeVisible();
    expect(
      within(within(list).getByRole('region', { name: 'Day hikes (0)' })).queryByRole(
        'button',
        { name: /^Keyboard trail/u },
      ),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Move Keyboard trail' }),
    );

    const reorderImports = screen.getByRole('button', { name: 'Reorder Imports' });
    reorderImports.focus();
    await user.keyboard('[Space]');
    expect(reorderImports).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('[ArrowDown]');
    expect(await screen.findByText('Over Day hikes.')).toBeVisible();
    await user.keyboard('[Space]');

    await waitFor(async () => {
      expect(
        (await services.database.listTrackFolders()).map((folder) => folder.id),
      ).toEqual([destination.id, 'imports']);
    });
    expect(document.activeElement).toBe(reorderImports);
  });

  it('opens the folder editor full-screen on a phone viewport', async () => {
    mockViewportWidth(599);
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('button', { name: 'Open workspace' }));
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(await screen.findByRole('button', { name: 'Create folder' }));

    expect(screen.getByRole('dialog', { name: 'Create folder' })).toHaveClass(
      'MuiDialog-paperFullScreen',
    );
  });

  it('falls back to newest tracks and reacts to live map-center updates', async () => {
    const west = savedTrackSummary('local:west', 'West', {
      savedAt: '2026-07-18T00:00:00.000Z',
      center: [44.81, 41.7],
    });
    const east = savedTrackSummary('local:east', 'East', {
      savedAt: '2026-07-20T00:00:00.000Z',
      center: [45.79, 41.7],
    });
    await services.database.saveLocalTrack(west, savedTrackContent(west.id));
    await services.database.saveLocalTrack(east, savedTrackContent(east.id));
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(
      await screen.findByRole('button', { name: 'Sort tracks. Current: Newest' }),
    );
    await user.click(
      screen.getByRole('menuitem', { name: 'Distance from map center' }),
    );
    await waitFor(() => {
      expect(savedTrackNames()).toEqual(['East', 'West']);
    });

    act(() => {
      services.mapViewport.update({
        bounds: { west: 44.7, south: 41.6, east: 45.9, north: 41.8 },
        center: { longitude: 44.8, latitude: 41.7 },
        zoom: 8,
      });
    });
    await waitFor(() => {
      expect(savedTrackNames()).toEqual(['West', 'East']);
    });

    act(() => {
      services.mapViewport.update({
        bounds: { west: 44.7, south: 41.6, east: 45.9, north: 41.8 },
        center: { longitude: 45.8, latitude: 41.7 },
        zoom: 8,
      });
    });
    await waitFor(() => {
      expect(savedTrackNames()).toEqual(['East', 'West']);
    });
  });

  it('keeps the selected track order when saving its preference fails', async () => {
    const zulu = savedTrackSummary('local:zulu', 'Zulu', {
      savedAt: '2026-07-20T00:00:00.000Z',
    });
    const alpha = savedTrackSummary('local:alpha', 'Alpha', {
      savedAt: '2026-07-18T00:00:00.000Z',
    });
    await services.database.saveLocalTrack(zulu, savedTrackContent(zulu.id));
    await services.database.saveLocalTrack(alpha, savedTrackContent(alpha.id));
    vi.spyOn(services.database, 'saveUiPreferences').mockRejectedValueOnce(
      new Error('write unavailable'),
    );
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    await user.click(
      await screen.findByRole('button', { name: 'Sort tracks. Current: Newest' }),
    );
    await user.click(screen.getByRole('menuitem', { name: 'Name' }));

    await waitFor(() => {
      expect(useUiStore.getState().trackSort).toBe('name');
      expect(savedTrackNames()).toEqual(['Alpha', 'Zulu']);
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(await screen.findByText('Sort preference could not be saved')).toBeVisible();
  });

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
