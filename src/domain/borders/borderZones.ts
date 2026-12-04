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
 * - ARM 1 km: Law ЗР-265 (2001) on the State Border caps the border zone at 5 km;
 *   the built-in uses 1 km — https://www.arlis.am/hy/acts/65131
 * - KAZ 25 km: Government Decree No. 356 of 16.04.2014 as amended 09.02.2021, item 1 —
 *   https://adilet.kz/ru/laws/doc-78917
 * - KGZ 50 km: Government Decree No. 172 of 04.04.2016, items 2–3 —
 *   https://cis-legislation.com/document.fwx?rgn=84427
 * - TJK 25 km: Law No. 481 of 01.08.1997 "On the State Border", art. 17 —
 *   https://base.spinform.ru/show_doc.fwx?rgn=2118
 * Every other country, including RUS, AZE, TUR, IRN, UZB, TKM, CHN, AFG, and PAK, uses
 * the 5 km default.
 */
export const builtInBorderZoneSettings: BorderZoneSettings = {
  defaultKilometers: 5,
  countryKilometers: { GEO: 5, ARM: 1, KAZ: 25, KGZ: 50, TJK: 25 },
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
/**
 * Grid cells of the zone piece and border segment indexes, in degrees. Pieces are queried
 * by point many times per edge, so their cells are small; segments are queried by a
 * piece's whole reach, up to the widest zone, so theirs are coarse.
 */
const pieceIndexCellDegrees = 0.02;
const segmentIndexCellDegrees = 0.1;
/**
 * Longer border segments are split so each strip's local frame stays within metres of
 * true distances; frames drift with distance from their origin's latitude.
 */
const maximumFanSegmentMeters = 2_000;
/**
 * Neighbouring parts of a split segment have normals about 1e-4 rad apart, so each part's
 * strip runs this fraction of the zone width into the next and leaves no crack between.
 */
const splitPartOverlapFraction = 1e-3;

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

function dot(first: Vector, second: Vector): number {
  return first.east * second.east + first.north * second.north;
}

/** The coordinate `offset` metres from `origin`; the inverse of `localOffset`. */
function fromLocal(origin: TrackCoordinate, offset: Vector): Position {
  return [
    origin[0] +
      offset.east /
        (EARTH_RADIUS_METERS * Math.cos(origin[1] * radiansPerDegree)) /
        radiansPerDegree,
    origin[1] + offset.north / EARTH_RADIUS_METERS / radiansPerDegree,
  ];
}

/**
 * The point `radiusMeters` along `direction` from `rayOrigin`, both in `frame`'s local
 * metres. The offset is taken at the ray's own origin over its mean latitude, so the full
 * width holds however far the ray starts or ends from `frame`.
 */
function fullReach(
  frame: TrackCoordinate,
  rayOrigin: Vector,
  direction: Vector,
  radiusMeters: number,
): Vector {
  const [longitude = 0, latitude = 0] = fromLocal(frame, rayOrigin);
  const reachedLatitude =
    latitude +
    (direction.north * radiusMeters) / EARTH_RADIUS_METERS / radiansPerDegree;
  const reachedLongitude =
    longitude +
    (direction.east * radiusMeters) /
      (EARTH_RADIUS_METERS *
        Math.cos(((latitude + reachedLatitude) / 2) * radiansPerDegree)) /
      radiansPerDegree;
  return localOffset(frame, [reachedLongitude, reachedLatitude]);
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

/** A border segment in a piece's local metre frame. */
interface LocalSegment {
  readonly start: Vector;
  readonly end: Vector;
}

/**
 * Rays swept by one parameter from 0 to `span` in a local metre frame. A zone piece is
 * what its rays cover up to `radiusMeters` or up to the first border line they meet,
 * whichever is nearer: the part of the piece inside its own country.
 */
interface RayFan {
  readonly span: number;
  readonly radiusMeters: number;
  readonly origin: (parameter: number) => Vector;
  readonly direction: (parameter: number) => Vector;
  /** Parameter intervals whose rays can meet `segment` within the fan's reach. */
  readonly coverage: (segment: LocalSegment) => readonly (readonly [number, number])[];
  /** Parameters at which `segment` crosses the fan's full reach. */
  readonly reachCrossings: (segment: LocalSegment) => readonly number[];
  /** The unobstructed far ends from `from` to `to`, both included. */
  readonly reach: (from: number, to: number) => readonly Vector[];
}

interface FarSide {
  /** The far ends of the rays in parameter order. */
  readonly points: readonly Vector[];
  /** The stretches of `points` at the full width: candidates for the zone's edge. */
  readonly openRuns: readonly (readonly Vector[])[];
}

/**
 * Distance along the ray to the line through `segment` and the crossing's fraction of
 * the segment; null when the ray runs parallel to it.
 */
function rayCrossing(
  origin: Vector,
  direction: Vector,
  segment: LocalSegment,
): { readonly distance: number; readonly fraction: number } | null {
  const along = {
    east: segment.end.east - segment.start.east,
    north: segment.end.north - segment.start.north,
  };
  const denominator = cross(direction, along);
  if (Math.abs(denominator) < 1e-12) return null;
  const toStart = {
    east: segment.start.east - origin.east,
    north: segment.start.north - origin.north,
  };
  return {
    distance: cross(toStart, along) / denominator,
    fraction: cross(toStart, direction) / denominator,
  };
}

/**
 * Border lines meet only at their ends, so between two consecutive break parameters,
 * segment ends and full-reach crossings, the nearest segment a ray meets stays the same
 * and the far side follows that segment exactly.
 */
function reachedFarSide(fan: RayFan, obstacles: readonly LocalSegment[]): FarSide {
  const spans = obstacles
    .flatMap((segment) =>
      fan.coverage(segment).map(([from, to]) => ({ segment, from, to })),
    )
    .filter(({ from, to }) => to > from)
    .sort((first, second) => first.from - second.from);
  const breaks = [0, fan.span];
  for (const span of spans) {
    breaks.push(span.from, span.to, ...fan.reachCrossings(span.segment));
  }
  breaks.sort((first, second) => first - second);
  const points: Vector[] = [];
  const openRuns: Vector[][] = [];
  let openRun: Vector[] | null = null;
  const append = (target: Vector[], additions: readonly Vector[]) => {
    for (const point of additions) {
      const last = target.at(-1);
      if (last?.east !== point.east || last.north !== point.north) target.push(point);
    }
  };
  let active: typeof spans = [];
  let nextSpan = 0;
  for (let index = 1; index < breaks.length; index += 1) {
    const from = Math.max(0, breaks[index - 1] ?? 0);
    const to = Math.min(fan.span, breaks[index] ?? 0);
    if (!(to > from)) continue;
    const middle = (from + to) / 2;
    for (
      let span = spans[nextSpan];
      span !== undefined && span.from <= middle;
      span = spans[nextSpan]
    ) {
      active.push(span);
      nextSpan += 1;
    }
    active = active.filter((span) => span.to >= middle);
    const origin = fan.origin(middle);
    const direction = fan.direction(middle);
    let nearest: LocalSegment | null = null;
    let nearestDistance = fan.radiusMeters;
    for (const { segment } of active) {
      const crossing = rayCrossing(origin, direction, segment);
      if (
        crossing !== null &&
        crossing.fraction >= -1e-9 &&
        crossing.fraction <= 1 + 1e-9 &&
        crossing.distance > 1e-6 &&
        crossing.distance < nearestDistance
      ) {
        nearest = segment;
        nearestDistance = crossing.distance;
      }
    }
    if (nearest === null) {
      const reach = fan.reach(from, to);
      append(points, reach);
      if (openRun === null) {
        openRun = [];
        openRuns.push(openRun);
      }
      append(openRun, reach);
      continue;
    }
    openRun = null;
    const blocking = nearest;
    const middleDistance = nearestDistance;
    append(
      points,
      [from, to].map((parameter) => {
        const rayOrigin = fan.origin(parameter);
        const rayDirection = fan.direction(parameter);
        const distance = Math.min(
          fan.radiusMeters,
          Math.max(
            0,
            rayCrossing(rayOrigin, rayDirection, blocking)?.distance ?? middleDistance,
          ),
        );
        return {
          east: rayOrigin.east + rayDirection.east * distance,
          north: rayOrigin.north + rayDirection.north * distance,
        };
      }),
    );
  }
  return { points, openRuns };
}

/**
 * Rays along a segment `length` metres long from `frame`, the segment's start, all along
 * `normal`.
 */
function segmentFan(
  frame: TrackCoordinate,
  length: number,
  tangent: Vector,
  normal: Vector,
  radiusMeters: number,
): RayFan {
  const at = (parameter: number, distance: number): Vector => ({
    east: tangent.east * parameter + normal.east * distance,
    north: tangent.north * parameter + normal.north * distance,
  });
  return {
    span: length,
    radiusMeters,
    origin: (parameter) => at(parameter, 0),
    direction: () => normal,
    coverage: ({ start, end }) => {
      const startAcross = dot(start, normal);
      const endAcross = dot(end, normal);
      if (
        Math.max(startAcross, endAcross) <= 0 ||
        Math.min(startAcross, endAcross) >= radiusMeters
      ) {
        return [];
      }
      const startAlong = dot(start, tangent);
      const endAlong = dot(end, tangent);
      return [
        [
          Math.max(0, Math.min(startAlong, endAlong)),
          Math.min(length, Math.max(startAlong, endAlong)),
        ],
      ];
    },
    reachCrossings: ({ start, end }) => {
      const startBeyond = dot(start, normal) - radiusMeters;
      const endBeyond = dot(end, normal) - radiusMeters;
      if (startBeyond * endBeyond >= 0) return [];
      const startAlong = dot(start, tangent);
      return [
        startAlong +
          (dot(end, tangent) - startAlong) * (startBeyond / (startBeyond - endBeyond)),
      ];
    },
    reach: (from, to) => [
      fullReach(frame, at(from, 0), normal, radiusMeters),
      fullReach(frame, at(to, 0), normal, radiusMeters),
    ],
  };
}

/** The angle from `from` to `point`, positive in the `turn` direction. */
function turnAngle(from: Vector, turn: 1 | -1, point: Vector): number {
  return Math.atan2(turn * cross(from, point), dot(from, point));
}

/**
 * Rays from `frame`, the fan's center, turning from `from` by up to `sweep` radians toward
 * `turn`.
 */
function pointFan(
  frame: TrackCoordinate,
  from: Vector,
  sweep: number,
  turn: 1 | -1,
  radiusMeters: number,
): RayFan {
  const direction = (angle: number): Vector => ({
    east: from.east * Math.cos(angle) - turn * from.north * Math.sin(angle),
    north: from.north * Math.cos(angle) + turn * from.east * Math.sin(angle),
  });
  const origin = { east: 0, north: 0 };
  return {
    span: sweep,
    radiusMeters,
    origin: () => origin,
    direction,
    coverage: (segment) => {
      if (distanceToSegmentMeters(segment.start, segment.end, origin) >= radiusMeters) {
        return [];
      }
      const startAngle = turnAngle(from, turn, segment.start);
      const endAngle = turnAngle(from, turn, segment.end);
      const low = Math.min(startAngle, endAngle);
      const high = Math.max(startAngle, endAngle);
      // A segment spanning more than π passes behind the origin, through ±π.
      return high - low <= Math.PI
        ? [[Math.max(0, low), Math.min(sweep, high)]]
        : [[Math.max(0, high), sweep]];
    },
    reachCrossings: ({ start, end }) => {
      const along = { east: end.east - start.east, north: end.north - start.north };
      const a = dot(along, along);
      const b = 2 * dot(start, along);
      const c = dot(start, start) - radiusMeters * radiusMeters;
      const discriminant = b * b - 4 * a * c;
      if (a === 0 || discriminant < 0) return [];
      return [-1, 1]
        .map((root) => (-b + root * Math.sqrt(discriminant)) / (2 * a))
        .filter((fraction) => fraction > 0 && fraction < 1)
        .map((fraction) =>
          turnAngle(from, turn, {
            east: start.east + along.east * fraction,
            north: start.north + along.north * fraction,
          }),
        );
    },
    reach: (from, to) => {
      const steps = Math.max(1, Math.ceil((to - from) / maximumArcStepRadians));
      return Array.from({ length: steps + 1 }, (_, step) =>
        fullReach(
          frame,
          origin,
          direction(from + ((to - from) * step) / steps),
          radiusMeters,
        ),
      );
    },
  };
}

interface LineSegment {
  readonly start: TrackCoordinate;
  readonly end: TrackCoordinate;
  /** Unit direction from `start` to `end`. */
  readonly tangent: Vector;
  /** The next segment is another part of the same straight segment. */
  readonly continuesStraight: boolean;
}

/** Border segments, each split into equal parts no longer than `maximumFanSegmentMeters`. */
function lineSegments(coordinates: readonly TrackCoordinate[]): readonly LineSegment[] {
  const segments: LineSegment[] = [];
  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1];
    const end = coordinates[index];
    if (start === undefined || end === undefined) continue;
    const tangent = unitVector(segmentTangent(start, end));
    if (tangent === null) continue;
    const parts = Math.ceil(
      geodesicDistanceMeters(start, end) / maximumFanSegmentMeters,
    );
    let partStart = start;
    for (let part = 1; part <= parts; part += 1) {
      const fraction = part / parts;
      const partEnd: TrackCoordinate =
        part === parts
          ? end
          : [
              start[0] + (end[0] - start[0]) * fraction,
              start[1] + (end[1] - start[1]) * fraction,
            ];
      segments.push({
        start: partStart,
        end: partEnd,
        tangent,
        continuesStraight: part < parts,
      });
      partStart = partEnd;
    }
  }
  return segments;
}

interface ZonePiece {
  readonly area: Feature<Polygon, BorderZoneProperties>;
  /** The piece's far side where it reaches the full width, away from every border. */
  readonly outerEdges: readonly (readonly Position[])[];
  readonly box: LongitudeLatitudeBox;
}

function zonePiece(
  origin: TrackCoordinate,
  ring: readonly Vector[],
  farSide: FarSide,
  country: string | null,
): ZonePiece {
  const coordinates = ring.map((point) => fromLocal(origin, point));
  return {
    area: {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [coordinates] },
      properties: { country },
    },
    outerEdges: farSide.openRuns.map((run) =>
      run.map((point) => fromLocal(origin, point)),
    ),
    box: boxOf(coordinates),
  };
}

/** A border segment end within this distance of a wedge's center leaves from it. */
const sameVertexMeters = 0.01;

/**
 * A wedge of rays from `center` turning from `from` to `to` over the smaller angle, with
 * the segments of its own line excluded from `obstaclesWithin`. The wedge starts square
 * to the segment it continues, which leaves `center` a right angle behind `from`. Another
 * border line leaving `center` between there and the wedge's end ends the wedge, as
 * another country lies past it; one leaving at or behind `from` leaves no wedge at all.
 */
function sectorPiece(
  center: TrackCoordinate,
  from: Vector,
  to: Vector,
  radiusMeters: number,
  country: string | null,
  obstaclesWithin: (outline: readonly Vector[]) => readonly LocalSegment[],
): ZonePiece | null {
  const turn = cross(from, to) < 0 ? -1 : 1;
  let sweep = Math.abs(Math.atan2(cross(from, to), dot(from, to)));
  const origin = { east: 0, north: 0 };
  const blocking: LocalSegment[] = [];
  for (const segment of obstaclesWithin([
    origin,
    ...pointFan(center, from, sweep, turn, radiusMeters).reach(0, sweep),
  ])) {
    const startDistance = Math.hypot(segment.start.east, segment.start.north);
    const endDistance = Math.hypot(segment.end.east, segment.end.north);
    if (Math.min(startDistance, endDistance) >= sameVertexMeters) {
      blocking.push(segment);
      continue;
    }
    const angle = turnAngle(
      from,
      turn,
      startDistance < sameVertexMeters ? segment.end : segment.start,
    );
    if (angle > -Math.PI / 2 && angle < sweep) sweep = Math.max(0, angle);
  }
  if (sweep === 0) return null;
  const farSide = reachedFarSide(
    pointFan(center, from, sweep, turn, radiusMeters),
    blocking,
  );
  return zonePiece(center, [origin, ...farSide.points, origin], farSide, country);
}

/** Indexes of the boxes sharing a grid cell with `query`; boxes are bucketed by cells. */
function boxIndex(
  boxes: readonly LongitudeLatitudeBox[],
  cellDegrees: number,
): (query: LongitudeLatitudeBox) => readonly number[] {
  // Rows stay within ±2^15 cells for cells of 0.003° and up, so keys never collide.
  const cellKey = (column: number, row: number) => column * 65_536 + row + 32_768;
  const forEachCell = (box: LongitudeLatitudeBox, visit: (key: number) => void) => {
    for (
      let column = Math.floor(box.west / cellDegrees);
      column <= Math.floor(box.east / cellDegrees);
      column += 1
    ) {
      for (
        let row = Math.floor(box.south / cellDegrees);
        row <= Math.floor(box.north / cellDegrees);
        row += 1
      ) {
        visit(cellKey(column, row));
      }
    }
  };
  const cells = new Map<number, number[]>();
  boxes.forEach((box, index) => {
    forEachCell(box, (key) => {
      const cell = cells.get(key);
      if (cell === undefined) cells.set(key, [index]);
      else cell.push(index);
    });
  });
  // Marks the boxes a query already returned, without allocating a set per query.
  const lastQuery = new Uint32Array(boxes.length);
  let query = 0;
  return (queryBox) => {
    const column = Math.floor(queryBox.west / cellDegrees);
    const row = Math.floor(queryBox.south / cellDegrees);
    // Points, the most frequent queries, touch one cell and need no deduplication.
    if (
      column === Math.floor(queryBox.east / cellDegrees) &&
      row === Math.floor(queryBox.north / cellDegrees)
    ) {
      return cells.get(cellKey(column, row)) ?? [];
    }
    query += 1;
    const found: number[] = [];
    forEachCell(queryBox, (key) => {
      for (const index of cells.get(key) ?? []) {
        if (lastQuery[index] === query) continue;
        lastQuery[index] = query;
        found.push(index);
      }
    });
    return found;
  };
}

/** Whether a piece other than `own` strictly contains `point`, boundaries excluded. */
function coveredByOtherPiece(
  pieces: readonly ZonePiece[],
): (point: TrackCoordinate, own: number) => boolean {
  const candidatesAt = boxIndex(
    pieces.map((piece) => piece.box),
    pieceIndexCellDegrees,
  );
  return (point, own) =>
    candidatesAt(pointBox(point)).some((index) => {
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
    for (const outerEdge of piece.outerEdges) {
      for (let vertex = 1; vertex < outerEdge.length; vertex += 1) {
        const [startLongitude = 0, startLatitude = 0] = outerEdge[vertex - 1] ?? [];
        const [endLongitude = 0, endLatitude = 0] = outerEdge[vertex] ?? [];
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
        // Both ends are sampled too, so coverage changing near an end is bisected.
        for (let part = 0; part <= parts; part += 1) {
          const fraction = part / parts;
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
    }
  });
  return edges;
}

/**
 * Each side's zone as a buffer on that side only: one piece per segment, a wedge at every
 * convex vertex, and a quarter-disc at each real line end, plus the merged zone's outer
 * edge. Every piece stops at the first border line its rays meet, so a zone never reaches
 * across a meandering border into the neighbouring country. Pieces overlap; the map layer
 * applies its opacity once per layer, so overlaps do not darken. With `area`, only pieces
 * that can reach it are built, while every line still stops them.
 */
export function buildBorderZones(
  lines: readonly BorderLine[],
  settings: BorderZoneSettings,
  area?: LongitudeLatitudeBox,
): BorderZoneCollection {
  // A map panned across the antimeridian reports longitudes past ±180°; lines never do.
  const shift =
    area === undefined ? 0 : 360 * Math.round((area.west + area.east) / 720);
  const within =
    area === undefined
      ? undefined
      : { ...area, west: area.west - shift, east: area.east - shift };
  const segmentsByLine = lines.map((line) =>
    lineSegments(simplifyLine(line.coordinates)),
  );
  const allSegments = segmentsByLine.flat();
  const segmentBoxes = allSegments.map((segment) =>
    boxOf([segment.start, segment.end]),
  );
  const segmentsTouching = boxIndex(segmentBoxes, segmentIndexCellDegrees);
  /**
   * Border segments near the unclipped `outline` of a piece, in `origin`'s local frame;
   * the margin covers the arc bulging past its chords.
   */
  const obstacles = (
    origin: TrackCoordinate,
    outline: readonly Vector[],
    radiusMeters: number,
    own: readonly LineSegment[],
  ): LocalSegment[] => {
    const reach = expandedBox(
      boxOf(outline.map((point) => fromLocal(origin, point))),
      radiusMeters * (1 - Math.cos(maximumArcStepRadians / 2)),
    );
    const found: LocalSegment[] = [];
    for (const index of segmentsTouching(reach)) {
      const segment = allSegments[index];
      const box = segmentBoxes[index];
      if (
        segment !== undefined &&
        box !== undefined &&
        !own.includes(segment) &&
        boxesOverlap(box, reach)
      ) {
        found.push({
          start: localOffset(origin, segment.start),
          end: localOffset(origin, segment.end),
        });
      }
    }
    return found;
  };
  const pieces: ZonePiece[] = [];
  lines.forEach((line, lineIndex) => {
    const segments = segmentsByLine[lineIndex] ?? [];
    const firstSegment = segments[0];
    const lastSegment = segments.at(-1);
    if (firstSegment === undefined || lastSegment === undefined) return;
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
      const addSector = (
        center: TrackCoordinate,
        from: Vector,
        to: Vector,
        own: readonly LineSegment[],
      ) => {
        if (
          within !== undefined &&
          !boxesOverlap(expandedBox(pointBox(center), radiusMeters), within)
        ) {
          return;
        }
        const piece = sectorPiece(center, from, to, radiusMeters, country, (outline) =>
          obstacles(center, outline, radiusMeters, own),
        );
        if (piece !== null) pieces.push(piece);
      };
      for (const [index, segment] of segments.entries()) {
        if (
          within !== undefined &&
          !boxesOverlap(
            expandedBox(boxOf([segment.start, segment.end]), radiusMeters),
            within,
          )
        ) {
          continue;
        }
        const end = localOffset(segment.start, segment.end);
        const length = Math.hypot(end.east, end.north);
        const tangent = { east: end.east / length, north: end.north / length };
        const span =
          length +
          (segment.continuesStraight ? radiusMeters * splitPartOverlapFraction : 0);
        const spanEnd = { east: tangent.east * span, north: tangent.north * span };
        const offset = normal(tangent);
        const reach = {
          east: offset.east * radiusMeters,
          north: offset.north * radiusMeters,
        };
        const farSide = reachedFarSide(
          segmentFan(segment.start, span, tangent, offset, radiusMeters),
          obstacles(
            segment.start,
            [
              { east: 0, north: 0 },
              spanEnd,
              { east: spanEnd.east + reach.east, north: spanEnd.north + reach.north },
              reach,
            ],
            radiusMeters,
            // The strip runs on into the next part of a split segment, which lies on its
            // own line and must not stop it.
            segment.continuesStraight
              ? [segment, ...segments.slice(index + 1, index + 2)]
              : [segment],
          ),
        );
        const origin = { east: 0, north: 0 };
        pieces.push(
          zonePiece(
            segment.start,
            [origin, spanEnd, ...farSide.points.toReversed(), origin],
            farSide,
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
        if (convex) {
          addSector(previous.end, normal(previous.tangent), normal(next.tangent), [
            previous,
            next,
          ]);
        }
      }
      if (line.startIsLineEnd) {
        addSector(
          firstSegment.start,
          normal(firstSegment.tangent),
          { east: -firstSegment.tangent.east, north: -firstSegment.tangent.north },
          [firstSegment],
        );
      }
      if (line.endIsLineEnd) {
        addSector(lastSegment.end, normal(lastSegment.tangent), lastSegment.tangent, [
          lastSegment,
        ]);
      }
    }
  });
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

function pointBox(coordinate: TrackCoordinate): LongitudeLatitudeBox {
  return {
    west: coordinate[0],
    south: coordinate[1],
    east: coordinate[0],
    north: coordinate[1],
  };
}

function boxesOverlap(first: LongitudeLatitudeBox, second: LongitudeLatitudeBox) {
  return (
    first.west <= second.east &&
    second.west <= first.east &&
    first.south <= second.north &&
    second.south <= first.north
  );
}

/** `box` grown by `meters` on every side, measured at its widest latitude. */
function expandedBox(box: LongitudeLatitudeBox, meters: number): LongitudeLatitudeBox {
  const latitudeDelta = meters / EARTH_RADIUS_METERS / radiansPerDegree;
  const widestLatitude = Math.min(
    89,
    Math.max(Math.abs(box.south), Math.abs(box.north)) + latitudeDelta,
  );
  const longitudeDelta = latitudeDelta / Math.cos(widestLatitude * radiansPerDegree);
  return {
    west: box.west - longitudeDelta,
    south: box.south - latitudeDelta,
    east: box.east + longitudeDelta,
    north: box.north + latitudeDelta,
  };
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
    const expanded = expandedBox(boxOf(line.coordinates), thresholdMeters);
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
  const candidatesAt = boxIndex(
    areas.map((area) => area.box),
    pieceIndexCellDegrees,
  );
  const entered = new Set<string | null>();
  const entries: TrackCoordinate[] = [];
  let wasInside = false;
  for (const sample of samples) {
    let inside = false;
    for (const index of candidatesAt(pointBox(sample))) {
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
