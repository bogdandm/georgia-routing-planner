import { describe, expect, it } from 'vitest';

import {
  restyleGoogleStreetViewCoverage,
  underlayHalvedStreetLines,
} from '@/infrastructure/streetView/googleStreetViewCoverage';

const width = 48;
const marker = [18, 140, 175, 255];
const rim = [255, 255, 255, 255];
const ring = [18, 158, 175, 192];
const fill = [204, 238, 247, 103];
/** Antialiased blend of ring and fill; it matches neither color. */
const blend = [82, 184, 200, 148];
/** A street line's opaque core and the opaque pale halo around it, from zoom 14. */
const line = [18, 158, 175, 255];
const halo = [161, 228, 242, 255];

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

describe('restyleGoogleStreetViewCoverage', () => {
  it('redraws a dot as a solid disc 1 px wider than the ring with a 2 px white rim', () => {
    const pixels = emptyTile();
    drawDot(pixels, 16, 16);

    restyleGoogleStreetViewCoverage(pixels, width, width, 'lines');

    expect(pixelAt(pixels, 16, 16)).toEqual(marker);
    // The ring ends 9 px from the centre.
    expect(pixelAt(pixels, 26, 16)).toEqual(marker);
    expect(pixelAt(pixels, 28, 16)).toEqual(rim);
    expect(pixelAt(pixels, 29, 16)).toEqual([0, 0, 0, 0]);
  });

  it('fills a wide antialiased band between ring and fill instead of showing the rim', () => {
    const pixels = emptyTile();
    drawDot(pixels, 16, 16, { ringFrom: 7.5, fillTo: 4 });

    restyleGoogleStreetViewCoverage(pixels, width, width, 'lines');

    expect(pixelAt(pixels, 22, 16)).toEqual(marker);
    expect(pixelAt(pixels, 16, 22)).toEqual(marker);
  });

  it('redraws the small piece of a dot cut by the tile edge', () => {
    const pixels = emptyTile();
    drawDot(pixels, -7, 30);

    restyleGoogleStreetViewCoverage(pixels, width, width, 'lines');

    expect(pixelAt(pixels, 0, 30)).toEqual(marker);
    expect(pixelAt(pixels, 1, 30)).toEqual(marker);
  });

  it('keeps line cores, fades their blend into the halo, and clears everything else', () => {
    const pixels = emptyTile();
    for (let x = 0; x < width; x += 1) {
      setPixel(pixels, x, 39, halo);
      setPixel(pixels, x, 40, line);
      setPixel(pixels, x, 41, [98, 196, 212, 255]);
      setPixel(pixels, x, 45, [84, 159, 185, 128]);
    }
    // 39 ring-coloured pixels inside the tile, 15 on its edge, and a fill-coloured pixel
    // too opaque for a dot fill: each just short of a dot.
    for (let index = 0; index < 39; index += 1) {
      setPixel(pixels, 10 + (index % 13), 10 + Math.floor(index / 13), ring);
    }
    for (let y = 20; y < 35; y += 1) setPixel(pixels, width - 1, y, ring);
    setPixel(pixels, 30, 30, [204, 238, 247, 160]);

    restyleGoogleStreetViewCoverage(pixels, width, width, 'lines');

    expect(pixelAt(pixels, 5, 39)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(pixels, 5, 40)).toEqual(line);
    expect(pixelAt(pixels, 5, 41)).toEqual([18, 158, 175, 112]);
    expect(pixelAt(pixels, 5, 45)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(pixels, 10, 10)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(pixels, width - 1, 25)).toEqual([0, 0, 0, 0]);
    expect(pixelAt(pixels, 30, 30)).toEqual([0, 0, 0, 0]);
  });

  it('keeps only the photosphere discs without lines', () => {
    const pixels = emptyTile();
    drawDot(pixels, 16, 16);
    for (let x = 0; x < width; x += 1) setPixel(pixels, x, 40, line);

    restyleGoogleStreetViewCoverage(pixels, width, width, 'none');

    expect(pixelAt(pixels, 16, 16)).toEqual(marker);
    expect(pixelAt(pixels, 5, 40)).toEqual([0, 0, 0, 0]);
  });
});

describe('underlayHalvedStreetLines', () => {
  it('draws a deeper tile at half size into its quarter, under existing discs', () => {
    const size = 8;
    const pixels = new Uint8ClampedArray(size * size * 4);
    const lines = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      lines.set(line, (y * size + 2) * 4);
      lines.set(line, (y * size + 3) * 4);
      lines.set(line, (y * size + 4) * 4);
      lines.set(halo, (y * size + 5) * 4);
      lines.set([98, 196, 212, 255], (y * size + 6) * 4);
    }
    // A disc pixel where the line lands in the top-right quarter.
    pixels.set(marker, (0 * size + 5) * 4);

    underlayHalvedStreetLines(pixels, size, size, lines, 1, 0);

    const at = (x: number, y: number) =>
      Array.from(pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4));
    expect(at(5, 0)).toEqual(marker);
    expect(at(5, 1)).toEqual(line);
    // Source columns 4 (core) and 5 (halo) keep the core's full opacity; columns 6
    // (a blend into the halo) and 7 (empty) keep the blend's partial opacity.
    expect(at(6, 1)).toEqual(line);
    expect(at(7, 1)).toEqual([18, 158, 175, 112]);
    expect(at(4, 1)).toEqual([0, 0, 0, 0]);
    expect(at(5, 3)).toEqual(line);
    expect(at(5, 4)).toEqual([0, 0, 0, 0]);
    expect(at(1, 1)).toEqual([0, 0, 0, 0]);
  });
});
