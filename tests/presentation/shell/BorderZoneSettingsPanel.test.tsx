import { screen } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RuntimeServices } from '@/bootstrap/createRuntimeServices';
import { RuntimeServicesProvider } from '@/bootstrap/RuntimeServicesProvider';
import { builtInBorderZoneSettings } from '@/domain/borders/borderZones';
import { activateAppLocale } from '@/presentation/localization/appI18n';
import { SettingsDialog } from '@/presentation/shell/SettingsDialog';
import { useUiStore } from '@/presentation/shell/uiStore';
import { createTestServices } from '@test/helpers/createTestServices';
import { renderWithI18n } from '@test/helpers/renderWithI18n';

let services: RuntimeServices;

beforeEach(() => {
  activateAppLocale('en');
  services = createTestServices();
  useUiStore.setState({ borderZoneSettings: builtInBorderZoneSettings });
});

afterEach(() => {
  services.dispose();
});

async function openBorderZoneSettings(): Promise<UserEvent> {
  const user = userEvent.setup();
  renderWithI18n(
    <RuntimeServicesProvider services={services}>
      <SettingsDialog
        open
        developerMode={false}
        komootElevation="ask"
        locale="en"
        onClose={vi.fn()}
        onDeveloperModeChange={vi.fn()}
        onKomootElevationChange={vi.fn()}
        onLocaleChange={vi.fn()}
        storageUsage={services.storageUsage}
      />
    </RuntimeServicesProvider>,
  );
  await user.click(screen.getByRole('tab', { name: 'Border zones' }));
  expect(screen.getByRole('tabpanel', { name: 'Border zone settings' })).toBeVisible();
  return user;
}

const countryWidths = () => useUiStore.getState().borderZoneSettings.countryKilometers;

describe('BorderZoneSettingsPanel', () => {
  it('stores a valid country width', async () => {
    const user = await openBorderZoneSettings();

    const georgia = screen.getByRole('spinbutton', { name: 'Georgia, km' });
    await user.clear(georgia);
    await user.type(georgia, '7');

    expect(countryWidths().GEO).toBe(7);
  });

  it('rejects text that is not a width', async () => {
    const user = await openBorderZoneSettings();

    const georgia = screen.getByRole('spinbutton', { name: 'Georgia, km' });
    await user.clear(georgia);
    await user.type(georgia, 'abc');

    expect(screen.getByText('Enter 0–100 km.')).toBeVisible();
    expect(countryWidths().GEO).toBe(5);
  });

  it('adds and removes a country', async () => {
    const user = await openBorderZoneSettings();

    await user.type(screen.getByRole('combobox', { name: 'Add country' }), 'Azerb');
    await user.click(screen.getByRole('option', { name: 'Azerbaijan' }));

    expect(screen.getByRole('spinbutton', { name: 'Azerbaijan, km' })).toHaveValue(3);
    expect(countryWidths().AZE).toBe(3);
    expect(screen.getByRole('combobox', { name: 'Add country' })).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Remove Azerbaijan' }));

    expect(screen.queryByRole('spinbutton', { name: 'Azerbaijan, km' })).toBeNull();
    expect(countryWidths()).not.toHaveProperty('AZE');
  });

  it('restores the built-in widths and clears invalid text', async () => {
    const user = await openBorderZoneSettings();

    const georgia = screen.getByRole('spinbutton', { name: 'Georgia, km' });
    await user.clear(georgia);
    await user.type(georgia, '9');
    await user.clear(screen.getByRole('spinbutton', { name: 'Other countries, km' }));
    expect(screen.getByText('Enter 0–100 km.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Restore built-in values' }));

    expect(countryWidths().GEO).toBe(5);
    expect(screen.getByRole('spinbutton', { name: 'Georgia, km' })).toHaveValue(5);
    expect(screen.getByRole('spinbutton', { name: 'Other countries, km' })).toHaveValue(
      3,
    );
    expect(screen.queryByText('Enter 0–100 km.')).toBeNull();
  });
});
