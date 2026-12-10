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
  mapLayerStore,
  mapInteractionStore,
  SAVED_MARKER_SCHEMA_VERSION,
  requestWeatherForecast,
  useUiStore,
  FakeMapFacade,
  services,
  setServices,
  setupWorkspaceShellTest,
  renderWorkspaceShell,
  setSatelliteSearchAnchor,
  testViewport,
  syntheticSatelliteScene,
  deferred,
  mockViewportWidth,
  activateAppLocale,
  type SatelliteMosaicResult,
} from '@test/helpers/workspaceShellTestSupport';

describe('WorkspaceShell', () => {
  setupWorkspaceShellTest();

  it('aligns the labeled sharing action with primary rail tabs', () => {
    renderWorkspaceShell();

    const navigation = screen.getByRole('navigation', {
      name: 'Workspace navigation',
    });
    const tabs = within(navigation).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Tracks',
      'Markers',
      'Layers',
      'Satellite',
      'Weather',
    ]);

    const satellite = within(navigation).getByRole('tab', { name: 'Satellite' });
    const share = within(navigation).getByRole('button', { name: 'Share' });
    expect(share).toHaveStyle({ minWidth: '52px', minHeight: '58px' });
    expect(
      satellite.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('presents navigation and map sharing in Russian', async () => {
    activateAppLocale('ru');
    const user = userEvent.setup();
    renderWorkspaceShell();

    const navigation = screen.getByRole('navigation', {
      name: 'Навигация по рабочим разделам',
    });
    expect(within(navigation).getByRole('tab', { name: 'Треки' })).toBeVisible();
    const share = within(navigation).getByRole('button', { name: 'Поделиться' });

    await user.click(share);
    const dialog = screen.getByRole('dialog', { name: 'Поделиться' });
    expect(dialog).toBeVisible();
    expect(
      within(dialog).getByRole('button', { name: 'Ссылка на карту' }),
    ).toBeInTheDocument();
  });

  it('switches tabs before collapsing navigation on a repeated active-tab click', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));

    expect(useUiStore.getState()).toMatchObject({
      activeTab: 'tracks',
      navigationCollapsed: false,
    });

    await user.click(screen.getByRole('tab', { name: 'Tracks' }));

    expect(useUiStore.getState().navigationCollapsed).toBe(true);
    expect(screen.getByRole('button', { name: 'Show navigation' })).toBeVisible();
    expect(screen.getByRole('complementary', { hidden: true })).not.toBeVisible();
  });

  it('returns to the map when its active mobile tab is clicked', async () => {
    mockViewportWidth(899);
    useUiStore.setState({ mobileWorkspaceOpen: true });
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Satellite' }));

    expect(useUiStore.getState().mobileWorkspaceOpen).toBe(false);
    expect(screen.getByRole('button', { name: 'Open workspace' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('focuses the map search with Ctrl+F and slash and leaves it with Escape', async () => {
    useUiStore.setState({ activeTab: 'tracks' });
    const user = userEvent.setup();
    renderWorkspaceShell();
    const mapSearch = screen.getByRole('textbox', {
      name: 'Search places or coordinates',
    });

    await user.keyboard('{Control>}f{/Control}');
    expect(mapSearch).toHaveFocus();
    // Escape leaves the search, so plain shortcuts such as slash work again.
    await user.keyboard('{Escape}');
    expect(mapSearch).not.toHaveFocus();
    await user.keyboard('[Slash]');
    expect(mapSearch).toHaveFocus();
    expect(mapSearch).toHaveValue('');

    const trackSearch = await screen.findByPlaceholderText(
      /^Search \d+ saved tracks?$/u,
    );
    await user.click(trackSearch);
    await user.keyboard('/');
    expect(trackSearch).toHaveFocus();
    expect(trackSearch).toHaveValue('/');
  });

  it('collapses and restores the navigation with B', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.keyboard('b');
    expect(useUiStore.getState().navigationCollapsed).toBe(true);
    await user.keyboard('b');
    expect(useUiStore.getState().navigationCollapsed).toBe(false);
  });

  it('searches satellite images at the viewport center with S', async () => {
    useUiStore.setState({ activeTab: 'tracks' });
    setSatelliteSearchAnchor({ longitude: 44.1, latitude: 42.1 });
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.keyboard('s');

    expect(screen.getByRole('tab', { name: 'Satellite' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(mapInteractionStore.getState().satelliteSearchAnchor).toBeNull();
  });

  it('places a new marker from another section with P', async () => {
    services.mapViewport.update(testViewport);
    useUiStore.setState({ activeTab: 'markers' });
    const user = userEvent.setup();
    renderWorkspaceShell();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'New marker' })).toBeEnabled();
    });
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));

    await user.keyboard('p');

    expect(screen.getByRole('tab', { name: 'Markers' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(mapInteractionStore.getState().markerPlacement).toMatchObject({
      target: { kind: 'saved-marker' },
    });
  });

  it('opens the share dialog on the map center from the rail and copies its link', async () => {
    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    services.mapDiagnostics.update({
      ...new FakeMapFacade().snapshot,
      camera: {
        longitude: 44.80123,
        latitude: 41.71234,
        zoom: 12.35,
        bearing: 18,
        pitch: 35,
      },
    });
    renderWorkspaceShell();

    expect(window.location.search).toBe('');
    await user.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = screen.getByRole('dialog', { name: 'Share' });
    expect(
      await within(dialog).findByText('41.71234, 44.80123, zoom 12.35'),
    ).toBeVisible();
    for (const option of ['Satellite layer', 'Sentinel-2 image', '3D camera']) {
      expect(within(dialog).getByRole('checkbox', { name: option })).toBeDisabled();
    }
    const link = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: 'Link',
    });
    const url = new URL(link.value);
    expect(url.searchParams.get('view')).toBe('2d');
    expect(url.searchParams.get('bearing')).toBeNull();
    expect(window.location.search).toBe('');

    const copy = within(dialog).getByRole('button', { name: 'Copy map link' });
    await user.click(copy);
    expect(writeText).toHaveBeenCalledWith(link.value);
    await waitFor(() => {
      expect(copy).toHaveAccessibleName('Copied');
    });
  });

  it('builds share links from the page URL current when the dialog opens', async () => {
    const user = userEvent.setup();
    services.mapDiagnostics.update({
      ...new FakeMapFacade().snapshot,
      camera: { longitude: 44.8, latitude: 41.7, zoom: 12, bearing: 0, pitch: 0 },
    });
    renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Share' }));
    await screen.findByText('41.70000, 44.80000, zoom 12');
    expect(
      screen.getByRole<HTMLInputElement>('textbox', { name: 'Link' }).value,
    ).not.toContain('probe=first');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Share' })).not.toBeInTheDocument();
    });

    window.history.replaceState(null, '', '/?probe=first#markers');
    await user.click(screen.getByRole('button', { name: 'Share' }));
    const url = new URL(
      screen.getByRole<HTMLInputElement>('textbox', { name: 'Link' }).value,
    );
    expect(url.searchParams.get('probe')).toBe('first');
    expect(url.hash).toBe('#markers');
  });

  it('opens public site information from the rail action below Settings', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();

    const settingsButton = screen.getByRole('button', { name: 'Open settings' });
    const aboutButton = screen.getByRole('button', { name: 'About this site' });
    expect(
      settingsButton.compareDocumentPosition(aboutButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(aboutButton);

    const about = screen.getByRole('dialog', {
      name: 'About Trail Planner',
    });
    expect(about).toBeVisible();
    expect(within(about).getByText('Bogdan Kalashnikov')).toBeVisible();
    expect(
      within(about).getByRole('link', { name: 'GitHub repository' }),
    ).toHaveAttribute('href', 'https://github.com/bogdandm/georgia-routing-planner');
    expect(
      within(about).getByRole('link', { name: 'nominatim.openstreetmap.org' }),
    ).toBeVisible();
    expect(
      within(about).getByText(
        'OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors',
      ),
    ).toBeVisible();
    expect(
      within(about).getByText('Copernicus Sentinel data · Earth Search / Element 84'),
    ).toBeVisible();
    expect(
      within(about).getByRole('link', { name: 'Google satellite imagery' }),
    ).toHaveAttribute('href', 'https://mt0.google.com');
    expect(
      within(about).getByRole('link', { name: 'Bing aerial imagery' }),
    ).toHaveAttribute('href', 'https://ecn.t0.tiles.virtualearth.net');
    expect(
      within(about).getByRole('link', { name: 'Esri World Imagery' }),
    ).toHaveAttribute('href', 'https://server.arcgisonline.com');
    expect(
      within(about).getByRole('link', { name: 'NAPR orthophoto mosaic' }),
    ).toHaveAttribute('href', 'https://nt0.napr.gov.ge');
    expect(within(about).getByText('© Google')).toBeVisible();
    expect(
      within(about).getByText(
        'Imagery: National Agency of Public Registry (NAPR), orthophotos 2016–2017, 2020, and 2025',
      ),
    ).toBeVisible();
    expect(
      within(about).getByRole('link', { name: 'api.open-meteo.com' }),
    ).toHaveAttribute('href', 'https://api.open-meteo.com/v1/forecast');
    expect(within(about).getByText('Point weather forecast.')).toBeVisible();
    expect(
      within(about).getByRole('link', { name: 'ECMWF IFS via Open-Meteo' }),
    ).toHaveAttribute('href', 'https://open-meteo.com/');
    expect(
      within(about).getByText(
        'Deterministic 9 km model forecast; not a measured weather-station observation.',
      ),
    ).toBeVisible();
    expect(within(about).getByRole('link', { name: 'Data licence' })).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by/4.0/',
    );
    expect(about).not.toHaveTextContent('@');
    expect(about).toHaveStyle({
      top: '50%',
      left: '50%',
      transform: 'translate(-50%, -50%)',
    });
    const aboutStyle = window.getComputedStyle(about);
    expect(aboutStyle.maxWidth).toBe('calc(100% - 32px)');
    const aboutTitle = within(about).getByRole('heading', {
      name: 'About Trail Planner',
    });
    const aboutTitleStyle = window.getComputedStyle(aboutTitle);
    expect(aboutTitleStyle.paddingLeft).toBe('16px');
    expect(aboutTitleStyle.paddingTop).toBe('12px');
    expect(aboutTitleStyle.paddingBottom).toBe('12px');
    expect(aboutTitleStyle.paddingRight).toBe('48px');

    const aboutContent = aboutTitle.nextElementSibling;
    expect(aboutContent).not.toBeNull();
    if (aboutContent === null) {
      throw new Error('Expected About content to follow its title.');
    }
    const aboutContentStyle = window.getComputedStyle(aboutContent);
    expect(aboutContentStyle.paddingLeft).toBe('16px');
    expect(aboutContentStyle.paddingTop).toBe('0px');
    expect(aboutContentStyle.paddingBottom).toBe('12px');
    expect(aboutContentStyle.paddingRight).toBe('16px');

    expect(
      within(about).getByRole('button', { name: 'Close site information' }),
    ).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(about).not.toBeInTheDocument();
    await waitFor(() => {
      expect(aboutButton).toHaveFocus();
    });
  });
  it('deduplicates a custom vector attribution that already credits OpenStreetMap', async () => {
    const configuredMapProviders = services.mapProviderConfiguration;
    if (configuredMapProviders.status !== 'valid') {
      throw new Error('Expected configured map providers');
    }
    setServices({
      ...services,
      mapProviderConfiguration: {
        status: 'valid',
        value: {
          ...configuredMapProviders.value,
          vector: {
            ...configuredMapProviders.value.vector,
            attribution:
              '<a href="https://openfreemap.org/">OpenFreeMap</a> · <a href="https://openmaptiles.org/">© OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>',
          },
        },
      },
    });
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'About this site' }));

    const about = screen.getByRole('dialog', {
      name: 'About Trail Planner',
    });
    expect(
      within(about).getByText(
        'OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors',
      ),
    ).toBeVisible();
  });

  it('shares the visible Sentinel image and 3D camera until excluded and remembers the choice', async () => {
    const user = userEvent.setup();
    mapLayerStore.setState({
      selectedScene: syntheticSatelliteScene(
        'selected-while-rendering',
        '2026-07-20T10:12:00.000Z',
      ),
    });
    services.mapDiagnostics.update({
      ...new FakeMapFacade().snapshot,
      terrainMode: 'terrain',
      camera: {
        longitude: 44.8,
        latitude: 41.7,
        zoom: 12.35,
        bearing: 18.12,
        pitch: 35.56,
      },
    });
    renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = screen.getByRole('dialog', { name: 'Share' });
    const link = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: 'Link',
    });
    const sentinel = within(dialog).getByRole('checkbox', { name: 'Sentinel-2 image' });
    const camera = within(dialog).getByRole('checkbox', { name: '3D camera' });
    await waitFor(() => {
      expect(sentinel).toBeChecked();
    });
    expect(camera).toBeChecked();
    expect(camera).toHaveAccessibleDescription(
      '3D terrain with bearing 18° and pitch 36°.',
    );
    expect(
      within(dialog).getByRole('checkbox', { name: 'Satellite layer' }),
    ).toBeDisabled();
    let url = new URL(link.value);
    expect(url.searchParams.get('scene')).toBe(
      'sentinel-2-l2a:selected-while-rendering',
    );
    expect(url.searchParams.get('view')).toBe('3d');
    expect(url.searchParams.get('bearing')).toBe('18.12');
    expect(url.hash).toBe('#satellite');

    await user.click(sentinel);
    await user.click(camera);
    url = new URL(link.value);
    expect(url.searchParams.get('scene')).toBeNull();
    expect(url.searchParams.get('view')).toBe('2d');
    expect(url.searchParams.get('bearing')).toBeNull();
    await waitFor(async () => {
      await expect(services.database.loadMapSharePreferences()).resolves.toEqual({
        includeSatelliteLayer: true,
        includeSentinelImage: false,
        include3dCamera: false,
      });
    });
  });

  it('shares the visible satellite basemap by name once the stored exclusion is lifted', async () => {
    const user = userEvent.setup();
    // The shell restores stored layer preferences on mount, so store the basemap too.
    const stored = await services.database.loadMapLayerPreferences();
    const visibility = { ...stored.visibility, 'bing-satellite': true };
    await services.database.saveMapLayerPreferences({ ...stored, visibility });
    mapLayerStore.setState({ visibility });
    await services.database.saveMapSharePreferences({
      includeSatelliteLayer: false,
      includeSentinelImage: true,
      include3dCamera: true,
    });
    services.mapDiagnostics.update(new FakeMapFacade().snapshot);
    renderWorkspaceShell();

    await user.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = screen.getByRole('dialog', { name: 'Share' });
    const basemap = within(dialog).getByRole('checkbox', { name: 'Satellite layer' });
    const link = within(dialog).getByRole<HTMLInputElement>('textbox', {
      name: 'Link',
    });
    // The link waits for the stored exclusion instead of starting from defaults.
    await waitFor(() => {
      expect(basemap).toBeEnabled();
    });
    expect(basemap).not.toBeChecked();
    expect(basemap).toHaveAccessibleDescription('Bing Aerial');
    expect(new URL(link.value).searchParams.get('base')).toBeNull();

    await user.click(basemap);
    expect(new URL(link.value).searchParams.get('base')).toBe('bing-satellite');
  });

  it('shows a shared selected-scene card before the map viewport or raster is ready', async () => {
    window.history.replaceState(null, '', '/#satellite');
    const selectedScene = syntheticSatelliteScene(
      'shared-before-raster',
      '2026-07-20T10:12:00.000Z',
    );
    mapLayerStore.setState({
      selectedScene,
      appliedImagery: {
        status: 'loading',
        sceneKey: 'sentinel-2-l2a:shared-before-raster',
        previousSceneKey: null,
        stage: 'preparing',
        startedAt: 1,
      },
    });
    useUiStore.setState({ activeTab: 'satellite' });

    renderWorkspaceShell();

    expect(await screen.findByText('Product S2A_shared-before-raster')).toBeVisible();
    expect(screen.getByText(/Applying true-color imagery/)).toBeVisible();
  });

  it('hides hiking paths in ski mode without changing their saved choice', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Layers' }));

    expect(screen.getByRole('checkbox', { name: 'Hiking paths' })).toBeChecked();
    const skiMode = screen.getByRole('checkbox', { name: 'Ski mode' });
    expect(skiMode).not.toBeChecked();
    expect(screen.getAllByText('Runs, lifts, and toilets')[0]).toBeVisible();
    act(() => {
      mapLayerStore.setState((state) => ({
        visibility: { ...state.visibility, 'ski-runs': true },
      }));
    });
    // Ski mode hides paths without rewriting their saved choice; Area patterns stay.
    const hikingPaths = screen.getByRole('checkbox', { name: 'Hiking paths' });
    expect(skiMode).toBeChecked();
    expect(hikingPaths).toBeDisabled();
    expect(hikingPaths).not.toBeChecked();
    expect(
      screen.getByText(
        'Hidden in ski mode; your setting will be restored when you turn it off.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Area patterns' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Area patterns' })).not.toHaveAttribute(
      'disabled',
    );
    expect(mapLayerStore.getState().visibility['hiking-paths']).toBe(true);
    act(() => {
      mapLayerStore.setState((state) => ({
        visibility: { ...state.visibility, 'ski-runs': false },
      }));
    });
    expect(hikingPaths).toBeChecked();
    expect(screen.getByText('Paths, tracks, footways, and steps.')).toBeVisible();
  });

  it('navigates the contextual feature panels without covering the map', async () => {
    const user = userEvent.setup();
    services.mapViewport.update(testViewport);
    renderWorkspaceShell();

    expect(
      screen.getByRole('heading', { name: 'Satellite imagery', level: 1 }),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'More satellite actions' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search images' })).toBeEnabled();
    expect(screen.getByRole('heading', { name: 'Settings', level: 3 })).toBeVisible();
    expect(screen.getByLabelText('Fake map')).toHaveTextContent('Local map ready');

    expect(screen.queryByRole('tab', { name: 'Plan' })).not.toBeInTheDocument();
    expect(
      screen
        .getAllByRole('tab')
        .map((tab) => tab.getAttribute('aria-label') ?? tab.textContent),
    ).toEqual(['Tracks', 'Markers', 'Layers', 'Satellite', 'Weather']);
    expect(screen.getByRole('button', { name: 'User' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Tracks' })).not.toHaveAttribute(
      'aria-disabled',
    );
    expect(screen.getByRole('tab', { name: 'Markers' })).not.toHaveAttribute(
      'aria-disabled',
    );
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    expect(screen.getByRole('heading', { name: 'Tracks', level: 1 })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Browse track file' })).toBeEnabled();
    expect(screen.getByText('Drop GPX, FIT, or KML here')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Create GPX' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Markers' }));
    expect(await screen.findByRole('heading', { name: 'Markers' })).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Sort markers. Current: Newest' }),
    ).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Layers' }));
    const layersTools = screen.getByRole('complementary', { name: 'Layers tools' });
    expect(
      within(layersTools).getByRole('heading', { name: 'Weather', level: 3 }),
    ).toBeVisible();
    expect(
      within(layersTools).getByRole('checkbox', { name: 'Open Weather tab' }),
    ).toBeEnabled();
    expect(
      screen.queryByRole('heading', { name: 'Map visibility' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Satellites', level: 3 })).toBeVisible();
    expect(
      screen.getByRole('heading', {
        name: 'Copernicus Sentinel-2 via Earth Search',
        level: 4,
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('heading', {
        name: 'OpenStreetMap via OpenFreeMap + OSM Shortbread',
      }),
    ).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Natural features' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Restricted areas' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'OSM detail' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Hiking paths' })).toBeChecked();
    const openStreetMapSection = screen
      .getByRole('heading', { name: 'OpenStreetMap via OpenFreeMap + OSM Shortbread' })
      .closest('section');
    expect(openStreetMapSection).not.toBeNull();
    if (openStreetMapSection === null) return;
    expect(
      within(openStreetMapSection).getByRole('slider', { name: 'Opacity' }),
    ).toHaveValue('100');
    expect(
      within(openStreetMapSection).getByRole('slider', { name: 'Opacity' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: 'Google satellite imagery' }),
    ).toBeEnabled();
    expect(
      screen.getByRole('checkbox', { name: 'Google satellite imagery' }),
    ).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'NAPR Orthophoto' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'NAPR Orthophoto' })).not.toBeChecked();
    expect(
      screen.getByText(
        'Newest available NAPR orthophoto: 2025, then 2020, then 2016–2017.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Satellite imagery' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Relief shading' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Elevation isolines' })).toBeChecked();
    expect(screen.queryByText(/<a href=/u)).not.toBeInTheDocument();
    await user.click(
      within(layersTools).getByRole('checkbox', { name: 'Open Weather tab' }),
    );
    expect(window.location.hash).toBe('#weather');
    expect(screen.getByRole('tab', { name: 'Weather' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Show weather map' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Satellite' }));
    expect(window.location.hash).toBe('#satellite');
    expect(
      screen.getByRole('heading', { name: 'Satellite imagery', level: 1 }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Search images' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'L1C' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'L2A' })).not.toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Maximum cloud' })).toHaveValue('50');
    expect(screen.getByLabelText('Sentinel acquisition calendar')).toBeVisible();
    const acquisitionCalendar = screen.getByRole('grid', { name: 'July 2026' });
    expect(within(acquisitionCalendar).getAllByRole('columnheader')).toHaveLength(7);
    expect(within(acquisitionCalendar).getAllByRole('gridcell')).toHaveLength(31);
    expect(
      screen.getByRole('gridcell', { name: 'Jul 1, 2026, no loaded imagery' }),
    ).toHaveStyle({ height: '40px' });
    const searchAreaSource = screen.getByRole('combobox', {
      name: 'Search area source',
    });
    expect(searchAreaSource).toHaveTextContent('Point');
    expect(searchAreaSource).toHaveTextContent('42.5000, 44.5000');
    const satelliteRender = screen.getByRole('combobox', {
      name: 'Satellite render',
    });
    expect(
      searchAreaSource.compareDocumentPosition(satelliteRender) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(searchAreaSource);
    expect(screen.getByRole('option', { name: 'Point' })).toBeVisible();
    expect(screen.queryByRole('option', { name: 'Custom' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Marker' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.queryByTestId('elevation-panel')).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Imported tracks will stay in this browser/u),
    ).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('tab', { name: 'Weather' }));
    expect(window.location.hash).toBe('#weather');
    expect(screen.getByRole('heading', { name: 'Weather', level: 1 })).toBeVisible();
    expect(screen.getByText('Select a forecast point')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Select forecast point' })).toBeVisible();
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(false);
    expect(mapInteractionStore.getState().weatherForecastRequest).toBeNull();
  });

  it('shows typed map-layer, terrain, and weather problems in the Layers panel', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('tab', { name: 'Layers' }));
    const layersTools = screen.getByRole('complementary', { name: 'Layers tools' });

    act(() => {
      mapLayerStore.setState((state) => ({
        layerProblem: {
          code: 'satellite-imagery-failed',
          problem: { code: 'tile-failed', reason: 'http-server', httpStatus: 503 },
        },
        terrainOverlays: { ...state.terrainOverlays, problem: 'contours-failed' },
        weatherMap: { ...state.weatherMap, problem: 'data-unavailable' },
      }));
    });

    expect(
      within(layersTools).getByText(
        'The imagery renderer is temporarily unavailable (HTTP 503). The current map remains usable; retry shortly.',
      ),
    ).toBeVisible();
    expect(
      within(layersTools).getByText(
        'Elevation isolines could not be generated. Relief and the base map remain available.',
      ),
    ).toBeVisible();
    expect(
      within(layersTools).getByText('Open-Meteo weather map data is unavailable.'),
    ).toBeVisible();
  });
  it('retains the loaded Weather forecast across workspace navigation', async () => {
    const user = userEvent.setup();
    const execute = vi.spyOn(services.pointWeatherForecast, 'execute');
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Weather' }));
    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });
    const location = await screen.findByRole('button', {
      name: 'Center map on forecast location',
    });
    expect(within(location).getByText('41.71510, 44.82710')).toBeVisible();
    expect(within(location).getByText('1,234 m')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: 'Satellite' }));
    expect(
      screen.getByRole('heading', { name: 'Satellite imagery', level: 1 }),
    ).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Weather' }));

    const retainedLocation = screen.getByRole('button', {
      name: 'Center map on forecast location',
    });
    expect(within(retainedLocation).getByText('41.71510, 44.82710')).toBeVisible();
    expect(within(retainedLocation).getByText('1,234 m')).toBeVisible();
    expect(execute).toHaveBeenCalledOnce();
  });
  it('links the selected Weather point to Meteoblue and Windy forecasts', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Weather' }));
    const selectPointButton = screen.getByRole('button', {
      name: 'Select forecast point',
    });
    const forecastLinksButton = screen.getByRole('button', {
      name: 'More weather actions',
    });
    expect(forecastLinksButton).toBeDisabled();
    expect(
      selectPointButton.compareDocumentPosition(forecastLinksButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });
    await screen.findByRole('button', {
      name: 'Center map on forecast location',
    });

    expect(forecastLinksButton).toBeEnabled();
    await user.click(forecastLinksButton);

    const meteoblueLink = screen.getByRole('menuitem', {
      name: 'Open meteoblue.com',
    });
    const windyLink = screen.getByRole('menuitem', {
      name: 'Open windy.com',
    });
    expect(meteoblueLink).toHaveAttribute(
      'href',
      'https://www.meteoblue.com/en/weather/week/41.7151N44.8271E',
    );
    expect(windyLink).toHaveAttribute('href', 'https://www.windy.com/41.7151/44.8271');
    expect(meteoblueLink.querySelector('svg')).not.toBeNull();
    expect(windyLink.querySelector('svg')).not.toBeNull();
    for (const link of screen.getAllByRole('menuitem')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });
  it('shows a nearby POI in the Weather header and centers the map from it', async () => {
    const user = userEvent.setup();
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Weather' }));
    act(() => {
      requestWeatherForecast(
        { longitude: 44.8073, latitude: 41.6918 },
        'Narikala Fortress',
      );
    });

    const location = await screen.findByRole('button', {
      name: 'Center map on forecast location',
    });
    expect(within(location).getByText('Narikala Fortress')).toBeVisible();
    expect(within(location).queryByText('41.69180, 44.80730')).not.toBeInTheDocument();
    expect(within(location).getByText('1,234 m')).toBeVisible();

    await user.click(location);
    expect(mapInteractionStore.getState().navigationCommand).toMatchObject({
      target: { longitude: 44.8073, latitude: 41.6918 },
    });
  });
  it('refreshes the selected Weather point from the header without leaving point selection', async () => {
    const user = userEvent.setup();
    const execute = vi.spyOn(services.pointWeatherForecast, 'execute');
    renderWorkspaceShell();

    await user.click(screen.getByRole('tab', { name: 'Weather' }));
    const refreshButton = screen.getByRole('button', { name: 'Refresh forecast' });
    expect(refreshButton).toBeDisabled();
    act(() => {
      requestWeatherForecast(
        { longitude: 44.8073, latitude: 41.6918 },
        'Narikala Fortress',
      );
    });
    await screen.findByRole('button', { name: 'Center map on forecast location' });
    expect(execute).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'Select forecast point' }));
    await user.click(refreshButton);

    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expect(mapInteractionStore.getState().weatherPointSelectionActive).toBe(true);
    expect(execute.mock.calls[1]?.[0]).toEqual(execute.mock.calls[0]?.[0]);
    const location = await screen.findByRole('button', {
      name: 'Center map on forecast location',
    });
    expect(within(location).getByText('Narikala Fortress')).toBeVisible();
  });
  it('lists marker weather days in forecast order and refreshes every marker', async () => {
    await services.database.saveWeatherIntervalPreferences({
      weekdays: [0, 6],
      period: { kind: 'day' },
      showOnMap: false,
    });
    await services.database.saveSavedMarker({
      schemaVersion: SAVED_MARKER_SCHEMA_VERSION,
      id: 'summit',
      name: 'Summit',
      normalizedName: 'summit',
      coordinate: [44.8271, 41.7151],
      elevationMeters: 1_234,
      iconKey: 'place',
      colorKey: 'blue',
      createdAt: '2026-07-11T00:00:00.000Z',
      updatedAt: '2026-07-11T00:00:00.000Z',
    });
    useUiStore.setState({ activeTab: 'markers' });
    // The browser is already on Sunday while the forecast-local calendar starts Saturday.
    vi.spyOn(services.clock, 'now').mockReturnValue(new Date(2026, 6, 19, 12));
    const user = userEvent.setup();
    const execute = vi.spyOn(services.pointWeatherForecast, 'execute');
    renderWorkspaceShell();

    const forecastName = 'Open Sat weather for Summit: 20 °C, 0 mm precipitation';
    await screen.findByRole('button', { name: forecastName });
    expect(
      screen.getByRole('button', {
        name: 'Marker weather settings. Forecast days: Sat, Sun',
      }),
    ).toBeVisible();
    expect(execute).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'Refresh marker weather' }));

    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByRole('button', { name: forecastName })).toBeVisible();
  });
  function setupMosaic() {
    const mapLayers = services.mapLayers;
    const searchSatelliteMosaic = services.searchSatelliteMosaic;
    expect(mapLayers).not.toBeNull();
    expect(searchSatelliteMosaic).not.toBeNull();
    if (mapLayers === null || searchSatelliteMosaic === null)
      throw new Error('Expected Mosaic services.');
    const scene = syntheticSatelliteScene('mosaic-scene', '2026-07-17T10:12:00.000Z');
    const result: SatelliteMosaicResult = {
      scenes: [scene],
      coveragePercent: 100,
      oldestAcquisitionDate: '2026-07-17',
      archiveExhausted: false,
    };
    services.mapViewport.settle(testViewport);
    services.mapDiagnostics.update({
      ...new FakeMapFacade().snapshot,
      lifecycle: 'ready',
      terrainMode: 'flat',
    });
    const clearMosaic = vi.spyOn(mapLayers, 'clearMosaic').mockImplementation(() => {
      mapLayerStore.setState({ appliedMosaic: { status: 'empty' } });
      return { status: 'success' };
    });
    vi.spyOn(mapLayers, 'clearScene').mockReturnValue({ status: 'success' });
    vi.spyOn(mapLayers, 'beginMosaic').mockImplementation((selectedDate) => {
      mapLayerStore.setState({
        appliedMosaic: {
          status: 'loading',
          selectedDate,
          sceneKeys: [],
          coveragePercent: 0,
          oldestAcquisitionDate: null,
          renderProgress: null,
        },
      });
      return { status: 'success' };
    });
    const applyMosaic = vi
      .spyOn(mapLayers, 'applyMosaic')
      .mockImplementation((_scenes, _viewport, selectedDate) => {
        mapLayerStore.setState({
          appliedMosaic: {
            status: 'ready',
            selectedDate,
            sceneKeys: ['sentinel-2-l2a:mosaic-scene'],
            coveragePercent: 100,
            oldestAcquisitionDate: '2026-07-17',
          },
        });
        return Promise.resolve({ status: 'success' });
      });
    const firstSearch = deferred<SatelliteMosaicResult>();
    const search = vi
      .spyOn(searchSatelliteMosaic, 'execute')
      .mockImplementationOnce(() => firstSearch.promise)
      .mockResolvedValue(result);
    return { applyMosaic, clearMosaic, firstSearch, result, search, scene };
  }

  async function renderReadyMosaic(selectedDate = 'Jul 17, 2026') {
    const setup = setupMosaic();
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('button', { name: 'Mosaic' }));
    await user.click(screen.getByRole('gridcell', { name: selectedDate }));
    await user.click(screen.getByRole('button', { name: 'Show mosaic' }));
    await waitFor(() => {
      expect(setup.search).toHaveBeenCalledTimes(1);
    });
    setup.firstSearch.resolve(setup.result);
    await waitFor(() => {
      expect(setup.applyMosaic).toHaveBeenCalledTimes(1);
    });
    return { ...setup, user };
  }

  it('enters Mosaic and cancels a superseded date search', async () => {
    const { clearMosaic, search, scene } = setupMosaic();
    const user = userEvent.setup();
    renderWorkspaceShell();
    await user.click(screen.getByRole('button', { name: 'Mosaic' }));
    await user.click(screen.getByRole('gridcell', { name: 'Jul 17, 2026' }));
    await user.click(screen.getByRole('button', { name: 'Show mosaic' }));
    await waitFor(() => {
      expect(search).toHaveBeenCalledTimes(1);
    });
    const firstSignal = search.mock.calls[0]?.[1];
    expect(screen.getByText('Searching Sentinel archive…')).toBeVisible();
    await user.click(screen.getByRole('gridcell', { name: 'Jul 18, 2026' }));
    expect(firstSignal?.aborted).toBe(true);
    expect(clearMosaic).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Show mosaic' }));
    await waitFor(() => {
      expect(search).toHaveBeenCalledTimes(2);
      expect(search).toHaveBeenLastCalledWith(
        { viewport: testViewport, selectedDate: '2026-07-18', productLevel: 'L2A' },
        expect.any(AbortSignal),
      );
    });
    await waitFor(() => {
      expect(mapLayerStore.getState().appliedMosaic).toMatchObject({
        status: 'ready',
        selectedDate: '2026-07-18',
        sceneKeys: ['sentinel-2-l2a:' + scene.id],
      });
    });
  });

  it('refreshes a ready Mosaic after an off-pane viewport change', async () => {
    const { applyMosaic, search, user } = await renderReadyMosaic('Jul 18, 2026');
    const refreshedViewport = {
      bounds: { west: 44.2, south: 42.1, east: 44.8, north: 42.7 },
      center: { longitude: 44.5, latitude: 42.4 },
      zoom: 8,
    } as const;
    await user.click(screen.getByRole('tab', { name: 'Tracks' }));
    act(() => {
      services.mapViewport.markMoving();
    });
    act(() => {
      services.mapViewport.settle(refreshedViewport);
    });
    await waitFor(() => {
      expect(search).toHaveBeenCalledTimes(2);
      expect(applyMosaic).toHaveBeenLastCalledWith(
        expect.any(Array),
        refreshedViewport,
        '2026-07-18',
        expect.any(AbortSignal),
      );
    });
    await user.click(screen.getByRole('tab', { name: 'Layers' }));
    expect(screen.getByRole('checkbox', { name: 'Satellite imagery' })).toBeChecked();
    await user.click(screen.getByRole('tab', { name: 'Satellite' }));
    expect(screen.getByText('Coverage: 100.0%')).toBeVisible();
    expect(screen.getByText('Rendered images: 1')).toBeVisible();
    expect(screen.getByText('Date range: Jul 17, 2026 to Jul 18, 2026')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mosaic' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('clears Mosaic before starting a new date range', async () => {
    const { clearMosaic, user } = await renderReadyMosaic();
    await user.click(screen.getByRole('button', { name: 'Mosaic' }));
    expect(clearMosaic).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Mosaic' }));
    expect(screen.getByRole('button', { name: 'Show mosaic' })).toBeDisabled();
    expect(screen.getByRole('gridcell', { name: 'Jul 17, 2026' })).not.toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(mapLayerStore.getState().appliedMosaic).toMatchObject({ status: 'empty' });
  });
});
