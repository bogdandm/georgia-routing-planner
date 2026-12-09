import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';

import { MAXIMUM_TRACK_NAME_LENGTH } from '@/domain/tracks/localTrack';
import { translateInEveryLocale } from '@/presentation/localization/appI18n';

// A private-use character cannot collide with translated template text.
const NAME_SLOT = '\uE000';

function reversedTrackNameMessage(name: string) {
  return msg`${name} (reversed)`;
}

/**
 * Names the reversed copy of a track. Reversing an already reversed track returns to the
 * original direction, so a reversed-name affix from any app locale is removed instead of
 * stacked; any other name gets the active-locale affix, shortened to fit the length limit.
 */
export function reversedTrackName(i18n: I18n, sourceName: string): string {
  const name = sourceName.trim();
  for (const template of translateInEveryLocale(reversedTrackNameMessage(NAME_SLOT))) {
    // Trim only the outer edges: the separator next to the name is part of the affix.
    const [prefix = '', suffix = ''] = template.split(NAME_SLOT);
    const trimmedPrefix = prefix.trimStart();
    const trimmedSuffix = suffix.trimEnd();
    if (
      name.length > trimmedPrefix.length + trimmedSuffix.length &&
      name.startsWith(trimmedPrefix) &&
      name.endsWith(trimmedSuffix)
    ) {
      const original = name
        .slice(trimmedPrefix.length, name.length - trimmedSuffix.length)
        .trim();
      if (original !== '') return original;
    }
  }
  let base = name;
  const overflow =
    i18n._(reversedTrackNameMessage(base)).length - MAXIMUM_TRACK_NAME_LENGTH;
  if (overflow > 0) base = base.slice(0, -overflow).trimEnd();
  return i18n._(reversedTrackNameMessage(base));
}
