import { describe, expect, it } from 'vitest';

import { emphasizeGoogleStreetViewPhotospheres } from '@/infrastructure/streetView/googleStreetViewCoverage';

const width = 48;
const marker = [18, 140, 175, 255];
const rim = [255, 255, 255, 255];
const ring = [18, 158, 175, 192];
const fill = [204, 238, 247, 103];
/** Antialiased blend of ring and fill; it matches neither color. */
const blend = [82, 184, 200, 148];

function emptyTile(): Uint8ClampedArray {
  return new Uint8ClampedArray(width * width * 4);
}

function setPixel(
  pixels: Uint8ClampedArray,
  x: number,
  y: number,
  rgba: readonly number[],
) {
  pixels.set(rgba, (y * width + x) * 4);
}

/** Draws a dot as Google does: ring outside `ringFrom`, blend down to `fillTo`, fill inside. */
function drawDot(
  pixels: Uint8ClampedArray,
  centerX: number,
  centerY: number,
  {
    ringFrom = 7,
    fillTo = 7,
  }: { readonly ringFrom?: number; readonly fillTo?: number } = {},
) {
  for (let y = 0; y < width; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const distance = Math.hypot(x - centerX, y - centerY);
      if (distance > 9) continue;
      if (distance >= ringFrom) setPixel(pixels, x, y, ring);
      else if (distance >= fillTo) setPixel(pixels, x, y, blend);
      else setPixel(pixels, x, y, fill);
    }
  }
}

function pixelAt(pixels: Uint8ClampedArray, x: number, y: number): number[] {
  const offset = (y * width + x) * 4;
  return Array.from(pixels.subarray(offset, offset + 4));
}

describe('emphasizeGoogleStreetViewPhotospheres', () => {
  it('redraws a dot as a solid disc 1 px wider than the ring with a 2 px white rim', () => {
    const pixels = emptyTile();
    drawDot(pixels, 16, 16);

    emphasizeGoogleStreetViewPhotospheres(pixels, width, width);

    expect(pixelAt(pixels, 16, 16)).toEqual(marker);
    // The ring ends 9 px from the centre.
    expect(pixelAt(pixels, 26, 16)).toEqual(marker);
    expect(pixelAt(pixels, 28, 16)).toEqual(rim);
    expect(pixelAt(pixels, 29, 16)).toEqual([0, 0, 0, 0]);
  });

  it('fills a wide antialiased band between ring and fill instead of showing the rim', () => {
    const pixels = emptyTile();
    drawDot(pixels, 16, 16, { ringFrom: 7.5, fillTo: 4 });

    emphasizeGoogleStreetViewPhotospheres(pixels, width, width);

    expect(pixelAt(pixels, 22, 16)).toEqual(marker);
    expect(pixelAt(pixels, 16, 22)).toEqual(marker);
  });

  it('redraws the small piece of a dot cut by the tile edge', () => {
    const pixels = emptyTile();
    drawDot(pixels, -7, 30);

    emphasizeGoogleStreetViewPhotospheres(pixels, width, width);

    expect(pixelAt(pixels, 0, 30)).toEqual(marker);
    expect(pixelAt(pixels, 1, 30)).toEqual(marker);
  });

  it('leaves street lines, zoomed-out bands, and dot-coloured specks as drawn', () => {
    const pixels = emptyTile();
    for (let x = 0; x < width; x += 1) {
      setPixel(pixels, x, 39, [161, 228, 242, 255]);
      setPixel(pixels, x, 40, [18, 158, 175, 255]);
      setPixel(pixels, x, 45, [84, 159, 185, 128]);
    }
    // 39 ring-coloured pixels inside the tile, 15 on its edge, and a fill-coloured pixel
    // too opaque for a dot fill: each just short of a dot.
    for (let index = 0; index < 39; index += 1) {
      setPixel(pixels, 10 + (index % 13), 10 + Math.floor(index / 13), ring);
    }
    for (let y = 20; y < 35; y += 1) setPixel(pixels, width - 1, y, ring);
    setPixel(pixels, 30, 30, [204, 238, 247, 160]);
    const original = pixels.slice();

    emphasizeGoogleStreetViewPhotospheres(pixels, width, width);

    expect(pixels).toEqual(original);
  });
});
