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
  services,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  savedTrackSummary,
  savedTrackContent,
  savedTrackNames,
  mockViewportWidth,
} from '@test/helpers/workspaceShellTestSupport';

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
});
