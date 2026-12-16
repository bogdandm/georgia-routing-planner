import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_WEATHER_MODEL,
  type PointWeatherForecast,
  type PointSnowpackDay,
} from '@/application/weather/GetPointWeatherForecast';
import {
  PointWeatherForecastError,
  type SnowGrid,
} from '@/application/ports/WeatherForecastGateway';
import { SnowModelDialog } from '@/presentation/weather/SnowModelDialog';
import { RuntimeServicesProvider } from '@/bootstrap/RuntimeServicesProvider';
import { activateAppLocale } from '@/presentation/localization/appI18n';
import {
  mapInteractionStore,
  requestWeatherForecast,
  resetMapInteractionStore,
} from '@/presentation/map/mapInteractionStore';
import { WeatherPanel } from '@/presentation/weather/WeatherPanel';
import { weatherResumeRetryDelayMs } from '@/presentation/weather/useWeatherRetryOnResume';
import { createAppTheme } from '@/presentation/theme/createAppTheme';
import { appColors } from '@/presentation/theme/appColors';
import { createTestServices } from '@test/helpers/createTestServices';
import { renderWithI18n } from '@test/helpers/renderWithI18n';

function renderPanel(
  services = createTestServices(),
  onSelectedPointChange: Parameters<
    typeof WeatherPanel
  >[0]['onSelectedPointChange'] = () => undefined,
) {
  return {
    services,
    ...renderWithI18n(
      <RuntimeServicesProvider services={services}>
        <ThemeProvider theme={createAppTheme()}>
          <WeatherPanel
            sidebarCollapsed={false}
            onSelectedPointChange={onSelectedPointChange}
          />
        </ThemeProvider>
      </RuntimeServicesProvider>,
    ),
  };
}

async function testForecast(): Promise<PointWeatherForecast> {
  const services = createTestServices();
  return services.pointWeatherForecast.execute(
    {
      coordinate: { longitude: 44.8271, latitude: 41.7151 },
      model: DEFAULT_WEATHER_MODEL,
    },
    new AbortController().signal,
  );
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: ((value: T) => void) | undefined;
  let rejectPromise: ((reason: unknown) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  if (resolvePromise === undefined || rejectPromise === undefined) {
    throw new Error('Deferred promise initialization failed.');
  }
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function setPageVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('WeatherPanel', () => {
  beforeEach(() => {
    activateAppLocale('en');
    resetMapInteractionStore();
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('starts with map selection guidance and no attribution footer', () => {
    renderPanel();

    expect(screen.getByText('Select a forecast point')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Use the header action, then click the map to load its ECMWF IFS forecast.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Weather data by Open-Meteo' }),
    ).not.toBeInTheDocument();
  });

  it('shows the current hour, next 24 local slots, derived days, and attribution', async () => {
    const baseline = await testForecast();
    const hourly = baseline.hourly.map((hour, index) => ({
      ...hour,
      precipitationMm:
        index === 18
          ? 99
          : index === 19
            ? 0.2
            : index === 20
              ? 1.2
              : index === 21
                ? 8.6
                : 0,
    }));
    const current = hourly[18];
    if (current === undefined) throw new Error('Expected a current-hour fixture.');
    const forecast: PointWeatherForecast = {
      ...baseline,
      current,
      hourly,
      days: baseline.days.map((day, index) =>
        index === 0
          ? {
              ...day,
              day: {
                ...day.day,
                temperatureMinCelsius: 7,
                temperatureMaxCelsius: 24,
                windSpeedMinMetresPerSecond: 1,
                windSpeedMaxMetresPerSecond: 5,
                windGustsMinMetresPerSecond: 3,
                windGustsMaxMetresPerSecond: 8,
                precipitationMm: 1.25,
                status: {
                  ...day.day.status,
                  primary: {
                    ...day.day.status.primary,
                    sky: 'overcast',
                    precipitation: 'rain',
                    icon: {
                      ...day.day.status.primary.icon,
                      phenomenon: 'rain',
                    },
                  },
                  visibility: {
                    level: 'fog',
                    period: 'morning',
                    icon: 'fog',
                  },
                },
              },
              night: {
                ...day.night,
                temperatureMinCelsius: -3,
                temperatureMaxCelsius: 8,
                windSpeedMinMetresPerSecond: 1,
                windSpeedMaxMetresPerSecond: 6,
                windGustsMinMetresPerSecond: 2,
                windGustsMaxMetresPerSecond: 8,
                precipitationMm: 2.5,
                status: {
                  ...day.night.status,
                  visibility: {
                    level: 'fog',
                    period: 'overnight',
                    icon: 'fog',
                  },
                },
              },
            }
          : day,
      ),
    };
    const services = createTestServices();
    const execute = vi
      .spyOn(services.pointWeatherForecast, 'execute')
      .mockResolvedValue(forecast);
    renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });

    expect(
      await screen.findByRole('region', {
        name: 'Current, day, and night summary',
      }),
    ).toBeInTheDocument();
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[0]).toEqual({
      coordinate: { longitude: 44.8271, latitude: 41.7151 },
      model: 'ecmwf_ifs',
      snowpack: true,
    });
    expect(mapInteractionStore.getState().weatherMapForecastMarker).toMatchObject({
      coordinate: { longitude: 44.8271, latitude: 41.7151 },
      isDay: true,
    });
    expect(screen.queryByText(/All times:/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/Click another map point/u)).not.toBeInTheDocument();
    const summary = screen.getByRole('region', {
      name: 'Current, day, and night summary',
    });
    const currentSummary = within(summary).getByRole('article', {
      name: 'Now · next 3 h forecast',
    });
    expect(
      within(currentSummary).getByLabelText('Now · next 3 h: Clear'),
    ).toBeInTheDocument();
    expect(within(currentSummary).getByText('Saturday, Jul 18 · 18:00')).toBeVisible();
    expect(within(currentSummary).getByText('Clear')).toBeVisible();
    const currentArtwork = within(currentSummary).getByLabelText(
      'Now · next 3 h: Clear',
    );
    expect(currentArtwork.querySelectorAll('img')).toHaveLength(1);
    expect(currentArtwork.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('/monochrome/clear-day.svg'),
    );
    expect(currentArtwork.querySelectorAll('svg')).toHaveLength(0);
    expect(
      within(currentSummary).getByLabelText(
        'Now · next 3 h wind 3 to 3 metres per second',
      ),
    ).toHaveTextContent(/^3 m\/s$/u);
    expect(
      within(currentSummary).getByLabelText(
        'Now · next 3 h gusts 4 to 4 metres per second',
      ),
    ).toHaveTextContent('4 m/s');
    expect(
      within(currentSummary).getByLabelText(
        'Now · next 3 h precipitation 0 millimetres',
      ),
    ).toHaveTextContent('0 mm');
    const daySummary = within(summary).getByRole('article', { name: 'Day forecast' });
    const nightSummary = within(summary).getByRole('article', {
      name: 'Night forecast',
    });
    expect(daySummary).toBeVisible();
    expect(nightSummary).toBeVisible();
    expect(within(daySummary).getByText('Day')).toBeVisible();
    expect(within(nightSummary).getByText('Night')).toBeVisible();
    const daySummaryArtwork = within(daySummary).getByLabelText('Day: Rain');
    const nightSummaryArtwork = within(nightSummary).getByLabelText('Fog overnight');
    expect(daySummaryArtwork.querySelectorAll('img')).toHaveLength(1);
    expect(daySummaryArtwork.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('/monochrome/mostly-clear-day-rain.svg'),
    );
    expect(daySummaryArtwork.querySelector('img')).toHaveAttribute('width', '44');
    expect(daySummaryArtwork.querySelector('img')).toHaveAttribute('height', '44');
    expect(daySummaryArtwork.querySelectorAll('svg')).toHaveLength(0);
    expect(nightSummaryArtwork.querySelectorAll('img')).toHaveLength(1);
    expect(nightSummaryArtwork.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('/monochrome/mostly-clear-night-fog.svg'),
    );
    expect(nightSummaryArtwork.querySelector('img')).toHaveAttribute('width', '44');
    expect(nightSummaryArtwork.querySelector('img')).toHaveAttribute('height', '44');
    expect(nightSummaryArtwork.querySelectorAll('svg')).toHaveLength(0);
    expect(within(daySummary).getByText('Rain')).toBeInTheDocument();
    expect(within(nightSummary).getByText('Clear')).toBeInTheDocument();
    expect(within(daySummary).queryByText('Wind')).not.toBeInTheDocument();
    expect(within(daySummary).queryByText('Gusts')).not.toBeInTheDocument();
    expect(
      within(daySummary).getByLabelText('Day wind 1 to 5 metres per second'),
    ).toHaveTextContent('1…5 m/s');
    expect(
      within(daySummary).getByLabelText('Day gusts 3 to 8 metres per second'),
    ).toHaveTextContent('3…8 m/s');
    expect(
      within(daySummary).getByLabelText('Day precipitation 1.25 millimetres'),
    ).toHaveTextContent('1.3 mm');
    expect(screen.queryByLabelText('Feels like')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Cloud')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Visibility')).not.toBeInTheDocument();

    const hourlyTable = screen.getByRole('table', { name: 'Hourly forecast' });
    expect(within(hourlyTable).getAllByRole('row')).toHaveLength(8);
    expect(within(hourlyTable).getAllByRole('columnheader')).toHaveLength(24);
    expect(
      within(hourlyTable).getByRole('columnheader', {
        name: '2026-07-18T18:00 local time',
      }),
    ).toHaveTextContent('Sat');
    expect(
      within(hourlyTable).getByRole('columnheader', {
        name: '2026-07-19T17:00 local time',
      }),
    ).toHaveTextContent('17:00');
    expect(
      within(hourlyTable).queryByRole('rowheader', { name: /direction/iu }),
    ).toBeNull();

    const scrollBy = vi.fn();
    Object.defineProperties(hourlyTable, {
      clientWidth: { configurable: true, value: 400 },
      scrollLeft: { configurable: true, value: 0, writable: true },
      scrollWidth: { configurable: true, value: 1_024 },
      scrollBy: { configurable: true, value: scrollBy },
    });
    fireEvent.scroll(hourlyTable);
    const forwardButton = screen.getByRole('button', {
      name: 'Scroll hourly forecast forward',
    });
    expect(forwardButton).toBeEnabled();
    fireEvent.click(forwardButton);
    expect(scrollBy).toHaveBeenCalledWith({ left: 240, behavior: 'smooth' });

    const dailyList = screen.getByRole('list', { name: 'Seven-day forecast' });
    const dailyRows = within(dailyList).getAllByRole('listitem');
    expect(dailyRows).toHaveLength(7);
    const firstDailyRow = dailyRows[0];
    if (firstDailyRow === undefined) throw new Error('Expected the first daily row.');
    const secondDailyRow = dailyRows[1];
    if (secondDailyRow === undefined) throw new Error('Expected the second daily row.');
    const saturdayDate = within(
      within(firstDailyRow).getByRole('group', { name: 'Sat, Jul 18' }),
    ).getByText('Sat').parentElement;
    const sundayDate = within(
      within(secondDailyRow).getByRole('group', { name: 'Sun, Jul 19' }),
    ).getByText('Sun').parentElement;
    expect(saturdayDate).toHaveStyle({
      backgroundColor: appColors.tag.orange.background,
      color: appColors.tag.orange.foreground,
    });
    expect(sundayDate).toHaveStyle({
      backgroundColor: appColors.tag.orange.background,
      color: appColors.tag.orange.foreground,
    });
    const dayForecast = within(firstDailyRow).getByRole('article', {
      name: 'Day forecast',
    });
    const nightForecast = within(firstDailyRow).getByRole('article', {
      name: 'Night forecast',
    });
    expect(within(firstDailyRow).queryByText('Day')).not.toBeInTheDocument();
    expect(within(firstDailyRow).queryByText('Night')).not.toBeInTheDocument();
    const dayForecastArtwork = within(dayForecast).getByLabelText('Day: Rain');
    const nightForecastArtwork = within(nightForecast).getByLabelText('Fog overnight');
    expect(dayForecastArtwork.querySelectorAll('img')).toHaveLength(1);
    expect(dayForecastArtwork.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('/monochrome/mostly-clear-day-rain.svg'),
    );
    expect(dayForecastArtwork.querySelector('img')).toHaveAttribute('width', '36');
    expect(dayForecastArtwork.querySelector('img')).toHaveAttribute('height', '36');
    expect(dayForecastArtwork.querySelectorAll('svg')).toHaveLength(0);
    expect(nightForecastArtwork.querySelectorAll('img')).toHaveLength(1);
    expect(nightForecastArtwork.querySelector('img')).toHaveAttribute(
      'src',
      expect.stringContaining('/monochrome/mostly-clear-night-fog.svg'),
    );
    expect(nightForecastArtwork.querySelector('img')).toHaveAttribute('width', '36');
    expect(nightForecastArtwork.querySelector('img')).toHaveAttribute('height', '36');
    expect(nightForecastArtwork.querySelectorAll('svg')).toHaveLength(0);
    expect(
      within(dayForecast).getByLabelText('Day temperature 7 to 24 degrees Celsius'),
    ).toHaveTextContent('7…24 °C');
    expect(
      within(dayForecast).getByLabelText('Day wind 1 to 5 metres per second'),
    ).toHaveTextContent('1…5 m/s');
    expect(
      within(dayForecast).getByLabelText('Day gusts 3 to 8 metres per second'),
    ).toHaveTextContent('3…8 m/s');
    expect(
      within(dayForecast).getByLabelText('Day precipitation 1.25 millimetres'),
    ).toHaveTextContent('1.3 mm');
    expect(
      within(nightForecast).getByLabelText('Night temperature -3 to 8 degrees Celsius'),
    ).toHaveTextContent('-3…8 °C');
    expect(
      within(nightForecast).getByLabelText('Night wind 1 to 6 metres per second'),
    ).toHaveTextContent('1…6 m/s');
    expect(
      within(nightForecast).getByLabelText('Night gusts 2 to 8 metres per second'),
    ).toHaveTextContent('2…8 m/s');
    expect(
      within(nightForecast).getByLabelText('Night precipitation 2.5 millimetres'),
    ).toHaveTextContent('2.5 mm');
    expect(within(dayForecast).getByText('Rain')).toBeVisible();

    expect(screen.getByText('ECMWF IFS · Updated Jul 18, 04:00')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Weather data by Open-Meteo' }),
    ).toHaveAttribute('href', 'https://open-meteo.com/');
  });

  it('summarizes snow depth only for periods with at least one whole centimetre', async () => {
    const baseline = await testForecast();
    const forecast: PointWeatherForecast = {
      ...baseline,
      snowpack: {
        cellElevationMeters: 1_000,
        gridCoordinate: baseline.forecastCoordinate,
        cover: 'seasonal',
        ifsStart: null,
        fresh: [],
        temperatureShiftMinCelsius: -0.04,
        temperatureShiftMaxCelsius: 0,
        precipitationFactor: 1,
        current: null,
        days: [],
      },
      currentThreeHours: { ...baseline.currentThreeHours, snowDepthMaxCm: 1.2 },
      days: baseline.days.map((day, index) =>
        index === 0
          ? {
              ...day,
              day: { ...day.day, snowDepthMaxCm: 61.6 },
              night: { ...day.night, snowDepthMaxCm: 0.4 },
            }
          : day,
      ),
    };
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue(forecast);
    renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });

    const summary = await screen.findByRole('region', {
      name: 'Current, day, and night summary',
    });
    const currentSummary = within(summary).getByRole('article', {
      name: 'Now · next 3 h forecast',
    });
    expect(within(currentSummary).getByText('Snow depth')).toBeVisible();
    expect(
      within(currentSummary).getByLabelText(
        'Now · next 3 h snow depth up to 1 centimetres',
      ),
    ).toHaveTextContent('1 cm');
    expect(
      within(
        within(summary).getByRole('article', { name: 'Day forecast' }),
      ).getByLabelText('Day snow depth up to 62 centimetres'),
    ).toHaveTextContent('62 cm');
    expect(
      within(
        within(summary).getByRole('article', { name: 'Night forecast' }),
      ).queryByLabelText(/snow depth/u),
    ).not.toBeInTheDocument();

    const dailyList = screen.getByRole('list', { name: 'Seven-day forecast' });
    const firstDailyRow = within(dailyList).getAllByRole('listitem')[0];
    if (firstDailyRow === undefined) throw new Error('Expected the first daily row.');
    expect(
      within(
        within(firstDailyRow).getByRole('article', { name: 'Day forecast' }),
      ).getByLabelText('Day snow depth up to 62 centimetres'),
    ).toHaveTextContent('62 cm');
    expect(
      within(
        within(firstDailyRow).getByRole('article', { name: 'Night forecast' }),
      ).queryByLabelText(/snow depth/u),
    ).not.toBeInTheDocument();
    // Only track cards mark a modelled snow-free period.
    expect(screen.queryByLabelText(/no snow on the ground/u)).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(
        within(currentSummary).getByRole('button', { name: /Show the snow model/u }),
      );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('slider')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Layer density, kg/m³')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/^IFS grid cell at /u)).toHaveTextContent(
      /: 0 °C, precipitation/u,
    );
  });

  const layeredDay: PointSnowpackDay = {
    date: '2026-07-18',
    depthCm: 30,
    waterMm: 60,
    densityKgPerM3: 200,
    layers: [
      { thicknessCm: 10, densityKgPerM3: 400 },
      { thicknessCm: 20, densityKgPerM3: 100 },
    ],
    temperatureMinCelsius: -8,
    temperatureMaxCelsius: -2,
    endTime: '2026-07-18T23:00',
    snowfallMm: 20,
    meltMm: 0,
  };

  const gridCoordinate = { longitude: 44, latitude: 42 };
  const snowpack = {
    cellElevationMeters: 1000,
    gridCoordinate,
    cover: 'seasonal',
    ifsStart: null,
    fresh: [
      { hours: 24, fallenCm: 3, retainedCm: 0 },
      { hours: 72, fallenCm: 8, retainedCm: 0 },
      { hours: 168, fallenCm: 17, retainedCm: 6 },
    ],
    temperatureShiftMinCelsius: -1.17,
    temperatureShiftMaxCelsius: -0.702,
    precipitationFactor: 1.117,
    current: layeredDay,
    days: [layeredDay],
  } as const;

  it.each([
    ['glacier', 'Glacier: only fresh snow is shown.'],
    ['unknown', 'Older snow may remain. Only fresh snow is shown.'],
  ] as const)(
    'shows only fresh snow for %s cover, including zero',
    async (cover, message) => {
      const forecast = await testForecast();
      const services = createTestServices();
      const grid = vi.spyOn(services.snowGrid, 'fetchSnowGrid');
      vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue({
        ...forecast,
        snowpack: { ...snowpack, cover },
        currentThreeHours: {
          ...forecast.currentThreeHours,
          snowDepthMaxCm: null,
          freshSnowMaxCm: 0,
        },
        days: forecast.days.map((day, index) =>
          index === 0
            ? {
                ...day,
                day: { ...day.day, snowDepthMaxCm: null, freshSnowMaxCm: 4 },
                night: { ...day.night, snowDepthMaxCm: null, freshSnowMaxCm: 0 },
              }
            : day,
        ),
      });
      const user = userEvent.setup();
      renderPanel(services);
      act(() => {
        requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
      });
      const current = await screen.findByRole('button', {
        name: 'Now · next 3 h fresh snow remaining from the last 7 days: up to 0 cm. Show the snow model',
      });
      expect(current).toHaveTextContent('Fresh snow left · 7 days');
      for (const section of [
        screen.getByRole('region', { name: 'Current, day, and night summary' }),
        screen.getByRole('list', { name: 'Seven-day forecast' }),
      ]) {
        expect(
          within(section).getByLabelText(
            'Day fresh snow remaining from the last 7 days: up to 4 cm',
          ),
        ).toHaveTextContent('4 cm');
        expect(
          within(section).getByLabelText(
            'Night fresh snow remaining from the last 7 days: up to 0 cm',
          ),
        ).toHaveTextContent('0 cm');
      }
      await user.click(current);
      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByText(message)).toBeVisible();
      const fresh = within(dialog.getByRole('group', { name: 'Fresh snow' }));
      const tile = (label: string) => fresh.getByText(label).parentElement;
      expect(tile('Fresh snow, last day')).toHaveTextContent(
        'Fresh snow, last day3 cm0 cm left',
      );
      expect(tile('Fresh snow, last 3 days')).toHaveTextContent(
        'Fresh snow, last 3 days8 cm0 cm left',
      );
      expect(tile('Fresh snow, last 7 days')).toHaveTextContent(
        'Fresh snow, last 7 days17 cm6 cm left',
      );
      expect(dialog.queryByRole('slider')).not.toBeInTheDocument();
      expect(dialog.queryByText('Snow depth')).not.toBeInTheDocument();
      expect(dialog.queryByText('30 cm')).not.toBeInTheDocument();
      expect(grid).not.toHaveBeenCalled();
    },
  );

  it('opens the report on the longest shorter window without a week of history', async () => {
    const forecast = await testForecast();
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue({
      ...forecast,
      snowpack: {
        ...snowpack,
        cover: 'unknown',
        fresh: snowpack.fresh.filter(({ hours }) => hours < 168),
      },
      currentThreeHours: {
        ...forecast.currentThreeHours,
        snowDepthMaxCm: null,
        freshSnowMaxCm: null,
      },
    });
    const user = userEvent.setup();
    renderPanel(services);
    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });
    const current = await screen.findByRole('button', {
      name: 'Now · next 3 h fresh snow remaining from the last 3 days: up to 0 cm. Show the snow model',
    });
    expect(current).toHaveTextContent('Fresh snow left · 3 days');
    await user.click(current);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Fresh snow, last 3 days').parentElement).toHaveTextContent(
      'Fresh snow, last 3 days8 cm0 cm left',
    );
    expect(dialog.queryByText('Fresh snow, last 7 days')).not.toBeInTheDocument();
  });

  it.each([
    [3, true],
    [0, false],
  ])(
    'keeps a melted seasonal 0 cm reachable only after recent snowfall (%s cm fallen)',
    async (fallenCm, reachable) => {
      const forecast = await testForecast();
      const services = createTestServices();
      vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue({
        ...forecast,
        snowpack: {
          ...snowpack,
          fresh: snowpack.fresh.map((row) => ({ ...row, fallenCm, retainedCm: 0 })),
        },
        currentThreeHours: { ...forecast.currentThreeHours, snowDepthMaxCm: 0 },
      });
      renderPanel(services);
      act(() => {
        requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
      });
      const summary = await screen.findByRole('region', {
        name: 'Current, day, and night summary',
      });
      const name = 'Now · next 3 h snow depth up to 0 centimetres. Show the snow model';
      if (!reachable) {
        expect(
          within(summary).queryByRole('button', { name: /Show the snow model/u }),
        ).not.toBeInTheDocument();
        return;
      }
      const open = within(summary).getByRole('button', { name });
      expect(open).toHaveTextContent('0 cm');
      await userEvent.setup().click(open);
      expect(await screen.findByRole('dialog')).toBeVisible();
    },
  );

  it('cancels the grid comparison on close and keeps the point model after grid failure', async () => {
    const forecast = await testForecast();
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue({
      ...forecast,
      snowpack,
      currentThreeHours: { ...forecast.currentThreeHours, snowDepthMaxCm: 30 },
    });
    const first = deferred<SnowGrid>();
    const grid = vi
      .spyOn(services.snowGrid, 'fetchSnowGrid')
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('offline'));
    const user = userEvent.setup();
    renderPanel(services);
    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });
    const open = await screen.findByRole('button', { name: /Show the snow model/u });
    await user.click(open);
    expect(await screen.findByText('Loading IFS snow depth…')).toBeVisible();
    expect(screen.queryByText('IFS grid')).not.toBeInTheDocument();
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }),
    );
    expect(grid.mock.calls[0]?.[1].aborted).toBe(true);
    await user.click(open);
    expect(await screen.findByText('IFS snow depth unavailable.')).toBeVisible();
    await act(async () => {
      first.resolve({
        cellElevationMeters: 1_000,
        depthsCm: new Map([[layeredDay.endTime, 77]]),
      });
      await first.promise;
    });
    expect(screen.queryByText('IFS grid')).not.toBeInTheDocument();
    expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain(
      '30 cm, 60 mm of water',
    );
  });

  it('opens one physical depth and density section behind the current snow depth', async () => {
    const forecast = await testForecast();
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue({
      ...forecast,
      elevationMeters: 1234,
      currentThreeHours: { ...forecast.currentThreeHours, snowDepthMaxCm: 30 },
      snowpack: {
        ...snowpack,
        days: [
          layeredDay,
          {
            ...layeredDay,
            date: '2026-07-19',
            endTime: '2026-07-19T23:00',
            layers: [...layeredDay.layers].reverse(),
          },
          {
            ...layeredDay,
            date: '2026-07-20',
            layers: [],
            depthCm: 0,
            waterMm: 0,
            densityKgPerM3: null,
            snowfallMm: 0,
            meltMm: 60,
            endTime: '2026-07-20T23:00',
          },
          { ...layeredDay, date: '2026-07-21', endTime: '2026-07-21T00:00', meltMm: 1 },
        ],
      },
    });
    const fetchGrid = vi.spyOn(services.snowGrid, 'fetchSnowGrid').mockResolvedValue({
      cellElevationMeters: 1_000,
      depthsCm: new Map([
        [layeredDay.endTime, 60],
        ['2026-07-19T23:00', 30],
        ['2026-07-21T00:00', 15],
        ['2026-07-21T23:00', 95],
      ]),
    });
    const user = userEvent.setup();
    renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 }, 'Fixture hut');
    });
    await screen.findByRole('button', { name: /Show the snow model/u });
    expect(fetchGrid).not.toHaveBeenCalled();
    await user.click(
      await screen.findByRole('button', {
        name: /^Now · next 3 h snow depth up to \d+ centimetres\. Show the snow model$/u,
      }),
    );

    const dialog = await screen.findByRole('dialog', { name: 'Snow model at 1,234 m' });
    expect(dialog).toHaveAccessibleDescription('Fixture hut · 41.71510, 44.82710');
    expect(await within(dialog).findByText('IFS grid')).toBeVisible();
    expect(fetchGrid.mock.calls.map(([input]) => input)).toEqual([
      { coordinate: gridCoordinate, startDate: '2026-07-18', endDate: '2026-07-21' },
    ]);
    expect(
      within(dialog).getByText('Fresh snow, last 3 days').parentElement,
    ).toHaveTextContent('Fresh snow, last 3 days8 cm0 cm left');
    expect(within(dialog).getByText(/^IFS grid cell at /u)).toHaveTextContent(
      'IFS grid cell at 1,000 m, adjusted to this point: -1.2…-0.7 °C, precipitation ×1.12',
    );
    const season = within(dialog).getByRole('slider', {
      name: 'Day of the snow season',
    });
    expect(season).toHaveAttribute('aria-valuenow', '0');
    expect(season.getAttribute('aria-valuetext')).toMatch(
      /^Sat, Jul 18 · 30 cm, 60 mm of water, 200 kg\/m³ · snowfall 20 mm, melt 0 mm · .+ · IFS grid 60 cm · Layers from ground up: 10 cm · 400 kg\/m³; 20 cm · 100 kg\/m³$/u,
    );
    expect(within(dialog).getByText('Layer density, kg/m³')).toBeVisible();
    expect(within(dialog).getByText('550+')).toBeVisible();
    expect(within(season).getByText('60 cm')).toBeVisible();
    expect(season.querySelectorAll('svg[preserveAspectRatio="none"]')).toHaveLength(3);
    const depth = season.querySelector('svg');
    const fills = depth?.querySelectorAll('g[shape-rendering="crispEdges"] path');
    expect(fills).toHaveLength(2);
    // 60 cm spans 140 units. The denser ten centimetres swap from bottom to top.
    const dark = fills?.[0];
    const light = fills?.[1];
    expect(dark?.getAttribute('d')).toBe(
      'M 0 158 H 1 V 134.66666666666666 H 0 ZM 1 111.33333333333334 H 2 V 88 H 1 ZM 3 158 H 4 V 134.66666666666666 H 3 Z',
    );
    expect(light?.getAttribute('d')).toBe(
      'M 0 134.66666666666666 H 1 V 88 H 0 ZM 1 158 H 2 V 111.33333333333334 H 1 ZM 3 134.66666666666666 H 4 V 88 H 3 Z',
    );
    expect(dark?.getAttribute('fill')).toContain(`${appColors.brand.deepSpace} 69.`);
    expect(dark?.getAttribute('fill')).not.toContain(appColors.surface.panel);
    expect(light?.getAttribute('fill')).toContain(appColors.surface.panel);
    const strokes = depth?.querySelectorAll('g[stroke-dasharray="4 3"] path');
    expect(Array.from(strokes ?? [], (path) => path.getAttribute('d'))).toEqual([
      'M 0.5 18 L 1.5 88',
      'M 0.5 18 L 1.5 88',
      'M 3.48 123 L 3.52 123',
      'M 3.48 123 L 3.52 123',
    ]);
    expect(strokes?.[0]).toHaveAttribute('stroke', appColors.surface.panel);
    expect(strokes?.[1]).toHaveAttribute('stroke', appColors.text.primary);
    season.focus();
    await user.keyboard('{ArrowRight}');
    expect(season).toHaveAttribute('aria-valuenow', '1');
    expect(season.getAttribute('aria-valuetext')).toMatch(
      /^Sun, Jul 19 · .+20 cm · 100 kg\/m³; 10 cm · 400 kg\/m³$/u,
    );
    expect(within(season).getByText('60 mm')).toBeVisible();
    expect(within(season).getByText('200 kg/m³')).toBeVisible();
    await user.keyboard('{End}');
    expect(season).toHaveAttribute('aria-valuenow', '3');
    await user.keyboard('{ArrowLeft}');
    expect(season.getAttribute('aria-valuetext')).toMatch(
      /^Mon, Jul 20 · no snow · snowfall 0 mm, melt 60 mm/u,
    );
    expect(within(season).getByText('no snow')).toBeVisible();
    expect(season.getAttribute('aria-valuetext')).not.toMatch(/Layers|IFS grid/u);
    await user.keyboard('{Home}');
    expect(season).toHaveAttribute('aria-valuenow', '0');
    // Drawn 1.25 px per unit, the 316-unit plot including the month axis is 395 px tall.
    vi.spyOn(season, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(20, 40, 500, 395),
    );
    const hover = (index: number, y: number) => {
      fireEvent.pointerMove(season, {
        clientX: 20 + (index + 0.5) * 125,
        clientY: 40 + y * 1.25,
      });
      return season.querySelector('output');
    };
    const readout = () => {
      const box = within(season).getByText('Sat, Jul 18').parentElement;
      if (box === null) throw new Error('The day readout has no box');
      return box;
    };
    /** The marker's and the readout's tops in the 395 px chart. */
    const tops = (label: HTMLElement | null) => ({
      marker: (parseFloat(label?.parentElement?.style.top ?? '') / 100) * 395,
      readout: parseFloat(readout().style.top),
    });
    expect(hover(0, 17)).toHaveTextContent('IFS grid 60 cm');
    expect(hover(0, 85)).toHaveTextContent('30 cm');
    // The readout hangs 14 px below a marker in the upper half and 14 px above one in
    // the lower half (jsdom gives it no height).
    let placed = tops(hover(0, 115));
    expect(placed.readout).toBeCloseTo(placed.marker + 14, 3);
    placed = tops(hover(0, 152));
    expect(placed.readout).toBeCloseTo(placed.marker - 14, 3);
    // A readout taller than the room it wants stays inside the chart, which clips.
    vi.spyOn(readout(), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 120, 300),
    );
    expect(tops(hover(0, 152)).readout).toBe(0);
    expect(tops(hover(0, 115)).readout).toBe(95);
    expect(hover(0, 115)).toHaveTextContent('100 kg/m³');
    expect(hover(0, 152)).toHaveTextContent('400 kg/m³');
    expect(hover(1, 152)).toHaveTextContent('100 kg/m³');
    expect(hover(3, 124)).toHaveTextContent('100 kg/m³');
    expect(hover(2, 115)).toHaveTextContent('0 cm');
    expect(season).toHaveAttribute('aria-valuenow', '2');
    expect(hover(0, 182)).toHaveTextContent('+20 mm');
    expect(hover(2, 224)).toHaveTextContent('−60 mm');
    // Just above zero, the short melt bar is closer than the tall snowfall bar.
    expect(hover(3, 192)).toHaveTextContent('−1.0 mm');
    expect(hover(3, 182)).toHaveTextContent('+20 mm');
    expect(hover(0, 268)).toHaveTextContent('-2 °C');
    expect(hover(0, 294)).toHaveTextContent('-8 °C');
    expect(hover(0, 305)).toBeNull();
    fireEvent.pointerLeave(season);
    // Each guide label's top is a percent of its panel; its 18-unit line centres on the
    // dashed line: the deepest snow in the 160-unit depth panel, 0 °C in the 68-unit one.
    const [depthPanel, , temperaturePanel] = season.querySelectorAll(
      'svg[preserveAspectRatio="none"]',
    );
    for (const [panel, label, height] of [
      [depthPanel, '60 cm', 160],
      [temperaturePanel, '0 °C', 68],
    ] as const) {
      const guide = panel?.querySelector('line[stroke-dasharray="4 3"]');
      const top = parseFloat(getComputedStyle(within(season).getByText(label)).top);
      expect((top / 100) * height + 9).toBeCloseTo(
        Number(guide?.getAttribute('y1')),
        2,
      );
    }
    // The depth guide starts at the deepest day, the IFS grid's 60 cm on day one.
    expect(
      depthPanel?.querySelector('line[stroke-dasharray="4 3"]')?.getAttribute('x1'),
    ).toBe('0.5');

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it.each([1, 365])(
    'scales %i days into the available width with at most 64 fill paths',
    async (length) => {
      const days = Array.from({ length }, (_, i) => {
        const densityKgPerM3 = 40 + i * 2;
        const date = new Date(Date.UTC(2025, 8, 1 + i)).toISOString().slice(0, 10);
        return {
          ...layeredDay,
          date,
          endTime: `${date}T23:00`,
          densityKgPerM3,
          waterMm: 0.3 * densityKgPerM3,
          layers: [{ thicknessCm: 30, densityKgPerM3 }],
        };
      });
      const services = createTestServices();
      vi.spyOn(services.snowGrid, 'fetchSnowGrid').mockResolvedValue({
        cellElevationMeters: 1_000,
        depthsCm: new Map([
          [length === 1 ? '2025-09-01T23:00' : '2025-09-01T09:00', 0],
        ]),
      });
      renderWithI18n(
        <RuntimeServicesProvider services={services}>
          <SnowModelDialog
            open
            onClose={vi.fn()}
            snowpack={{ ...snowpack, current: null, days }}
            coordinate={gridCoordinate}
            placeName={null}
            currentTime="2025-09-01T13:00"
            elevationMeters={1000}
          />
        </RuntimeServicesProvider>,
      );
      await screen.findByText(
        length === 1 ? 'IFS grid' : 'IFS snow depth unavailable.',
      );
      if (length !== 1) expect(screen.queryByText('IFS grid')).not.toBeInTheDocument();
      const slider = screen.getByRole('slider');
      const depth = slider.querySelector('svg');
      expect(depth).toHaveAttribute('viewBox', `0 0 ${String(length)} 160`);
      expect(depth).toHaveStyle({ width: '100%' });
      const fills = depth?.querySelectorAll('g[shape-rendering] path');
      expect(fills).toHaveLength(Math.min(64, length));
      if (length === 365) {
        // September 2025 starts on Monday. December 1 is also a Monday:
        // draw one stronger month boundary there instead of two overlapping lines.
        const panels = slider.querySelectorAll('svg[preserveAspectRatio="none"]');
        for (const panel of panels) {
          const guides = panel.querySelectorAll('line[y2="100%"]');
          expect(
            Array.from(guides)
              .slice(0, 5)
              .map((line) => line.getAttribute('x1')),
          ).toEqual(['7', '14', '21', '28', '30']);
          const december = panel.querySelectorAll('line[x1="91"]');
          expect(december).toHaveLength(1);
          expect(december[0]).toHaveAttribute('stroke-opacity', '0.6');
        }
        // The fixture increases by 2 kg/m³ daily: day 54 is 148, day 55 is 150.
        for (const path of fills ?? []) {
          const firstDay = Number(path.getAttribute('d')?.split(' ')[1]);
          expect(path.getAttribute('fill')?.includes(appColors.surface.panel)).toBe(
            firstDay < 55,
          );
        }
      }
      const grid = depth?.querySelector('path[stroke-width="1.5"]');
      if (length === 1) expect(grid).toHaveAttribute('d', 'M 0.495 158 L 0.505 158');
      else expect(grid).toBeNull();
      expect(slider.getAttribute('aria-valuetext')).toContain('30 cm · 40 kg/m³');
    },
  );

  it('opens reusable 24-hour panels from midnight or six hours before night', async () => {
    const user = userEvent.setup();
    const forecast = await testForecast();
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue(forecast);
    renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });

    const dailyList = await screen.findByRole('list', {
      name: 'Seven-day forecast',
    });
    const firstDailyRow = within(dailyList).getAllByRole('listitem')[0];
    if (firstDailyRow === undefined) throw new Error('Expected the first daily row.');
    const dayTrigger = within(firstDailyRow).getByRole('button', {
      name: 'Open 24-hour forecast for Day, Sat, Jul 18',
    });
    const nightTrigger = within(firstDailyRow).getByRole('button', {
      name: 'Open 24-hour forecast for Night, Sat, Jul 18',
    });

    await user.click(dayTrigger);
    const dayPanel = screen.getByRole('dialog', {
      name: '24-hour forecast · Day · Sat, Jul 18',
    });
    const dayHours = within(
      within(dayPanel).getByRole('table', { name: 'Hourly forecast' }),
    ).getAllByRole('columnheader');
    expect(dayHours).toHaveLength(24);
    expect(dayHours[0]).toHaveAccessibleName('2026-07-18T00:00 local time');
    expect(dayHours[23]).toHaveAccessibleName('2026-07-18T23:00 local time');
    expect(
      within(dayPanel).getByRole('button', { name: 'Close hourly forecast' }),
    ).toHaveFocus();
    const expandedWidth = Math.min(1_026, Math.max(1, window.innerWidth - 24));
    await waitFor(() => {
      expect(dayPanel).toHaveStyle({ width: `${expandedWidth.toString()}px` });
    });
    fireEvent.transitionEnd(
      within(dayPanel).getByRole('table', { name: 'Hourly forecast' }),
      { propertyName: 'height' },
    );
    expect(dayPanel).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(dayPanel).toBeInTheDocument();
    expect(dayPanel).toHaveStyle({ height: '0px', width: '0px' });
    fireEvent.transitionEnd(dayPanel, { propertyName: 'height' });
    expect(
      screen.queryByRole('dialog', {
        name: '24-hour forecast · Day · Sat, Jul 18',
      }),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(dayTrigger).toHaveFocus();
    });

    await user.click(nightTrigger);
    const nightPanel = screen.getByRole('dialog', {
      name: '24-hour forecast · Night · Sat, Jul 18',
    });
    const nightHours = within(
      within(nightPanel).getByRole('table', { name: 'Hourly forecast' }),
    ).getAllByRole('columnheader');
    expect(nightHours).toHaveLength(24);
    expect(nightHours[0]).toHaveAccessibleName('2026-07-18T14:00 local time');
    expect(nightHours[23]).toHaveAccessibleName('2026-07-19T13:00 local time');
    await waitFor(() => {
      expect(nightPanel).toHaveStyle({ width: `${expandedWidth.toString()}px` });
    });

    await user.click(document.body);
    expect(nightPanel).toBeInTheDocument();
    expect(nightPanel).toHaveStyle({ height: '0px', width: '0px' });
    fireEvent.transitionEnd(nightPanel, { propertyName: 'height' });
    expect(
      screen.queryByRole('dialog', {
        name: '24-hour forecast · Night · Sat, Jul 18',
      }),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(nightTrigger).toHaveFocus();
    });
  });

  it('switches directly to another daily period while the panel is open', async () => {
    const user = userEvent.setup();
    const forecast = await testForecast();
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue(forecast);
    renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });

    const dailyList = await screen.findByRole('list', {
      name: 'Seven-day forecast',
    });
    const firstDailyRow = within(dailyList).getAllByRole('listitem')[0];
    if (firstDailyRow === undefined) throw new Error('Expected the first daily row.');
    const dayTrigger = within(firstDailyRow).getByRole('button', {
      name: 'Open 24-hour forecast for Day, Sat, Jul 18',
    });
    const nightTrigger = within(firstDailyRow).getByRole('button', {
      name: 'Open 24-hour forecast for Night, Sat, Jul 18',
    });

    await user.click(dayTrigger);
    const dayPanel = screen.getByRole('dialog', {
      name: '24-hour forecast · Day · Sat, Jul 18',
    });
    await waitFor(() => {
      expect(dayPanel).toHaveStyle({
        width: `${Math.min(1_026, Math.max(1, window.innerWidth - 24)).toString()}px`,
      });
    });

    await user.click(nightTrigger);
    expect(dayPanel).not.toBeInTheDocument();
    const nightPanel = screen.getByRole('dialog', {
      name: '24-hour forecast · Night · Sat, Jul 18',
    });
    fireEvent.transitionEnd(nightPanel, { propertyName: 'height' });
    expect(nightPanel).toBeInTheDocument();
    expect(within(nightPanel).getAllByRole('columnheader')[0]).toHaveAccessibleName(
      '2026-07-18T14:00 local time',
    );
  });

  it('expands from a lower daily card without leaving the viewport', async () => {
    const forecast = await testForecast();
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute').mockResolvedValue(forecast);
    renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });

    const dailyList = await screen.findByRole('list', {
      name: 'Seven-day forecast',
    });
    const lastDailyRow = within(dailyList).getAllByRole('listitem').at(-1);
    if (lastDailyRow === undefined) throw new Error('Expected the last daily row.');
    const dayCard = within(lastDailyRow).getByRole('group', { name: 'Fri, Jul 24' });
    const anchorLeft = window.innerWidth - 10;
    const anchorTop = window.innerHeight - 20;
    vi.spyOn(dayCard, 'getBoundingClientRect').mockReturnValue({
      bottom: anchorTop + 80,
      height: 80,
      left: anchorLeft,
      right: anchorLeft + 420,
      top: anchorTop,
      width: 420,
      x: anchorLeft,
      y: anchorTop,
      toJSON: () => ({}),
    });

    fireEvent.click(
      within(lastDailyRow).getByRole('button', {
        name: 'Open 24-hour forecast for Day, Fri, Jul 24',
      }),
    );

    const panel = screen.getByRole('dialog', {
      name: '24-hour forecast · Day · Fri, Jul 24',
    });
    const expandedWidth = Math.min(1_026, Math.max(1, window.innerWidth - 24));
    const expandedHeight = Math.min(378, Math.max(1, window.innerHeight - 24));
    const top = Math.max(12, window.innerHeight - expandedHeight - 12);
    const left = Math.max(12, window.innerWidth - expandedWidth - 12);
    expect(panel).toHaveStyle({
      height: '80px',
      left: `${anchorLeft.toString()}px`,
      maxHeight: `${expandedHeight.toString()}px`,
      top: `${anchorTop.toString()}px`,
      width: '420px',
    });
    await waitFor(() => {
      expect(panel).toHaveStyle({
        height: `${expandedHeight.toString()}px`,
        left: `${left.toString()}px`,
        top: `${top.toString()}px`,
        width: `${expandedWidth.toString()}px`,
      });
    });
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(panel).toHaveStyle({
      height: '0px',
      left: `${anchorLeft.toString()}px`,
      top: `${anchorTop.toString()}px`,
      width: '0px',
    });
    fireEvent.transitionEnd(panel, { propertyName: 'height' });
    expect(panel).not.toBeInTheDocument();
  });

  it('formats update metadata in the provider time zone without expanding the header', async () => {
    const baseline = await testForecast();
    const services = createTestServices();
    vi.spyOn(services.pointWeatherForecast, 'execute')
      .mockResolvedValueOnce({
        ...baseline,
        elevationMeters: 590,
        elevationSource: 'open-meteo-dem',
        timezone: 'America/New_York',
        timezoneAbbreviation: 'GMT-4',
        utcOffsetSeconds: -14_400,
      })
      .mockResolvedValueOnce({
        ...baseline,
        modelRunAt: null,
      });
    renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: -74.006, latitude: 40.7128 });
    });
    expect(
      await screen.findByText('ECMWF IFS · Updated Jul 17, 20:00'),
    ).toBeInTheDocument();

    act(() => {
      requestWeatherForecast({ longitude: 44.8271, latitude: 41.7151 });
    });
    expect(
      await screen.findByText('ECMWF IFS · Update time unavailable'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Trail Planner terrain/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/Open-Meteo terrain/u)).not.toBeInTheDocument();
  });

  it('aborts the previous point and completes the replacement forecast', async () => {
    const first = deferred<PointWeatherForecast>();
    const second = deferred<PointWeatherForecast>();
    const baseline = await testForecast();
    const services = createTestServices();
    const signals: AbortSignal[] = [];
    vi.spyOn(services.pointWeatherForecast, 'execute').mockImplementation(
      (
        _input: {
          readonly coordinate: {
            readonly longitude: number;
            readonly latitude: number;
          };
        },
        signal: AbortSignal,
      ) => {
        signals.push(signal);
        return signals.length === 1 ? first.promise : second.promise;
      },
    );
    renderPanel(services);
    act(() => {
      requestWeatherForecast({ longitude: 44.8, latitude: 41.7 });
    });

    await waitFor(() => {
      expect(signals).toHaveLength(1);
    });
    expect(screen.getByText('ECMWF IFS · Update time unavailable')).toBeInTheDocument();

    act(() => {
      requestWeatherForecast({ longitude: 45.25, latitude: 42.125 });
    });
    await waitFor(() => {
      expect(signals).toHaveLength(2);
    });
    expect(signals[0]?.aborted).toBe(true);

    second.resolve({
      ...baseline,
      selectedCoordinate: { longitude: 45.25, latitude: 42.125 },
      forecastCoordinate: { longitude: 45.25, latitude: 42.125 },
    });
    await waitFor(() => {
      expect(
        screen.queryByLabelText('Loading hourly forecast'),
      ).not.toBeInTheDocument();
    });
    first.resolve(baseline);
  });

  it('preserves a selected POI through provider failure and retry', async () => {
    const user = userEvent.setup();
    const baseline = await testForecast();
    const services = createTestServices();
    const execute = vi
      .spyOn(services.pointWeatherForecast, 'execute')
      .mockRejectedValueOnce(
        new PointWeatherForecastError(
          'provider-rate-limited',
          'secret provider detail',
        ),
      )
      .mockResolvedValueOnce(baseline);
    const onSelectedPointChange = vi.fn();
    renderPanel(services, onSelectedPointChange);

    act(() => {
      requestWeatherForecast(
        { longitude: 44.8271, latitude: 41.7151 },
        'Narikala Fortress',
      );
    });

    expect(
      await screen.findByText(
        'Weather service is temporarily rate-limited. Try again shortly.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('secret provider detail')).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Weather data by Open-Meteo' }),
    ).toBeInTheDocument();
    expect(onSelectedPointChange).toHaveBeenLastCalledWith({
      coordinate: { longitude: 44.8271, latitude: 41.7151 },
      placeLabel: 'Narikala Fortress',
    });

    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByRole('region', {
        name: 'Current, day, and night summary',
      }),
    ).toBeInTheDocument();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1]?.[0].coordinate).toEqual({
      longitude: 44.8271,
      latitude: 41.7151,
    });
    expect(onSelectedPointChange).toHaveBeenLastCalledWith({
      coordinate: { longitude: 44.8271, latitude: 41.7151 },
      elevationMeters: 1_234,
      placeLabel: 'Narikala Fortress',
    });
  });

  it('retries a failed forecast once the resumed page stays visible', async () => {
    const baseline = await testForecast();
    const services = createTestServices();
    const execute = vi
      .spyOn(services.pointWeatherForecast, 'execute')
      .mockRejectedValueOnce(
        new PointWeatherForecastError('provider-timeout', 'network suspended'),
      )
      .mockResolvedValueOnce(baseline);
    renderPanel(services);
    act(() => {
      requestWeatherForecast(
        { longitude: 44.8271, latitude: 41.7151 },
        'Narikala Fortress',
      );
    });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      act(() => {
        setPageVisibility('hidden');
        setPageVisibility('visible');
        vi.advanceTimersByTime(weatherResumeRetryDelayMs - 1);
        setPageVisibility('hidden');
        vi.advanceTimersByTime(weatherResumeRetryDelayMs);
      });
      expect(execute).toHaveBeenCalledOnce();

      act(() => {
        setPageVisibility('visible');
        vi.advanceTimersByTime(weatherResumeRetryDelayMs);
      });
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
    expect(
      await screen.findByRole('region', { name: 'Current, day, and night summary' }),
    ).toBeInTheDocument();
    expect(execute.mock.calls[1]?.[0].coordinate).toEqual({
      longitude: 44.8271,
      latitude: 41.7151,
    });
  });

  it('aborts an in-flight forecast when the panel unmounts', async () => {
    const pending = deferred<PointWeatherForecast>();
    const services = createTestServices();
    let signal: AbortSignal | null = null;
    vi.spyOn(services.pointWeatherForecast, 'execute').mockImplementation(
      (
        _input: {
          readonly coordinate: {
            readonly longitude: number;
            readonly latitude: number;
          };
        },
        requestSignal: AbortSignal,
      ) => {
        signal = requestSignal;
        return pending.promise;
      },
    );
    const { unmount } = renderPanel(services);

    act(() => {
      requestWeatherForecast({ longitude: 44.8, latitude: 41.7 });
    });
    await waitFor(() => {
      expect(signal).not.toBeNull();
    });
    unmount();

    expect(signal).not.toBeNull();
    expect((signal as unknown as AbortSignal).aborted).toBe(true);
    pending.reject(new DOMException('cancelled', 'AbortError'));
    await waitFor(() => {
      expect((signal as unknown as AbortSignal).aborted).toBe(true);
    });
  });
});
