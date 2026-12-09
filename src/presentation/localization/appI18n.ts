import { setupI18n, type MessageDescriptor, type Messages } from '@lingui/core';
import { msg } from '@lingui/core/macro';

import { APP_LOCALES, type AppLocale } from '@/domain/localization/appLocale';
import { messages as enCore } from '@/locales/en/core.po';
import { messages as enLayers } from '@/locales/en/layers.po';
import { messages as enMap } from '@/locales/en/map.po';
import { messages as enMarkers } from '@/locales/en/markers.po';
import { messages as enSatellite } from '@/locales/en/satellite.po';
import { messages as enShell } from '@/locales/en/shell.po';
import { messages as enTracks } from '@/locales/en/tracks.po';
import { messages as enUser } from '@/locales/en/user.po';
import { messages as enWeather } from '@/locales/en/weather.po';
import { messages as ruCore } from '@/locales/ru/core.po';
import { messages as ruLayers } from '@/locales/ru/layers.po';
import { messages as ruMap } from '@/locales/ru/map.po';
import { messages as ruMarkers } from '@/locales/ru/markers.po';
import { messages as ruSatellite } from '@/locales/ru/satellite.po';
import { messages as ruShell } from '@/locales/ru/shell.po';
import { messages as ruTracks } from '@/locales/ru/tracks.po';
import { messages as ruUser } from '@/locales/ru/user.po';
import { messages as ruWeather } from '@/locales/ru/weather.po';

const documentTitle = msg`Trail Planner`;
const documentDescription = msg`Plan hiking routes and explore maps, 3D terrain, satellite imagery, and weather.`;

function mergeCatalogs(catalogs: readonly Messages[]): Messages {
  return Object.assign({}, ...catalogs) as Messages;
}

const messagesByLocale = {
  en: mergeCatalogs([
    enCore,
    enShell,
    enMap,
    enTracks,
    enSatellite,
    enMarkers,
    enLayers,
    enUser,
    enWeather,
  ]),
  ru: mergeCatalogs([
    ruCore,
    ruShell,
    ruMap,
    ruTracks,
    ruSatellite,
    ruMarkers,
    ruLayers,
    ruUser,
    ruWeather,
  ]),
} satisfies Record<AppLocale, Messages>;

export const appI18n = setupI18n();

appI18n.load(messagesByLocale);

const i18nByLocale = APP_LOCALES.map((locale) =>
  setupI18n({ locale, messages: { [locale]: messagesByLocale[locale] } }),
);

/** Renders a message in every app locale, for recognizing text saved under another locale. */
export function translateInEveryLocale(descriptor: MessageDescriptor): string[] {
  return i18nByLocale.map((i18n) => i18n._(descriptor));
}

export function activateAppLocale(locale: AppLocale): void {
  appI18n.activate(locale);
  document.documentElement.lang = locale;
  document.title = appI18n._(documentTitle);

  const description = document.querySelector<HTMLMetaElement>(
    'meta[name="description"]',
  );
  if (description !== null) {
    description.content = appI18n._(documentDescription);
  }
}
