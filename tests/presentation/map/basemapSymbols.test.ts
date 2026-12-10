import { describe, expect, it } from 'vitest';

import { createBasemapImage } from '@/presentation/map/basemapSymbols';
import { basemapImageIds } from '@/presentation/map/mapIds';

describe('createBasemapImage', () => {
  it('draws GOST cliff teeth only on the downhill side of the cliff line', async () => {
    // MapLibre maps the top pattern rows to the right of the way, which OSM reserves
    // for the lower side of a cliff.
    const basemapImage = await createBasemapImage(basemapImageIds.cliffPattern);
    const image = basemapImage?.image;
    if (image === undefined || !('data' in image))
      throw new Error('Expected a raw pattern.');

    const alpha = (row: number, column: number) =>
      image.data[(row * image.width + column) * 4 + 3] ?? 0;
    const columns = Array.from({ length: image.width }, (_, column) => column);
    const rows = Array.from({ length: image.height }, (_, row) => row);
    // The cliff line itself is the only ink that spans the whole pattern width.
    const lineRows = rows.filter((row) =>
      columns.every((column) => alpha(row, column) > 0),
    );
    const lineTop = Math.min(...lineRows);
    const lineBottom = Math.max(...lineRows);
    const hasInk = (row: number) => columns.some((column) => alpha(row, column) > 0);

    expect(lineRows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row < lineTop).some(hasInk)).toBe(true);
    expect(rows.filter((row) => row > lineBottom).some(hasInk)).toBe(false);
  });

  it('draws the downhill arrow as a white chevron pointing along the line', async () => {
    const basemapImage = await createBasemapImage(basemapImageIds.skiRunArrow);
    const image = basemapImage?.image;
    if (image === undefined || !('data' in image))
      throw new Error('Expected a raw arrow.');

    expect(basemapImage?.pixelRatio).toBe(2);
    expect([image.width, image.height]).toEqual([18, 18]);
    const inked: { readonly column: number; readonly row: number }[] = [];
    for (let row = 0; row < image.height; row += 1) {
      for (let column = 0; column < image.width; column += 1) {
        const offset = (row * image.width + column) * 4;
        if ((image.data[offset + 3] ?? 0) === 0) continue;
        expect([...image.data.slice(offset, offset + 3)]).toEqual([255, 255, 255]);
        inked.push({ column, row });
      }
    }
    // The tip on the middle row is the rightmost ink; the arms reach back to the left.
    const rightmost = Math.max(...inked.map(({ column }) => column));
    const tipRows = inked
      .filter(({ column }) => column === rightmost)
      .map(({ row }) => row);
    expect(Math.min(...tipRows)).toBeGreaterThanOrEqual(7);
    expect(Math.max(...tipRows)).toBeLessThanOrEqual(10);
    const leftmost = inked.filter(({ column }) => column <= 4).map(({ row }) => row);
    expect(Math.min(...leftmost)).toBeLessThan(6);
    expect(Math.max(...leftmost)).toBeGreaterThan(11);
  });

  it('registers the ski facility icons with the shared image cache', () => {
    for (const imageId of [
      basemapImageIds.skiToilet,
      basemapImageIds.skiCabinLiftStation,
      basemapImageIds.skiChairLiftStation,
      basemapImageIds.skiSurfaceLiftStation,
    ]) {
      const first = createBasemapImage(imageId);
      expect(first, imageId).not.toBeNull();
      expect(createBasemapImage(imageId)).toBe(first);
      // jsdom cannot decode the SVG; only the registration is under test here.
      first?.catch(() => undefined);
    }
  });
});
