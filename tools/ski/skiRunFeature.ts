import { z } from 'zod';

const upstreamRun = z.object({
  type: z.literal('Feature'),
  properties: z.object({
    type: z.literal('run'),
    uses: z.array(z.string().min(1)),
    status: z.string().min(1),
    difficulty: z.string().nullish(),
    difficultyConvention: z.string().nullish(),
    ref: z.string().nullish(),
    name: z.string().nullish(),
    oneway: z.boolean().nullish(),
  }),
  geometry: z.object({
    type: z.enum(['LineString', 'Polygon']),
    coordinates: z.array(z.unknown()),
  }),
});

const position = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
  z.number().optional(),
]);
const line = z
  .array(position)
  .min(2)
  .refine((points) => {
    const start = points[0];
    return (
      start !== undefined &&
      points.some(([lon, lat]) => lon !== start[0] || lat !== start[1])
    );
  }, 'Line must have nonzero length');
const ring = z
  .array(position)
  .min(4)
  .refine((points) => {
    const start = points[0];
    const end = points.at(-1);
    if (end === undefined || start?.[0] !== end[0] || start[1] !== end[1]) {
      return false;
    }
    // Translate to the first vertex to avoid cancellation for small rings.
    let twiceArea = 0;
    let previousX = 0;
    let previousY = 0;
    for (const [lon, lat] of points) {
      const x = lon - start[0];
      const y = lat - start[1];
      twiceArea += previousX * y - previousY * x;
      previousX = x;
      previousY = y;
    }
    return twiceArea !== 0;
  }, 'Polygon rings must close and enclose nonzero area');
const polygon = z.array(ring).min(1);

type SkiColor = 'green' | 'blue' | 'red' | 'black' | 'orange' | 'grey';
type Position = [longitude: number, latitude: number];
export interface SkiRunFeature {
  type: 'Feature';
  geometry:
    | { type: 'LineString'; coordinates: Position[] }
    | { type: 'Polygon'; coordinates: Position[][] };
  properties: { color: SkiColor; label?: string; directed?: true };
}

function skiColor(
  convention: string | null | undefined,
  difficulty: string | null | undefined,
): SkiColor {
  if (
    convention !== 'europe' &&
    convention !== 'japan' &&
    convention !== 'north_america'
  ) {
    return 'grey';
  }
  switch (difficulty) {
    case 'novice':
      return 'green';
    case 'easy':
      return convention === 'europe' ? 'blue' : 'green';
    case 'intermediate':
      return convention === 'north_america' ? 'blue' : 'red';
    case 'advanced':
    case 'expert':
      return 'black';
    case 'freeride':
    case 'extreme':
      return 'orange';
    default:
      return 'grey';
  }
}

function withoutElevation([lon, lat]: z.infer<typeof position>): Position {
  return [lon, lat];
}

/** Return mapped operating downhill runs only; invalid retained geometry aborts the build. */
export function toSkiRunFeature(input: unknown): SkiRunFeature | null {
  const { properties, geometry } = upstreamRun.parse(input);
  if (!properties.uses.includes('downhill') || properties.status !== 'operating')
    return null;

  const ref = properties.ref?.trim();
  const name = properties.name?.trim();
  let label = name;
  if (ref) label = name && ref !== name ? `${ref} · ${name}` : ref;
  const output: SkiRunFeature['properties'] = {
    color: skiColor(properties.difficultyConvention, properties.difficulty),
  };
  if (label) output.label = label;

  if (geometry.type === 'Polygon') {
    const coordinates = polygon
      .parse(geometry.coordinates)
      .map((points) => points.map(withoutElevation));
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates },
      properties: output,
    };
  }

  const points = line.parse(geometry.coordinates);
  const startElevation = points[0]?.[2];
  const endElevation = points.at(-1)?.[2];
  const coordinates = points.map(withoutElevation);
  if (
    properties.oneway === true &&
    startElevation !== undefined &&
    endElevation !== undefined &&
    Math.abs(startElevation - endElevation) >= 5
  ) {
    if (startElevation < endElevation) coordinates.reverse();
    output.directed = true;
  }
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates },
    properties: output,
  };
}
