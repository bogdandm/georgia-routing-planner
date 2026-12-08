/**
 * Google's keyless Street View coverage tiles, restyled off the main thread. They belong
 * to the same undocumented Google protocol as `googleStreetView.ts`, and the restyling
 * below also depends on the tiles' current colors.
 */

/**
 * Blue car-imagery lines and photosphere dots as 512 px scale-2 (`!5f2`) PNGs, crisp on
 * high-density screens; empty tiles from zoom 20.
 */
export const googleStreetViewCoverageTileUrl =
  'https://www.google.com/maps/vt?pb=!1m7!8m6!1m3!1i{z}!2i{x}!3i{y}!2i9!3x1!2m8!1e2!2ssvv!4m2!1scb_client!2sapiv3!4m2!1scc!2s*211m3*211e3*212b1*213e2*211m3*211e10*212b1*213e2*212b1*214b1!4m2!1ssvl!2s*211b0*212b1!3m8!2sen!3sus!5e1105!12m4!1e68!2m2!1sset!2sRoadmap!4e0!5m5!1e0!5f2!8m2!1e1!1e1!6m6!1e12!2i2!26m1!4b1!39b1!44e1!50e0!23i4111425';
export const googleStreetViewCoverageMaxZoom = 19;
export const googleStreetViewAttribution = '© Google';
/** Worker RPC method answered by {@link renderGoogleStreetViewCoverageTile}. */
export const googleStreetViewCoverageRenderMethod = 'street-view-coverage.render-tile';

/** In a scale-2 tile, a whole photosphere dot is an 18 px ring of about 250 pixels. */
const minimumDotArea = 40;
/** A dot cut by the tile edge keeps fewer; smaller runs are antialiased street edges. */
const minimumEdgeDotArea = 16;
/** The disc grows 1 px past Google's ring; the white rim adds 2 px more. */
const markerGrowth = 1;
const rimGrowth = 3;
/** Photosphere disc color, shared with the Street View mini map marker. */
export const photosphereMarkerRgba = [18, 140, 175, 255] as const;
const rimRgba = [255, 255, 255, 255] as const;
/**
 * Google draws car coverage from tile zoom 14 as opaque teal lines inside an opaque pale
 * halo. Below it, it draws wide translucent bands that merge into blobs over towns and
 * also cover areas where no deeper tile has a line, so a zoom-13 tile borrows its lines
 * from its four zoom-14 tiles, and lower zooms keep only the photospheres.
 */
const streetLineZoom = 14;
const lineRgb = [18, 158, 175] as const;
const haloRed = 161;
const keptDot = 3;

/**
 * Fetches, restyles, and encodes one coverage tile for a `{ z, x, y }` worker request;
 * a zoom-13 tile also fetches its four zoom-14 tiles for their lines. Rejects on an
 * invalid request, an HTTP failure of any fetched tile, or an abort.
 */
export async function renderGoogleStreetViewCoverageTile(
  request: unknown,
  signal: AbortSignal,
): Promise<ImageBitmap> {
  if (typeof request !== 'object' || request === null) {
    throw new Error('Invalid Street View coverage tile request.');
  }
  const { z, x, y } = request as Readonly<Record<string, unknown>>;
  if (
    typeof z !== 'number' ||
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isInteger(z) ||
    !Number.isInteger(x) ||
    !Number.isInteger(y)
  ) {
    throw new Error('Invalid Street View coverage tile request.');
  }
  if (z !== streetLineZoom - 1) {
    const tile = await fetchTileImage(z, x, y, signal);
    restyleGoogleStreetViewCoverage(
      tile.data,
      tile.width,
      tile.height,
      z >= streetLineZoom ? 'lines' : 'none',
    );
    return await createImageBitmap(tile);
  }
  const [tile, ...lineTiles] = await Promise.all([
    fetchTileImage(z, x, y, signal),
    ...[0, 1].flatMap((quadrantY) =>
      [0, 1].map((quadrantX) =>
        fetchTileImage(z + 1, 2 * x + quadrantX, 2 * y + quadrantY, signal),
      ),
    ),
  ]);
  restyleGoogleStreetViewCoverage(tile.data, tile.width, tile.height, 'none');
  lineTiles.forEach((lineTile, index) => {
    if (lineTile.width !== tile.width || lineTile.height !== tile.height) {
      throw new Error('Street View coverage tiles of adjacent zooms differ in size.');
    }
    underlayHalvedStreetLines(
      tile.data,
      tile.width,
      tile.height,
      lineTile.data,
      index % 2,
      Math.floor(index / 2),
    );
  });
  return await createImageBitmap(tile);
}

async function fetchTileImage(
  z: number,
  x: number,
  y: number,
  signal: AbortSignal,
): Promise<ImageData> {
  const response = await fetch(
    googleStreetViewCoverageTileUrl
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y)),
    { signal },
  );
  if (!response.ok) {
    throw new Error(
      `Street View coverage tile failed with HTTP ${String(response.status)}.`,
    );
  }
  const bitmap = await createImageBitmap(await response.blob());
  try {
    signal.throwIfAborted();
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null)
      throw new Error('Street View coverage canvas is unavailable.');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

/**
 * Google draws photosphere dots as translucent teal rings around a translucent pale
 * fill; street lines are opaque, or translucent bands without the ring color below
 * {@link streetLineZoom}.
 */
function isPhotospherePixel(pixels: Uint8ClampedArray, offset: number): boolean {
  const alpha = pixels[offset + 3] ?? 0;
  if (alpha === 0 || alpha >= 240) return false;
  const red = pixels[offset] ?? 0;
  const green = pixels[offset + 1] ?? 0;
  const blue = pixels[offset + 2] ?? 0;
  const ringDistance =
    Math.abs(red - 18) + Math.abs(green - 158) + Math.abs(blue - 175);
  const fillDistance =
    Math.abs(red - 204) + Math.abs(green - 238) + Math.abs(blue - 247);
  return ringDistance <= 40 || (fillDistance <= 24 && alpha >= 70 && alpha <= 140);
}

/**
 * Opacity of the street line at one pixel of a tile from {@link streetLineZoom}, with
 * the halo removed: full on the teal core, partial on its antialiased blend into the
 * halo by how close the red channel is to the core's, and none on the halo, on
 * translucent pixels, and on any color redder than the halo.
 */
function streetLineAlpha(pixels: Uint8ClampedArray, offset: number): number {
  if ((pixels[offset + 3] ?? 0) < 240) return 0;
  const core = (haloRed - (pixels[offset] ?? 0)) / (haloRed - lineRgb[0]);
  return Math.round(255 * Math.min(1, Math.max(0, core)));
}

/**
 * Restyles one scale-2 coverage tile in place: the faint photosphere dots become solid
 * discs with a white rim, and the rest becomes the street lines without their halo
 * (`'lines'`, for tiles from {@link streetLineZoom}) or transparent (`'none'`). If
 * Google changes the dot colors, no dot matches and only the street rule applies.
 */
export function restyleGoogleStreetViewCoverage(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  streets: 'lines' | 'none',
): void {
  const pixelCount = width * height;
  // 0: other pixel, 1: unvisited dot pixel, 2: visited, keptDot: part of a kept dot.
  const state = new Uint8Array(pixelCount);
  let hasDotPixel = false;
  for (let index = 0; index < pixelCount; index += 1) {
    if (!isPhotospherePixel(pixels, index * 4)) continue;
    state[index] = 1;
    hasDotPixel = true;
  }
  if (hasDotPixel) markKeptDots(state, width, height);
  for (let offset = 0; offset < pixelCount * 4; offset += 4) {
    const alpha = streets === 'lines' ? streetLineAlpha(pixels, offset) : 0;
    if (alpha === 0) {
      pixels.fill(0, offset, offset + 4);
    } else {
      pixels.set(lineRgb, offset);
      pixels[offset + 3] = alpha;
    }
  }
  if (!hasDotPixel) return;
  paintAroundDots(pixels, state, width, height, rimGrowth, rimRgba);
  paintAroundDots(pixels, state, width, height, markerGrowth, photosphereMarkerRgba);
}

/**
 * Draws the street lines of `lines`, a tile one zoom deeper with the same size, at half
 * size into quarter (`quadrantX`, `quadrantY`) of `pixels`, under the photosphere discs
 * already there. Each target pixel takes the strongest line opacity of its 2×2 source
 * pixels, so halved lines keep a solid core instead of fading into the base map.
 */
export function underlayHalvedStreetLines(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  lines: Uint8ClampedArray,
  quadrantX: number,
  quadrantY: number,
): void {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const sourceRow = width * 4;
  for (let y = 0; y < halfHeight; y += 1) {
    for (let x = 0; x < halfWidth; x += 1) {
      const target =
        ((quadrantY * halfHeight + y) * width + quadrantX * halfWidth + x) * 4;
      if (pixels[target + 3] !== 0) continue;
      const source = (2 * y * width + 2 * x) * 4;
      const alpha = Math.max(
        streetLineAlpha(lines, source),
        streetLineAlpha(lines, source + 4),
        streetLineAlpha(lines, source + sourceRow),
        streetLineAlpha(lines, source + sourceRow + 4),
      );
      if (alpha === 0) continue;
      pixels.set(lineRgb, target);
      pixels[target + 3] = alpha;
    }
  }
}

/**
 * Keeps each 8-connected run of dot pixels large enough to be a photosphere dot, with
 * the pixels it encloses, as {@link keptDot}.
 */
function markKeptDots(state: Uint8Array, width: number, height: number): void {
  const pixelCount = width * height;
  // Breadth-first queue of the current 8-connected component, reused per component.
  const members = new Int32Array(pixelCount);
  for (let start = 0; start < pixelCount; start += 1) {
    if (state[start] !== 1) continue;
    state[start] = 2;
    members[0] = start;
    let count = 1;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    for (let cursor = 0; cursor < count; cursor += 1) {
      const index = members[cursor] ?? 0;
      const x = index % width;
      const y = (index - x) / width;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      for (
        let neighborY = Math.max(0, y - 1);
        neighborY <= Math.min(height - 1, y + 1);
        neighborY += 1
      ) {
        for (
          let neighborX = Math.max(0, x - 1);
          neighborX <= Math.min(width - 1, x + 1);
          neighborX += 1
        ) {
          const neighbor = neighborY * width + neighborX;
          if (state[neighbor] !== 1) continue;
          state[neighbor] = 2;
          members[count] = neighbor;
          count += 1;
        }
      }
    }
    const touchesEdge =
      minX === 0 || minY === 0 || maxX === width - 1 || maxY === height - 1;
    if (count < minimumDotArea && !(touchesEdge && count >= minimumEdgeDotArea))
      continue;
    for (let member = 0; member < count; member += 1) {
      state[members[member] ?? 0] = keptDot;
    }
    fillDotHoles(state, width, height, minX, minY, maxX, maxY);
  }
}

/**
 * Marks the pixels a kept dot encloses, such as the antialiased band between ring and
 * fill, so no unmatched gap shows through the disc. Bounding-box sides on the tile edge
 * seed nothing, because the dot continues in the neighboring tile.
 */
function fillDotHoles(
  state: Uint8Array,
  width: number,
  height: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): void {
  const boxWidth = maxX - minX + 1;
  const boxHeight = maxY - minY + 1;
  const outside = new Uint8Array(boxWidth * boxHeight);
  const queue = new Int32Array(boxWidth * boxHeight);
  let count = 0;
  for (let boxY = 0; boxY < boxHeight; boxY += 1) {
    for (let boxX = 0; boxX < boxWidth; boxX += 1) {
      const seedsOutside =
        (boxX === 0 && minX > 0) ||
        (boxY === 0 && minY > 0) ||
        (boxX === boxWidth - 1 && maxX < width - 1) ||
        (boxY === boxHeight - 1 && maxY < height - 1);
      const boxIndex = boxY * boxWidth + boxX;
      if (!seedsOutside || state[(minY + boxY) * width + minX + boxX] === keptDot) {
        continue;
      }
      outside[boxIndex] = 1;
      queue[count] = boxIndex;
      count += 1;
    }
  }
  for (let cursor = 0; cursor < count; cursor += 1) {
    const boxIndex = queue[cursor] ?? 0;
    const boxX = boxIndex % boxWidth;
    const boxY = (boxIndex - boxX) / boxWidth;
    for (const [neighborX, neighborY] of [
      [boxX - 1, boxY],
      [boxX + 1, boxY],
      [boxX, boxY - 1],
      [boxX, boxY + 1],
    ] as const) {
      if (
        neighborX < 0 ||
        neighborY < 0 ||
        neighborX >= boxWidth ||
        neighborY >= boxHeight
      ) {
        continue;
      }
      const neighbor = neighborY * boxWidth + neighborX;
      if (outside[neighbor] === 1) continue;
      if (state[(minY + neighborY) * width + minX + neighborX] === keptDot) continue;
      outside[neighbor] = 1;
      queue[count] = neighbor;
      count += 1;
    }
  }
  for (let boxIndex = 0; boxIndex < outside.length; boxIndex += 1) {
    if (outside[boxIndex] === 1) continue;
    const boxX = boxIndex % boxWidth;
    const boxY = (boxIndex - boxX) / boxWidth;
    state[(minY + boxY) * width + minX + boxX] = keptDot;
  }
}

/**
 * Paints every kept dot pixel and a disc of `radius` around each dot outline pixel; a
 * disc around an interior pixel adds nothing the outline discs do not already cover.
 */
function paintAroundDots(
  pixels: Uint8ClampedArray,
  state: Uint8Array,
  width: number,
  height: number,
  radius: number,
  rgba: readonly [number, number, number, number],
): void {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (state[index] !== keptDot) continue;
      pixels.set(rgba, index * 4);
      const interior =
        x > 0 &&
        y > 0 &&
        x < width - 1 &&
        y < height - 1 &&
        state[index - 1] === keptDot &&
        state[index + 1] === keptDot &&
        state[index - width] === keptDot &&
        state[index + width] === keptDot;
      if (interior) continue;
      for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
        for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
          const discX = x + offsetX;
          const discY = y + offsetY;
          if (
            offsetX * offsetX + offsetY * offsetY > radius * radius ||
            discX < 0 ||
            discY < 0 ||
            discX >= width ||
            discY >= height
          ) {
            continue;
          }
          pixels.set(rgba, (discY * width + discX) * 4);
        }
      }
    }
  }
}
