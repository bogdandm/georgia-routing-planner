import { afterEach, describe, expect, it } from 'vitest';

import { MAXIMUM_TRACK_NAME_LENGTH } from '@/domain/tracks/localTrack';
import { activateAppLocale, appI18n } from '@/presentation/localization/appI18n';
import { reversedTrackName } from '@/presentation/tracks/reversedTrackName';

describe('reversedTrackName', () => {
  afterEach(() => {
    activateAppLocale('en');
  });

  it('alternates between the original and reversed names on repeated reversal', () => {
    activateAppLocale('ru');

    const once = reversedTrackName(appI18n, 'Ridge trail');
    const twice = reversedTrackName(appI18n, once);
    const thrice = reversedTrackName(appI18n, twice);

    expect(once).toBe('Ridge trail (в обратную сторону)');
    expect(twice).toBe('Ridge trail');
    expect(thrice).toBe(once);
  });

  it('removes a reversed suffix saved under another locale', () => {
    activateAppLocale('en');
    expect(reversedTrackName(appI18n, 'Ridge trail (в обратную сторону)')).toBe(
      'Ridge trail',
    );

    activateAppLocale('ru');
    expect(reversedTrackName(appI18n, '  Ridge trail   (reversed)  ')).toBe(
      'Ridge trail',
    );
  });

  it('adds the suffix to a name that is only the suffix', () => {
    activateAppLocale('en');

    expect(reversedTrackName(appI18n, '(reversed)')).toBe('(reversed) (reversed)');
  });

  it('treats a suffix without the generated separator as part of the name', () => {
    activateAppLocale('en');

    expect(reversedTrackName(appI18n, 'Ridge(reversed)')).toBe(
      'Ridge(reversed) (reversed)',
    );
    expect(reversedTrackName(appI18n, 'Ridge(в обратную сторону)')).toBe(
      'Ridge(в обратную сторону) (reversed)',
    );
  });

  it('shortens a long name so the suffix fits the name length limit', () => {
    activateAppLocale('en');

    const name = reversedTrackName(appI18n, 'a'.repeat(MAXIMUM_TRACK_NAME_LENGTH));

    expect(name).toHaveLength(MAXIMUM_TRACK_NAME_LENGTH);
    expect(name.endsWith('a (reversed)')).toBe(true);
  });
});
