import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { verifyArchive } from '../../../tools/ski/verifySkiRuns';

// Tippecanoe 2.49 fixtures: one directed blue line and one station at each resort.
// The negative variants omit the station layer or the Gudauri station's lift_type.
function fixture(name: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'fixtures', `${name}.pmtiles`);
}

describe('ski archive verification', () => {
  it('decodes both vector layers at all three resorts', async () => {
    await expect(verifyArchive(fixture('typed-stations'))).resolves.toBeUndefined();
  });

  it('rejects archives with a missing station layer', async () => {
    await expect(verifyArchive(fixture('runs-only'))).rejects.toThrow(
      'Gudauri: no ski_lift_stations features at zoom 13',
    );
  });

  it('rejects a station without a lift type', async () => {
    await expect(verifyArchive(fixture('untyped-station'))).rejects.toThrow(
      /Gudauri .*ski_lift_stations.*missing or invalid lift_type/,
    );
  });

  it('rejects a point feature encoded with a LineTo command', async () => {
    await expect(verifyArchive(fixture('invalid-station-geometry'))).rejects.toThrow(
      /Gudauri .*ski_lift_stations.*expected point geometry/,
    );
  });
});
