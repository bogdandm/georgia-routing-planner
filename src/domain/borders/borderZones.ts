import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type {
  Feature,
  FeatureCollection,
  LineString,
  Point,
  Polygon,
  Position,
} from 'geojson';

import type { TrackCoordinate } from '@/domain/tracks/gpx';
import {
  EARTH_RADIUS_METERS,
  geodesicDistanceMeters,
} from '@/domain/tracks/trackCalculations';

export interface BorderZoneSettings {
  /** Kilometres for countries without their own entry; 0 draws no zone. */
  readonly defaultKilometers: number;
  /** ISO 3166-1 alpha-3 code → kilometres, 0–100. */
  readonly countryKilometers: Readonly<Record<string, number>>;
}

export const maximumBorderZoneKilometers = 100;

/** A track this close to a state border gets its zones drawn and checked. */
export const borderZoneProximityMeters = 15_000;

/*
 * Built-in permit-zone widths:
 * - GEO 5 km: Law of Georgia on the State Border, border area up to 5 km —
 *   https://matsne.gov.ge/en/document/view/31966
 * - ARM 5 km: Law ЗР-265 (2001) on the State Border, border zone up to 5 km —
 *   https://www.arlis.am/hy/acts/65131
 * - KAZ 25 km: Government Decree No. 356 of 16.04.2014 as amended 09.02.2021, item 1 —
 *   https://adilet.kz/ru/laws/doc-78917
 * - KGZ 50 km: Government Decree No. 172 of 04.04.2016, items 2–3 —
 *   https://cis-legislation.com/document.fwx?rgn=84427
 * - TJK 25 km: Law No. 481 of 01.08.1997 "On the State Border", art. 17 —
 *   https://base.spinform.ru/show_doc.fwx?rgn=2118
 * - PAK 16 km: 10-mile foreigner restriction near the China/Afghanistan borders (UK FCDO) —
 *   https://www.gov.uk/foreign-travel-advice/pakistan/regional-risks
 * Every other country, including RUS, AZE, TUR, IRN, UZB, TKM, CHN, and AFG, whose laws
 * give no width in km, uses the 3 km default.
 */
export const builtInBorderZoneSettings: BorderZoneSettings = {
  defaultKilometers: 3,
  countryKilometers: { GEO: 5, ARM: 5, KAZ: 25, KGZ: 50, TJK: 25, PAK: 16 },
};

/** A land state border piece; `left`/`right` follow the vertex order with north up. */
export interface BorderLine {
  readonly coordinates: readonly TrackCoordinate[];
  readonly left: string | null;
  readonly right: string | null;
  /** False where the piece was cut at a tile edge rather than ending in the data. */
  readonly startIsLineEnd: boolean;
  readonly endIsLineEnd: boolean;
}

export interface BorderZoneProperties {
  readonly country: string | null;
}

/**
 * Polygons are the overlapping zone pieces; line strings are the zone's outer edge,
 * drawn where no other piece covers it; points mark where a track enters the zones.
 */
export type BorderZoneCollection = FeatureCollection<
  Polygon | LineString | Point,
  BorderZoneProperties
>;

const radiansPerDegree = Math.PI / 180;
const simplificationToleranceMeters = 10;
const maximumArcStepRadians = 15 * radiansPerDegree;
/** The zone edge is sampled this often for coverage by other pieces. */
const edgePartMeters = 150;
/** Six halvings of a ~150 m part place a coverage change within about 2.5 m. */
const edgeTransitionBisections = 6;
/** Grid cell of the piece index, in degrees. */
const pieceIndexCellDegrees = 0.1;

/** A direction or offset in metres in a local east/north frame. */
interface Vector {
  readonly east: number;
  readonly north: number;
}

export function borderZoneKilometers(
  settings: BorderZoneSettings,
  country: string | null,
): number {
  if (country === null) return settings.defaultKilometers;
  return settings.countryKilometers[country] ?? settings.defaultKilometers;
}

export function largestBorderZoneKilometers(settings: BorderZoneSettings): number {
  return Math.max(
    settings.defaultKilometers,
    ...Object.values(settings.countryKilometers),
  );
}

/** All segments as one ordered sample list with no gap wider than `spacingMeters`. */
export function densifyTrack(
  segments: readonly (readonly TrackCoordinate[])[],
  spacingMeters: number,
): readonly TrackCoordinate[] {
  const points = segments.flat();
  const first = points[0];
  if (first === undefined) return [];
  const samples: TrackCoordinate[] = [first];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (start === undefined || end === undefined) continue;
    const steps = Math.ceil(geodesicDistanceMeters(start, end) / spacingMeters);
    // Across the antimeridian the short way runs through ±180°, not around the globe.
    const rawLongitudeDelta = end[0] - start[0];
    const longitudeDelta =
      rawLongitudeDelta - 360 * Math.round(rawLongitudeDelta / 360);
    for (let step = 1; step <= steps; step += 1) {
      const fraction = step / steps;
      const longitude = start[0] + longitudeDelta * fraction;
      samples.push(
        step === steps
          ? end
          : [
              longitude - 360 * Math.round(longitude / 360),
              start[1] + (end[1] - start[1]) * fraction,
            ],
      );
    }
  }
  return samples;
}

function segmentTangent(start: TrackCoordinate, end: TrackCoordinate): Vector {
  const middleLatitude = ((start[1] + end[1]) / 2) * radiansPerDegree;
  return {
    east:
      (end[0] - start[0]) *
      radiansPerDegree *
      EARTH_RADIUS_METERS *
      Math.cos(middleLatitude),
    north: (end[1] - start[1]) * radiansPerDegree * EARTH_RADIUS_METERS,
  };
}

function unitVector(vector: Vector): Vector | null {
  const length = Math.hypot(vector.east, vector.north);
  return length === 0
    ? null
    : { east: vector.east / length, north: vector.north / length };
}

function cross(first: Vector, second: Vector): number {
  return first.east * second.north - first.north * second.east;
}

function offsetCoordinate(
  origin: TrackCoordinate,
  eastMeters: number,
  northMeters: number,
): Position {
  const latitude = origin[1] + northMeters / EARTH_RADIUS_METERS / radiansPerDegree;
  const longitude =
    origin[0] +
    eastMeters /
      (EARTH_RADIUS_METERS *
        Math.cos(((origin[1] + latitude) / 2) * radiansPerDegree)) /
      radiansPerDegree;
  return [longitude, latitude];
}

/** Metres east and north of `origin`, measured at `origin`'s latitude. */
function localOffset(origin: TrackCoordinate, point: TrackCoordinate): Vector {
  return {
    east:
      (point[0] - origin[0]) *
      radiansPerDegree *
      EARTH_RADIUS_METERS *
      Math.cos(origin[1] * radiansPerDegree),
    north: (point[1] - origin[1]) * radiansPerDegree * EARTH_RADIUS_METERS,
  };
}

function distanceToSegmentMeters(start: Vector, end: Vector, point: Vector): number {
  const east = end.east - start.east;
  const north = end.north - start.north;
  const lengthSquared = east * east + north * north;
  const fraction =
    lengthSquared === 0
      ? 0
      : Math.min(
          1,
          Math.max(
            0,
            ((point.east - start.east) * east + (point.north - start.north) * north) /
              lengthSquared,
          ),
        );
  return Math.hypot(
    point.east - (start.east + east * fraction),
    point.north - (start.north + north * fraction),
  );
}

/** Douglas–Peucker at 10 m, keeping both endpoints and dropping repeated vertices. */
function simplifyLine(
  coordinates: readonly TrackCoordinate[],
): readonly TrackCoordinate[] {
  const unique = coordinates.filter(
    (coordinate, index) =>
      index === 0 ||
      coordinate[0] !== coordinates[index - 1]?.[0] ||
      coordinate[1] !== coordinates[index - 1]?.[1],
  );
  const origin = unique[0];
  if (origin === undefined || unique.length < 3) return unique;
  const local = unique.map((coordinate) => localOffset(origin, coordinate));
  const keep = new Array<boolean>(unique.length).fill(false);
  keep[0] = true;
  keep[unique.length - 1] = true;
  const ranges: [number, number][] = [[0, unique.length - 1]];
  for (let range = ranges.pop(); range !== undefined; range = ranges.pop()) {
    const [first, last] = range;
    const start = local[first];
    const end = local[last];
    if (start === undefined || end === undefined) continue;
    let farthest = -1;
    let farthestDistance = simplificationToleranceMeters;
    for (let index = first + 1; index < last; index += 1) {
      const point = local[index];
      if (point === undefined) continue;
      const distance = distanceToSegmentMeters(start, end, point);
      if (distance > farthestDistance) {
        farthest = index;
        farthestDistance = distance;
      }
    }
    if (farthest === -1) continue;
    keep[farthest] = true;
    ranges.push([first, farthest], [farthest, last]);
  }
  return unique.filter((_, index) => keep[index]);
}

/** `[center, arc from `from` to `to` over the smaller angle at `radius`, center]`. */
function sectorRing(
  center: TrackCoordinate,
  from: Vector,
  to: Vector,
  radiusMeters: number,
): Position[] {
  const startAngle = Math.atan2(from.north, from.east);
  const sweep = Math.atan2(
    cross(from, to),
    from.east * to.east + from.north * to.north,
  );
  const steps = Math.max(1, Math.ceil(Math.abs(sweep) / maximumArcStepRadians));
  const ring: Position[] = [[center[0], center[1]]];
  for (let step = 0; step <= steps; step += 1) {
    const angle = startAngle + (sweep * step) / steps;
    ring.push(
      offsetCoordinate(
        center,
        radiusMeters * Math.cos(angle),
        radiusMeters * Math.sin(angle),
      ),
    );
  }
  ring.push([center[0], center[1]]);
  return ring;
}

interface LineSegment {
  readonly start: TrackCoordinate;
  readonly end: TrackCoordinate;
  /** Unit direction from `start` to `end`. */
  readonly tangent: Vector;
}

function lineSegments(coordinates: readonly TrackCoordinate[]): readonly LineSegment[] {
  const segments: LineSegment[] = [];
  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1];
    const end = coordinates[index];
    if (start === undefined || end === undefined) continue;
    const tangent = unitVector(segmentTangent(start, end));
    if (tangent !== null) segments.push({ start, end, tangent });
  }
  return segments;
}

interface ZonePiece {
  readonly area: Feature<Polygon, BorderZoneProperties>;
  /** The piece's side away from the border: a quad's far edge or a sector's arc. */
  readonly outerEdge: readonly Position[];
  readonly box: LongitudeLatitudeBox;
}

function zonePiece(
  ring: Position[],
  outerEdge: readonly Position[],
  country: string | null,
): ZonePiece {
  return {
    area: {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: { country },
    },
    outerEdge,
    box: boxOf(ring),
  };
}

function sectorPiece(
  center: TrackCoordinate,
  from: Vector,
  to: Vector,
  radiusMeters: number,
  country: string | null,
): ZonePiece {
  const ring = sectorRing(center, from, to, radiusMeters);
  return zonePiece(ring, ring.slice(1, -1), country);
}

/** Indexes of the boxes touching `point`'s grid cell; boxes are bucketed by grid cells. */
function boxIndex(
  boxes: readonly LongitudeLatitudeBox[],
): (point: TrackCoordinate) => readonly number[] {
  const cellKey = (column: number, row: number) => `${String(column)}/${String(row)}`;
  const cells = new Map<string, number[]>();
  boxes.forEach((box, index) => {
    for (
      let column = Math.floor(box.west / pieceIndexCellDegrees);
      column <= Math.floor(box.east / pieceIndexCellDegrees);
      column += 1
    ) {
      for (
        let row = Math.floor(box.south / pieceIndexCellDegrees);
        row <= Math.floor(box.north / pieceIndexCellDegrees);
        row += 1
      ) {
        const cell = cells.get(cellKey(column, row));
        if (cell === undefined) cells.set(cellKey(column, row), [index]);
        else cell.push(index);
      }
    }
  });
  return (point) =>
    cells.get(
      cellKey(
        Math.floor(point[0] / pieceIndexCellDegrees),
        Math.floor(point[1] / pieceIndexCellDegrees),
      ),
    ) ?? [];
}

/** Whether a piece other than `own` strictly contains `point`, boundaries excluded. */
function coveredByOtherPiece(
  pieces: readonly ZonePiece[],
): (point: TrackCoordinate, own: number) => boolean {
  const candidatesAt = boxIndex(pieces.map((piece) => piece.box));
  return (point, own) =>
    candidatesAt(point).some((index) => {
      const piece = pieces[index];
      return (
        index !== own &&
        piece !== undefined &&
        boxContains(piece.box, point) &&
        booleanPointInPolygon([point[0], point[1]], piece.area, {
          ignoreBoundary: true,
        })
      );
    });
}

/**
 * The parts of every piece's outer edge that no other piece covers: the outline of the
 * merged zone away from the border. Merging the polygons themselves ran out of memory on
 * real mountain borders, so the edge is sampled every ~150 m and each change of coverage
 * between two samples is located by bisection to within a few metres.
 */
function zoneEdges(
  pieces: readonly ZonePiece[],
): Feature<LineString, BorderZoneProperties>[] {
  const isCovered = coveredByOtherPiece(pieces);
  const edges: Feature<LineString, BorderZoneProperties>[] = [];
  pieces.forEach((piece, pieceIndex) => {
    let run: Position[] = [];
    const flush = () => {
      if (run.length >= 2) {
        edges.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: run },
          properties: piece.area.properties,
        });
      }
      run = [];
    };
    for (let vertex = 1; vertex < piece.outerEdge.length; vertex += 1) {
      const [startLongitude = 0, startLatitude = 0] = piece.outerEdge[vertex - 1] ?? [];
      const [endLongitude = 0, endLatitude = 0] = piece.outerEdge[vertex] ?? [];
      const parts = Math.max(
        1,
        Math.ceil(
          geodesicDistanceMeters(
            [startLongitude, startLatitude],
            [endLongitude, endLatitude],
          ) / edgePartMeters,
        ),
      );
      const at = (fraction: number): Position => [
        startLongitude + (endLongitude - startLongitude) * fraction,
        startLatitude + (endLatitude - startLatitude) * fraction,
      ];
      const coveredAt = (fraction: number) => {
        const [longitude = 0, latitude = 0] = at(fraction);
        return isCovered([longitude, latitude], pieceIndex);
      };
      const transition = (from: number, to: number, fromCovered: boolean) => {
        let low = from;
        let high = to;
        for (let step = 0; step < edgeTransitionBisections; step += 1) {
          const middle = (low + high) / 2;
          if (coveredAt(middle) === fromCovered) low = middle;
          else high = middle;
        }
        return (low + high) / 2;
      };
      let previous: { readonly fraction: number; readonly covered: boolean } | null =
        null;
      for (let part = 0; part < parts; part += 1) {
        const fraction = (part + 0.5) / parts;
        const covered = coveredAt(fraction);
        if (previous === null) {
          // A run reaching this segment's start continues only if it stays uncovered.
          if (covered) flush();
          else if (run.length === 0) run.push(at(0));
        } else if (covered !== previous.covered) {
          const boundary = at(
            transition(previous.fraction, fraction, previous.covered),
          );
          if (covered) {
            run.push(boundary);
            flush();
          } else {
            run = [boundary];
          }
        }
        previous = { fraction, covered };
      }
      if (previous !== null && !previous.covered) run.push(at(1));
    }
    flush();
  });
  return edges;
}

/**
 * Each side's zone as a buffer on that side only: one quad per segment, a wedge at every
 * convex vertex, and a quarter-disc at each real line end, plus the merged zone's outer
 * edge. Pieces overlap; the map layer applies its opacity once per layer, so overlaps do
 * not darken.
 */
export function buildBorderZones(
  lines: readonly BorderLine[],
  settings: BorderZoneSettings,
): BorderZoneCollection {
  const pieces: ZonePiece[] = [];
  for (const line of lines) {
    const segments = lineSegments(simplifyLine(line.coordinates));
    const firstSegment = segments[0];
    const lastSegment = segments.at(-1);
    if (firstSegment === undefined || lastSegment === undefined) continue;
    for (const side of ['left', 'right'] as const) {
      const country = line[side];
      const kilometers = borderZoneKilometers(settings, country);
      if (kilometers <= 0) continue;
      const radiusMeters = kilometers * 1_000;
      const sign = side === 'left' ? 1 : -1;
      const normal = (tangent: Vector): Vector => ({
        east: -tangent.north * sign,
        north: tangent.east * sign,
      });
      for (const segment of segments) {
        const offset = normal(segment.tangent);
        const outerStart = offsetCoordinate(
          segment.start,
          offset.east * radiusMeters,
          offset.north * radiusMeters,
        );
        const outerEnd = offsetCoordinate(
          segment.end,
          offset.east * radiusMeters,
          offset.north * radiusMeters,
        );
        pieces.push(
          zonePiece(
            [
              [segment.start[0], segment.start[1]],
              [segment.end[0], segment.end[1]],
              outerEnd,
              outerStart,
              [segment.start[0], segment.start[1]],
            ],
            [outerStart, outerEnd],
            country,
          ),
        );
      }
      for (let index = 1; index < segments.length; index += 1) {
        const previous = segments[index - 1];
        const next = segments[index];
        if (previous === undefined || next === undefined) continue;
        const turn = cross(previous.tangent, next.tangent);
        const convex = side === 'left' ? turn < 0 : turn > 0;
        if (!convex) continue;
        pieces.push(
          sectorPiece(
            previous.end,
            normal(previous.tangent),
            normal(next.tangent),
            radiusMeters,
            country,
          ),
        );
      }
      if (line.startIsLineEnd) {
        const outward = {
          east: -firstSegment.tangent.east,
          north: -firstSegment.tangent.north,
        };
        pieces.push(
          sectorPiece(
            firstSegment.start,
            normal(firstSegment.tangent),
            outward,
            radiusMeters,
            country,
          ),
        );
      }
      if (line.endIsLineEnd) {
        pieces.push(
          sectorPiece(
            lastSegment.end,
            normal(lastSegment.tangent),
            lastSegment.tangent,
            radiusMeters,
            country,
          ),
        );
      }
    }
  }
  return {
    type: 'FeatureCollection',
    features: [...pieces.map((piece) => piece.area), ...zoneEdges(pieces)],
  };
}

interface LongitudeLatitudeBox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

function boxOf(coordinates: readonly (readonly number[])[]): LongitudeLatitudeBox {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [longitude = 0, latitude = 0] of coordinates) {
    west = Math.min(west, longitude);
    south = Math.min(south, latitude);
    east = Math.max(east, longitude);
    north = Math.max(north, latitude);
  }
  return { west, south, east, north };
}

function boxContains(box: LongitudeLatitudeBox, coordinate: TrackCoordinate): boolean {
  return (
    coordinate[0] >= box.west &&
    coordinate[0] <= box.east &&
    coordinate[1] >= box.south &&
    coordinate[1] <= box.north
  );
}

/** Whether a sample lies within 15 km, or a wider side's own zone, of some border line. */
export function isNearBorder(
  samples: readonly TrackCoordinate[],
  lines: readonly BorderLine[],
  settings: BorderZoneSettings,
): boolean {
  for (const line of lines) {
    const thresholdMeters = Math.max(
      borderZoneProximityMeters,
      borderZoneKilometers(settings, line.left) * 1_000,
      borderZoneKilometers(settings, line.right) * 1_000,
    );
    const box = boxOf(line.coordinates);
    const latitudeDelta = thresholdMeters / EARTH_RADIUS_METERS / radiansPerDegree;
    const widestLatitude = Math.min(
      89,
      Math.max(Math.abs(box.south), Math.abs(box.north)) + latitudeDelta,
    );
    const longitudeDelta = latitudeDelta / Math.cos(widestLatitude * radiansPerDegree);
    const expanded = {
      west: box.west - longitudeDelta,
      south: box.south - latitudeDelta,
      east: box.east + longitudeDelta,
      north: box.north + latitudeDelta,
    };
    for (const sample of samples) {
      if (!boxContains(expanded, sample)) continue;
      const here = { east: 0, north: 0 };
      for (let index = 1; index < line.coordinates.length; index += 1) {
        const start = line.coordinates[index - 1];
        const end = line.coordinates[index];
        if (start === undefined || end === undefined) continue;
        if (
          distanceToSegmentMeters(
            localOffset(sample, start),
            localOffset(sample, end),
            here,
          ) <= thresholdMeters
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export interface BorderZoneCrossings {
  /** Distinct zone countries the samples enter, in order of first entry. */
  readonly entered: readonly (string | null)[];
  /**
   * Where the samples pass from outside every zone into one; a track starting inside a
   * zone enters at its start.
   */
  readonly entries: readonly TrackCoordinate[];
}

export function borderZoneCrossings(
  samples: readonly TrackCoordinate[],
  zones: BorderZoneCollection,
): BorderZoneCrossings {
  const areas = zones.features.flatMap(({ geometry, properties }) =>
    geometry.type === 'Polygon'
      ? [
          {
            geometry,
            country: properties.country,
            box: boxOf(geometry.coordinates[0] ?? []),
          },
        ]
      : [],
  );
  const candidatesAt = boxIndex(areas.map((area) => area.box));
  const entered = new Set<string | null>();
  const entries: TrackCoordinate[] = [];
  let wasInside = false;
  for (const sample of samples) {
    let inside = false;
    for (const index of candidatesAt(sample)) {
      const area = areas[index];
      if (
        area === undefined ||
        !boxContains(area.box, sample) ||
        !booleanPointInPolygon([sample[0], sample[1]], area.geometry)
      ) {
        continue;
      }
      inside = true;
      entered.add(area.country);
    }
    if (inside && !wasInside) entries.push(sample);
    wasInside = inside;
  }
  return { entered: [...entered], entries };
}
