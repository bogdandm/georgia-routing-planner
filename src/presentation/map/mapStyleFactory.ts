import type {
  ExpressionSpecification,
  LayerSpecification,
  LineLayerSpecification,
  RasterLayerSpecification,
  SourceSpecification,
  StyleSpecification,
  SymbolLayerSpecification,
} from 'maplibre-gl';
import type { FeatureCollection, MultiLineString, Point } from 'geojson';

import type { MapProviderConfiguration } from '@/bootstrap/configuration/MapProviderConfiguration';
import {
  satelliteSceneBounds,
  type SatelliteScene,
} from '@/domain/satellite/SatelliteScene';
import {
  basemapImageIds,
  importedTrackEndpointImageIds,
  importedTrackLayerIds,
  importedTrackTimeLabelImageId,
  mapInsertionPoints,
  mapLayerIds,
  mapSourceIds,
  naprOrthophotoLayerIds,
  naprOrthophotoSourceIds,
  satelliteBasemapLayerIds,
  sentinelMapLayerIds,
  sovietTopographicLayerIds,
  sovietTopographicSourceIds,
} from '@/presentation/map/mapIds';
import {
  cyrillicIotatingPredecessors,
  cyrillicLatin,
  georgianLatin,
  georgianMkhedruliStart,
} from '@/domain/tracks/trackNaming';
import {
  mapVisualModePaint,
  mapVisualPalette,
  type MapVisualModePaint,
} from '@/presentation/map/mapVisualPalette';
import { pmtilesArchiveUrl } from '@/presentation/map/PmtilesProtocol';
import type { SatelliteComparisonOverlays } from '@/presentation/map/MapLibreLayerController';
import {
  createContourLabelLayer,
  createContourLineLayer,
  createReliefShadeLayer,
} from '@/presentation/map/terrainOverlayStyle';
import type { TrackEndpointKind } from '@/presentation/map/trackEndpointIcons';

export const importedTrackCasingWidth = 7;
export const importedTrackLineWidth = 4;

export interface ImportedTrackEndpoint {
  readonly kind: TrackEndpointKind;
  readonly coordinate: readonly [number, number];
}

export type ImportedTrackEndpointCollection = FeatureCollection<
  Point,
  { readonly endpoint: TrackEndpointKind }
>;

/** The imported track exactly as the main map draws it, read once for another map. */
export interface ImportedTrackOverlaySnapshot {
  readonly geometry: MultiLineString;
  readonly endpoints: ImportedTrackEndpointCollection;
  readonly opacity: number;
  readonly visible: boolean;
}

export function createImportedTrackEndpointCollection(
  endpoints: readonly ImportedTrackEndpoint[],
): ImportedTrackEndpointCollection {
  return {
    type: 'FeatureCollection',
    features: endpoints.map(({ kind, coordinate }) => ({
      type: 'Feature',
      properties: { endpoint: kind },
      geometry: { type: 'Point', coordinates: [...coordinate] },
    })),
  };
}

/** The casing below and the line above it share the imported track source. */
export function createImportedTrackLineLayer(
  kind: 'casing' | 'line',
  visible: boolean,
  opacity: number,
): LineLayerSpecification {
  const casing = kind === 'casing';
  return {
    id: casing ? importedTrackLayerIds.casing : importedTrackLayerIds.line,
    type: 'line',
    source: mapSourceIds.importedTrack,
    layout: {
      visibility: visible ? 'visible' : 'none',
      'line-cap': 'round',
      'line-join': 'round',
    },
    paint: {
      'line-color': casing
        ? mapVisualPalette.userGeometry.gpxTrackCasing
        : mapVisualPalette.userGeometry.gpxTrack,
      'line-width': casing ? importedTrackCasingWidth : importedTrackLineWidth,
      'line-opacity': opacity,
    },
  };
}

/**
 * Start and finish icons; the map must provide `importedTrackEndpointImageIds`. They always
 * show and, like the endpoint times, hide basemap labels they would overlap.
 */
export function createImportedTrackEndpointLayer(
  visible: boolean,
  opacity: number,
): SymbolLayerSpecification {
  return {
    id: importedTrackLayerIds.endpoints,
    type: 'symbol',
    source: mapSourceIds.importedTrackEndpoints,
    layout: {
      visibility: visible ? 'visible' : 'none',
      'icon-image': [
        'match',
        ['get', 'endpoint'],
        'start',
        importedTrackEndpointImageIds.start,
        importedTrackEndpointImageIds.finish,
      ],
      'icon-allow-overlap': true,
      // Source order, not screen position, decides which coincident icon is on top.
      'symbol-z-order': 'source',
    },
    paint: { 'icon-opacity': opacity },
  };
}

/** A clock time on a track: beside its start or finish icon, or at a full hour. */
export interface ImportedTrackTimeLabel {
  /** Hourly times centre on their point; endpoint times extend to one side of the icon. */
  readonly placement: 'hour' | 'left' | 'right';
  readonly coordinate: readonly [number, number];
  readonly time: string;
}

export function createImportedTrackTimeLabelCollection(
  labels: readonly ImportedTrackTimeLabel[],
): FeatureCollection<
  Point,
  { readonly placement: ImportedTrackTimeLabel['placement']; readonly time: string }
> {
  return {
    type: 'FeatureCollection',
    features: labels.map(({ placement, coordinate, time }) => ({
      type: 'Feature',
      properties: { placement, time },
      geometry: { type: 'Point', coordinates: [...coordinate] },
    })),
  };
}

/** Ems from the endpoint icon centre to the label text; the icon covers the label's end. */
const endpointTimeOffsetEms = 0.9;

/**
 * Time labels in white on track-coloured rounded rectangles; the map must provide
 * `importedTrackTimeLabelImageId`. They sit above the basemap labels, so those yield to
 * them. Endpoint times always show on their side of the icon. Hourly times yield to the
 * endpoint icons and times.
 */
export function createImportedTrackTimeLayer(
  labels: 'endpoint' | 'hour',
  visible: boolean,
  opacity: number,
): SymbolLayerSpecification {
  const endpoint = labels === 'endpoint';
  const isHour: ExpressionSpecification = ['==', ['get', 'placement'], 'hour'];
  const layout: NonNullable<SymbolLayerSpecification['layout']> = {
    visibility: visible ? 'visible' : 'none',
    'text-field': ['get', 'time'],
    'text-font': ['Noto Sans Regular'],
    'text-size': 12,
    'icon-image': importedTrackTimeLabelImageId,
    'icon-text-fit': 'both',
    'icon-text-fit-padding': [1, 5, 1, 5],
  };
  if (endpoint) {
    layout['text-anchor'] = ['match', ['get', 'placement'], 'right', 'left', 'right'];
    layout['text-offset'] = [
      'match',
      ['get', 'placement'],
      'right',
      ['literal', [endpointTimeOffsetEms, 0]],
      ['literal', [-endpointTimeOffsetEms, 0]],
    ];
    layout['text-allow-overlap'] = true;
    layout['icon-allow-overlap'] = true;
  }
  return {
    id: endpoint
      ? importedTrackLayerIds.endpointTimes
      : importedTrackLayerIds.hourTimes,
    type: 'symbol',
    source: mapSourceIds.importedTrackTimeLabels,
    filter: endpoint ? ['!', isHour] : isHour,
    layout,
    paint: {
      'text-color': mapVisualPalette.userGeometry.gpxTrackLabel,
      'text-opacity': opacity,
      'icon-opacity': opacity,
    },
  };
}

/** Sentinel scene raster paint on the main map and in comparison panes. */
export const sentinelRasterPaint = {
  'raster-opacity': 1,
  'raster-fade-duration': 0,
} as const satisfies RasterLayerSpecification['paint'];

/** Sentinel scene footprint outline on the main map and in comparison panes. */
export const satelliteFootprintPaint = {
  'line-color': mapVisualPalette.userGeometry.satelliteFootprint,
  'line-width': 2.5,
  'line-opacity': 0.95,
} as const satisfies LineLayerSpecification['paint'];

/** Land-cover kinds with a GOST sign; both providers use these OSM values. */
const patternedLandcoverSubclasses = [
  'scrub',
  'shrubbery',
  'heath',
  'orchard',
  'vineyard',
  'plant_nursery',
  'scree',
  'shingle',
];

/** Longer labels are shown unchanged: the expression romanizes one position at a time. */
const romanizedLabelMaximumLength = 40;

/** Romanized output for each lower-case Georgian and Cyrillic letter, grouped by output. */
const romanizationMatchArguments: readonly (string | string[])[] = (() => {
  const lettersByLatin = new Map<string, string[]>();
  const add = (letter: string, latin: string) => {
    lettersByLatin.set(latin, [...(lettersByLatin.get(latin) ?? []), letter]);
  };
  georgianLatin.forEach((latin, index) => {
    add(String.fromCharCode(georgianMkhedruliStart + index), latin);
  });
  for (const [letter, latin] of Object.entries(cyrillicLatin)) add(letter, latin);
  return [...lettersByLatin].flatMap(([latin, letters]) => [letters, latin]);
})();

/**
 * Mirrors `romanizePlaceLabel` for the character at `index` of the `label` variable.
 * MapLibre expressions have no string replacement, so each position is matched alone.
 * A character is a letter exactly when it has distinct cases, which also holds for
 * Georgian (Mkhedruli/Mtavruli) and Cyrillic. On features with a Georgian name, Latin
 * `q` not followed by `u` is written `k`: OSM English names keep the national system's
 * `q` for ყ (Qelitsadi Lake), while signs and guides write Kelitsadi.
 */
function romanizedCharacterExpression(index: number): ExpressionSpecification {
  const label: ExpressionSpecification = ['var', 'label'];
  const character: ExpressionSpecification = ['var', 'character'];
  const lower: ExpressionSpecification = ['var', 'lower'];
  const latin: ExpressionSpecification = ['var', 'latin'];
  const previous: ExpressionSpecification = ['slice', label, index - 1, index];
  const atWordStart: ExpressionSpecification | boolean = index === 0 || [
    '==',
    ['downcase', previous],
    ['upcase', previous],
  ];
  const iotated: ExpressionSpecification | boolean = index === 0 || [
    'any',
    atWordStart,
    ['in', ['downcase', previous], cyrillicIotatingPredecessors],
  ];
  const georgianQ: ExpressionSpecification = [
    'all',
    ['var', 'georgianName'],
    ['!=', ['downcase', ['slice', label, index + 1, index + 2]], 'u'],
  ];
  return [
    'let',
    'character',
    ['slice', label, index, index + 1],
    [
      'let',
      'lower',
      ['downcase', character],
      [
        'let',
        'latin',
        [
          'match',
          lower,
          ['е', 'ё'],
          ['case', iotated, 'ye', 'e'],
          'q',
          ['case', georgianQ, 'k', 'q'],
          ...romanizationMatchArguments,
          character,
        ],
        [
          'case',
          [
            'case',
            ['all', ['>=', lower, 'ა'], ['<=', lower, 'ჿ']],
            atWordStart,
            ['!=', character, lower],
          ],
          ['concat', ['upcase', ['slice', latin, 0, 1]], ['slice', latin, 1]],
          latin,
        ],
      ],
    ],
  ];
}

/**
 * Romanizes `label` like track names (Georgian road-sign style, BGN/PCGN Cyrillic) so the
 * map never shows Georgian or Cyrillic script. Only `nativeName` decides whether the
 * feature is Georgian: `name:ka` also exists on foreign places (Qatar).
 */
function romanizedLabelExpression(
  label: ExpressionSpecification,
  nativeName: ExpressionSpecification,
): ExpressionSpecification {
  return [
    'let',
    'label',
    label,
    'georgianName',
    [
      'let',
      'initial',
      ['downcase', ['slice', ['coalesce', nativeName, ''], 0, 1]],
      ['all', ['>=', ['var', 'initial'], 'ა'], ['<=', ['var', 'initial'], 'ჿ']],
    ],
    [
      'case',
      ['<=', ['length', ['var', 'label']], romanizedLabelMaximumLength],
      [
        'concat',
        ...Array.from({ length: romanizedLabelMaximumLength }, (_, index) =>
          romanizedCharacterExpression(index),
        ),
      ],
      ['var', 'label'],
    ],
  ];
}

/** English name first, then the provider transliteration, then the native name. */
export const englishFirstLabelExpression: ExpressionSpecification =
  romanizedLabelExpression(
    [
      'coalesce',
      ['get', 'name:en'],
      ['get', 'name:latin'],
      ['get', 'name_en'],
      ['get', 'name'],
      '',
    ],
    ['get', 'name'],
  );

/**
 * Overture's English common name, else its primary name, romanized. Overture packs names
 * into a JSON string that expressions cannot parse, so the English value is cut out of
 * the text between `"en":"` and the next quote.
 */
const overtureEnglishFirstLabelExpression: ExpressionSpecification =
  romanizedLabelExpression(
    [
      'let',
      'names',
      ['coalesce', ['get', 'names'], ''],
      'start',
      ['+', ['index-of', '"en":"', ['coalesce', ['get', 'names'], '']], 6],
      [
        'case',
        ['>=', ['var', 'start'], 6],
        [
          'slice',
          ['var', 'names'],
          ['var', 'start'],
          ['index-of', '"', ['var', 'names'], ['var', 'start']],
        ],
        ['coalesce', ['get', '@name'], ''],
      ],
    ],
    ['get', '@name'],
  );

const labelLayout: NonNullable<SymbolLayerSpecification['layout']> = {
  'text-field': englishFirstLabelExpression,
  'text-font': ['Noto Sans Regular'],
  'text-size': 13,
  'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
  'text-radial-offset': 0.5,
  'text-justify': 'auto',
};

/**
 * One Overture point family: icons from z12 and, from z13, the English-first name. A
 * name that collides is hidden while its icon stays, as for the hiking POIs.
 */
function overturePointLayer(
  id: string,
  sourceLayer: string,
  filter: ExpressionSpecification,
  iconImage: ExpressionSpecification | string,
  textColor: string,
): SymbolLayerSpecification {
  return {
    id,
    type: 'symbol',
    source: mapSourceIds.pointFeatures,
    'source-layer': sourceLayer,
    minzoom: 12,
    filter,
    layout: {
      ...labelLayout,
      'text-field': ['step', ['zoom'], '', 13, overtureEnglishFirstLabelExpression],
      'text-radial-offset': 1,
      'text-optional': true,
      'icon-image': iconImage,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: {
      'text-color': textColor,
      'text-halo-color': mapVisualPalette.text.haloVector,
      'text-halo-width': 1.2,
    },
  };
}

/**
 * Protected land drawn by the style. `conservation` (protected landscapes) covers
 * inhabited and farmed land too broadly to mark as a reserve, so it is left out.
 */
const protectedAreaFilter: ExpressionSpecification = [
  '!=',
  ['get', 'class'],
  'conservation',
];

/**
 * OpenMapTiles waterway width by class: rivers stay readable from z8, ditches and drains
 * appear only from z12. Zoom must be the outermost input, so each stop matches the class.
 */
const waterwayWidth: ExpressionSpecification = [
  'interpolate',
  ['exponential', 1.5],
  ['zoom'],
  8,
  ['match', ['get', 'class'], 'river', 0.8, 'canal', 0.5, ['ditch', 'drain'], 0, 0.3],
  12,
  ['match', ['get', 'class'], 'river', 1.8, 'canal', 1.1, ['ditch', 'drain'], 0, 0.8],
  14,
  ['match', ['get', 'class'], 'river', 3.2, 'canal', 2.2, ['ditch', 'drain'], 0.8, 1.6],
  16,
  ['match', ['get', 'class'], 'river', 5, 'canal', 3.5, ['ditch', 'drain'], 1.4, 2.4],
];

/** Culverts and other piped waterways are paler, so they read as hidden, not open water. */
const waterwayColor: ExpressionSpecification = [
  'case',
  ['==', ['get', 'brunnel'], 'tunnel'],
  mapVisualPalette.water.faded,
  mapVisualPalette.water.line,
];

const waterOutlineWidth: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  8,
  0.6,
  14,
  1.4,
];

/**
 * Paths switch from OpenFreeMap overview lines to Shortbread detail lines by the zoom of
 * each tile, not of the camera: a pitched 3D view loads z13 tiles near the camera while
 * the map zoom is still below 13, and the MapLibre worker leaves a layer out of every
 * tile outside the layer's `minzoom`/`maxzoom`. A layer zoom range handoff therefore drew
 * no paths there. `['zoom']` in a filter is the tile zoom, so the overview and detail
 * layers share one zoom range and each tile keeps exactly one of them.
 */
const pathMinZoom = 10;
const overviewPathTileFilter: ExpressionSpecification = ['<', ['zoom'], 13];
const detailPathTileFilter: ExpressionSpecification = ['>=', ['zoom'], 13];

/** Source layers of the published ski archive (see `tools/ski`). */
const skiRunSourceLayer = 'ski_runs';
const skiLiftStationSourceLayer = 'ski_lift_stations';

/** OpenSkiData difficulty colour; unknown values fall back to grey. */
const skiRunColor: ExpressionSpecification = [
  'match',
  ['get', 'color'],
  'green',
  mapVisualPalette.ski.green,
  'blue',
  mapVisualPalette.ski.blue,
  'red',
  mapVisualPalette.ski.red,
  'black',
  mapVisualPalette.ski.black,
  'orange',
  mapVisualPalette.ski.orange,
  mapVisualPalette.ski.grey,
];

const skiRunLabelPaint: NonNullable<SymbolLayerSpecification['paint']> = {
  'text-color': mapVisualPalette.text.primary,
  'text-halo-color': '#FFFFFF',
  'text-halo-width': 1.6,
};

/** Piste names must stay readable across busy resort slopes, above other line labels. */
const skiRunLabelSize: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  14,
  14,
  17,
  16,
];

/** Piste references and names are drawn as mapped, never transliterated or translated. */
const skiRunLabelFilter: ExpressionSpecification = [
  '!=',
  ['coalesce', ['get', 'label'], ''],
  '',
];

/**
 * OpenMapTiles transportation names split into three disjoint label layers, so ski mode
 * can hide path names and keep lift names while every other name, including zip lines,
 * follows Roads.
 */
const pathNameFilter: ExpressionSpecification = [
  'any',
  ['in', ['get', 'class'], ['literal', ['path', 'track']]],
  [
    'in',
    ['get', 'subclass'],
    [
      'literal',
      ['path', 'track', 'footway', 'pedestrian', 'steps', 'bridleway', 'cycleway'],
    ],
  ],
];
const aerialwayFilter: ExpressionSpecification = ['==', ['get', 'class'], 'aerialway'];
const zipLineFilter: ExpressionSpecification = ['==', ['get', 'subclass'], 'zip_line'];
const liftNameFilter: ExpressionSpecification = [
  'all',
  aerialwayFilter,
  ['!', zipLineFilter],
];

function transportationLabelLayer(
  id: string,
  sourceLayer: string,
  filter: ExpressionSpecification,
  overrides: {
    readonly layout?: NonNullable<SymbolLayerSpecification['layout']>;
    readonly paint?: NonNullable<SymbolLayerSpecification['paint']>;
  } = {},
): SymbolLayerSpecification {
  return {
    id,
    type: 'symbol',
    source: mapSourceIds.basemapVector,
    'source-layer': sourceLayer,
    minzoom: 11,
    filter,
    layout: {
      'symbol-placement': 'line',
      'text-field': englishFirstLabelExpression,
      'text-font': ['Noto Sans Regular'],
      'text-size': 12,
      ...overrides.layout,
    },
    paint: {
      'text-color': mapVisualPalette.text.secondary,
      'text-halo-color': mapVisualPalette.text.haloVector,
      'text-halo-width': 1,
      ...overrides.paint,
    },
  };
}

function createBasemapLayers(
  sourceLayers: MapProviderConfiguration['vector']['sourceLayers'],
  detailSourceLayers: MapProviderConfiguration['detailVector']['sourceLayers'],
  pointFeatureSourceLayers: MapProviderConfiguration['pointFeatures']['sourceLayers'],
): readonly LayerSpecification[] {
  const source = mapSourceIds.basemapVector;
  const detailSource = mapSourceIds.basemapDetailVector;
  return [
    {
      id: mapLayerIds.background,
      type: 'background',
      paint: { 'background-color': mapVisualPalette.base.background },
    },
    {
      id: satelliteBasemapLayerIds.imagery,
      type: 'raster',
      source: mapSourceIds.satelliteBasemap,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: satelliteBasemapLayerIds.bing,
      type: 'raster',
      source: mapSourceIds.bingSatelliteBasemap,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: satelliteBasemapLayerIds.esri,
      type: 'raster',
      source: mapSourceIds.esriSatelliteBasemap,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: naprOrthophotoLayerIds.national2016To2017,
      type: 'raster',
      source: naprOrthophotoSourceIds.national2016To2017,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: naprOrthophotoLayerIds.westernGeorgia2020,
      type: 'raster',
      source: naprOrthophotoSourceIds.westernGeorgia2020,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: naprOrthophotoLayerIds.kutaisi2020,
      type: 'raster',
      source: naprOrthophotoSourceIds.kutaisi2020,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: naprOrthophotoLayerIds.racha2025,
      type: 'raster',
      source: naprOrthophotoSourceIds.racha2025,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: sovietTopographicLayerIds.nationwide25k,
      type: 'raster',
      source: sovietTopographicSourceIds.nationwide25k,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: sovietTopographicLayerIds.detailed10k,
      type: 'raster',
      source: sovietTopographicSourceIds.detailed10k,
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 },
    },
    {
      id: mapLayerIds.landcover,
      type: 'fill',
      source,
      'source-layer': sourceLayers.landcover,
      filter: ['!=', ['get', 'class'], 'ice'],
      paint: {
        'fill-antialias': false,
        'fill-color': [
          'case',
          ['==', ['get', 'class'], 'wood'],
          mapVisualPalette.vegetation.forest,
          ['in', ['get', 'subclass'], ['literal', ['scrub', 'shrubbery', 'heath']]],
          mapVisualPalette.vegetation.scrub,
          ['==', ['get', 'class'], 'grass'],
          mapVisualPalette.vegetation.grass,
          ['==', ['get', 'class'], 'farmland'],
          mapVisualPalette.vegetation.farmland,
          ['==', ['get', 'class'], 'rock'],
          mapVisualPalette.base.rock,
          ['==', ['get', 'class'], 'sand'],
          mapVisualPalette.base.sand,
          ['==', ['get', 'class'], 'ice'],
          mapVisualPalette.base.ice,
          mapVisualPalette.base.land,
        ],
        ...mapVisualModePaint.vector[mapLayerIds.landcover],
      },
    },
    {
      id: mapLayerIds.glacierAreas,
      type: 'fill',
      source,
      'source-layer': sourceLayers.landcover,
      filter: ['==', ['get', 'class'], 'ice'],
      paint: {
        'fill-antialias': false,
        'fill-color': mapVisualPalette.glacier.fill,
        ...mapVisualModePaint.vector[mapLayerIds.glacierAreas],
      },
    },
    {
      // Fills Shortbread areas OpenMapTiles omits with the same colours, so their signs sit
      // on the matching fill; swamps stay plain land, as GOST draws them.
      id: mapLayerIds.landcoverDetails,
      type: 'fill',
      source: detailSource,
      'source-layer': detailSourceLayers.land,
      minzoom: 12,
      filter: [
        'in',
        ['get', 'kind'],
        [
          'literal',
          ['forest', 'cemetery', 'grave_yard', ...patternedLandcoverSubclasses],
        ],
      ],
      paint: {
        'fill-antialias': false,
        'fill-color': [
          'match',
          ['get', 'kind'],
          'forest',
          mapVisualPalette.vegetation.forest,
          ['scrub', 'shrubbery', 'heath'],
          mapVisualPalette.vegetation.scrub,
          ['orchard', 'vineyard', 'plant_nursery'],
          mapVisualPalette.vegetation.farmland,
          ['scree', 'shingle'],
          mapVisualPalette.base.rock,
          mapVisualPalette.vegetation.grass,
        ],
        ...mapVisualModePaint.vector[mapLayerIds.landcoverDetails],
      },
    },
    {
      // Ski mode replaces the vegetation fills with forests alone, in a colder colour;
      // meadows, scrub, and farmland stay plain land.
      id: mapLayerIds.skiForests,
      type: 'fill',
      source,
      'source-layer': sourceLayers.landcover,
      filter: ['==', ['get', 'class'], 'wood'],
      layout: { visibility: 'none' },
      paint: {
        'fill-antialias': false,
        'fill-color': mapVisualPalette.ski.forest,
        ...mapVisualModePaint.vector[mapLayerIds.skiForests],
      },
    },
    {
      id: mapLayerIds.landcoverPatterns,
      type: 'fill',
      source,
      'source-layer': sourceLayers.landcover,
      minzoom: 10,
      filter: [
        'any',
        ['in', ['get', 'class'], ['literal', ['wetland', 'wood']]],
        ['in', ['get', 'subclass'], ['literal', patternedLandcoverSubclasses]],
      ],
      paint: {
        'fill-pattern': [
          'match',
          ['get', 'subclass'],
          ['scrub', 'shrubbery', 'heath'],
          basemapImageIds.scrubPattern,
          ['orchard', 'vineyard', 'plant_nursery'],
          basemapImageIds.plantationPattern,
          ['scree', 'shingle'],
          basemapImageIds.screePattern,
          [
            'match',
            ['get', 'class'],
            'wetland',
            basemapImageIds.wetlandPattern,
            basemapImageIds.forestPattern,
          ],
        ],
        ...mapVisualModePaint.vector[mapLayerIds.landcoverPatterns],
      },
    },
    {
      // Shortbread adds small bogs, orchards, and scree that OpenMapTiles omits; both
      // layers share the tile pattern grid, so overlapping areas look like one.
      id: mapLayerIds.landcoverPatternDetails,
      type: 'fill',
      source: detailSource,
      'source-layer': detailSourceLayers.land,
      minzoom: 12,
      filter: [
        'in',
        ['get', 'kind'],
        [
          'literal',
          [
            'bog',
            'string_bog',
            'marsh',
            'swamp',
            'reedbed',
            'wet_meadow',
            'forest',
            ...patternedLandcoverSubclasses,
          ],
        ],
      ],
      paint: {
        'fill-pattern': [
          'match',
          ['get', 'kind'],
          ['scrub', 'shrubbery', 'heath'],
          basemapImageIds.scrubPattern,
          ['orchard', 'vineyard', 'plant_nursery'],
          basemapImageIds.plantationPattern,
          ['scree', 'shingle'],
          basemapImageIds.screePattern,
          'forest',
          basemapImageIds.forestPattern,
          basemapImageIds.wetlandPattern,
        ],
        ...mapVisualModePaint.vector[mapLayerIds.landcoverPatternDetails],
      },
    },
    {
      // Ski mode keeps the GOST tree signs on its forests, and only those signs.
      id: mapLayerIds.skiForestPatterns,
      type: 'fill',
      source,
      'source-layer': sourceLayers.landcover,
      minzoom: 10,
      filter: ['==', ['get', 'class'], 'wood'],
      layout: { visibility: 'none' },
      paint: {
        'fill-pattern': basemapImageIds.forestPattern,
        ...mapVisualModePaint.vector[mapLayerIds.skiForestPatterns],
      },
    },
    {
      id: mapLayerIds.landuse,
      type: 'fill',
      source,
      'source-layer': sourceLayers.landuse,
      filter: [
        'in',
        ['get', 'class'],
        ['literal', ['residential', 'commercial', 'industrial', 'cemetery']],
      ],
      paint: {
        'fill-antialias': false,
        'fill-color': [
          'match',
          ['get', 'class'],
          'residential',
          mapVisualPalette.base.built,
          'commercial',
          mapVisualPalette.base.built,
          'industrial',
          mapVisualPalette.base.built,
          'cemetery',
          mapVisualPalette.vegetation.grass,
          mapVisualPalette.base.land,
        ],
        ...mapVisualModePaint.vector[mapLayerIds.landuse],
      },
    },
    {
      id: mapLayerIds.cemeteries,
      type: 'fill',
      source: detailSource,
      'source-layer': detailSourceLayers.land,
      minzoom: 12,
      filter: ['in', ['get', 'kind'], ['literal', ['cemetery', 'grave_yard']]],
      paint: {
        'fill-pattern': basemapImageIds.cemeteryPattern,
        ...mapVisualModePaint.vector[mapLayerIds.cemeteries],
      },
    },
    {
      id: mapLayerIds.brownfieldAreas,
      type: 'fill',
      source: detailSource,
      'source-layer': detailSourceLayers.land,
      filter: ['==', ['get', 'kind'], 'brownfield'],
      paint: {
        'fill-antialias': false,
        'fill-color': mapVisualPalette.base.brownfield,
        ...mapVisualModePaint.vector[mapLayerIds.brownfieldAreas],
      },
    },
    {
      id: mapLayerIds.restrictedAreas,
      type: 'line',
      source,
      'source-layer': sourceLayers.landuse,
      filter: ['==', ['get', 'class'], 'military'],
      paint: {
        'line-color': mapVisualPalette.restricted.line,
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 14, 2],
        ...mapVisualModePaint.vector[mapLayerIds.restrictedAreas],
      },
    },
    {
      // Protected-land polygons: national parks, reserves, and other
      // `boundary=protected_area` land except protected landscapes. At country scale the
      // sign would only add noise, so the outline appears first and the NR sign follows
      // from z9; from z13 a sparser tile keeps a small visible area from filling with
      // signs.
      id: mapLayerIds.protectedAreas,
      type: 'fill',
      source,
      'source-layer': sourceLayers.parks,
      minzoom: 9,
      filter: protectedAreaFilter,
      paint: {
        'fill-pattern': [
          'step',
          ['zoom'],
          basemapImageIds.protectedAreaPattern,
          13,
          basemapImageIds.protectedAreaSparsePattern,
        ],
        ...mapVisualModePaint.vector[mapLayerIds.protectedAreas],
      },
    },
    {
      id: mapLayerIds.protectedAreaOutlines,
      type: 'line',
      source,
      'source-layer': sourceLayers.parks,
      minzoom: 7,
      filter: protectedAreaFilter,
      paint: {
        'line-color': mapVisualPalette.protectedArea.line,
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 1, 14, 2.5],
        ...mapVisualModePaint.vector[mapLayerIds.protectedAreaOutlines],
      },
    },
    {
      id: mapLayerIds.waterways,
      type: 'line',
      source,
      'source-layer': sourceLayers.waterways,
      filter: ['!=', ['get', 'intermittent'], 1],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': waterwayColor,
        'line-width': waterwayWidth,
      },
    },
    {
      id: mapLayerIds.intermittentWaterways,
      type: 'line',
      source,
      'source-layer': sourceLayers.waterways,
      filter: ['==', ['get', 'intermittent'], 1],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': waterwayColor,
        'line-dasharray': [4, 3],
        'line-width': waterwayWidth,
      },
    },
    {
      id: mapLayerIds.water,
      type: 'fill',
      source,
      'source-layer': sourceLayers.water,
      paint: {
        'fill-color': [
          'case',
          ['==', ['get', 'intermittent'], 1],
          mapVisualPalette.water.faded,
          mapVisualPalette.water.fill,
        ],
        ...mapVisualModePaint.vector[mapLayerIds.water],
      },
    },
    {
      // Shorelines replace the water fill over imagery, which already shows the water.
      // OpenMapTiles splits ocean polygons into a grid, so their rings are not coastlines.
      id: mapLayerIds.waterOutlines,
      type: 'line',
      source,
      'source-layer': sourceLayers.water,
      filter: [
        'all',
        ['!=', ['get', 'intermittent'], 1],
        ['!=', ['get', 'class'], 'ocean'],
      ],
      paint: {
        'line-color': mapVisualPalette.water.line,
        'line-width': waterOutlineWidth,
        ...mapVisualModePaint.vector[mapLayerIds.waterOutlines],
      },
    },
    {
      // Seasonal lakes keep a dashed shoreline in both visual modes.
      id: mapLayerIds.intermittentWaterOutlines,
      type: 'line',
      source,
      'source-layer': sourceLayers.water,
      filter: ['==', ['get', 'intermittent'], 1],
      paint: {
        'line-color': mapVisualPalette.water.line,
        'line-dasharray': [3, 2],
        'line-width': waterOutlineWidth,
        ...mapVisualModePaint.vector[mapLayerIds.intermittentWaterOutlines],
      },
    },
    {
      id: mapLayerIds.buildings,
      type: 'fill',
      source: detailSource,
      'source-layer': detailSourceLayers.buildings,
      paint: {
        'fill-antialias': false,
        'fill-color': mapVisualPalette.base.building,
        ...mapVisualModePaint.vector[mapLayerIds.buildings],
      },
    },
    {
      // Region lines and every sea border, disputed or not; land country borders and
      // disputed land lines have their own layers below.
      id: mapLayerIds.boundaries,
      type: 'line',
      source,
      'source-layer': sourceLayers.boundaries,
      filter: [
        'all',
        ['in', ['get', 'admin_level'], ['literal', [2, 4]]],
        [
          'any',
          ['==', ['get', 'maritime'], 1],
          ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'disputed'], 1]],
        ],
      ],
      paint: {
        'line-color': mapVisualPalette.boundary.region,
        'line-dasharray': [3, 2],
        'line-width': ['match', ['get', 'admin_level'], 2, 1.5, 0.8],
        ...mapVisualModePaint.vector[mapLayerIds.boundaries],
      },
    },
    {
      // Includes disputed country-level segments: they still separate two countries.
      id: mapLayerIds.countryBorders,
      type: 'line',
      source,
      'source-layer': sourceLayers.boundaries,
      filter: [
        'all',
        ['==', ['get', 'admin_level'], 2],
        ['!=', ['get', 'maritime'], 1],
      ],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': mapVisualPalette.boundary.country,
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1, 10, 1.8, 14, 2.6],
        ...mapVisualModePaint.vector[mapLayerIds.countryBorders],
      },
    },
    {
      // OpenMapTiles flags lines of disputed territories below country level.
      id: mapLayerIds.disputedBorders,
      type: 'line',
      source,
      'source-layer': sourceLayers.boundaries,
      filter: [
        'all',
        ['==', ['get', 'disputed'], 1],
        ['!=', ['get', 'admin_level'], 2],
        ['!=', ['get', 'maritime'], 1],
      ],
      paint: {
        'line-color': mapVisualPalette.boundary.disputed,
        'line-dasharray': [2, 1.5],
        'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.5, 10, 2.5, 14, 3.5],
        ...mapVisualModePaint.vector[mapLayerIds.disputedBorders],
      },
    },
    {
      id: mapLayerIds.roadCasings,
      type: 'line',
      source: detailSource,
      'source-layer': detailSourceLayers.streets,
      filter: [
        'in',
        ['get', 'kind'],
        [
          'literal',
          [
            'motorway',
            'trunk',
            'primary',
            'secondary',
            'tertiary',
            'unclassified',
            'residential',
            'living_street',
            'service',
          ],
        ],
      ],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': mapVisualPalette.transport.casing,
        ...mapVisualModePaint.vector[mapLayerIds.roadCasings],
        'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.6, 14, 4.2],
      },
    },
    {
      id: mapLayerIds.roads,
      type: 'line',
      source: detailSource,
      'source-layer': detailSourceLayers.streets,
      filter: [
        'in',
        ['get', 'kind'],
        [
          'literal',
          [
            'motorway',
            'trunk',
            'primary',
            'secondary',
            'tertiary',
            'unclassified',
            'residential',
            'living_street',
            'service',
          ],
        ],
      ],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': [
          'match',
          ['get', 'kind'],
          'motorway',
          mapVisualPalette.transport.motorway,
          'trunk',
          mapVisualPalette.transport.trunk,
          'primary',
          mapVisualPalette.transport.primary,
          'secondary',
          mapVisualPalette.transport.secondary,
          mapVisualPalette.transport.minor,
        ],
        ...mapVisualModePaint.vector[mapLayerIds.roads],
        'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.3, 14, 3.2],
      },
    },
    {
      id: mapLayerIds.hikingPaths,
      type: 'line',
      source,
      'source-layer': sourceLayers.transportation,
      minzoom: pathMinZoom,
      filter: [
        'all',
        overviewPathTileFilter,
        [
          'any',
          ['in', ['get', 'class'], ['literal', ['path', 'track']]],
          [
            'in',
            ['get', 'subclass'],
            ['literal', ['path', 'footway', 'bridleway', 'cycleway']],
          ],
        ],
      ],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': mapVisualPalette.transport.path,
        ...mapVisualModePaint.vector[mapLayerIds.hikingPaths],
        'line-dasharray': [2, 1.5],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 16, 2.1],
      },
    },
    {
      id: mapLayerIds.hikingPathDetails,
      type: 'line',
      source: detailSource,
      'source-layer': detailSourceLayers.streets,
      minzoom: pathMinZoom,
      filter: [
        'all',
        detailPathTileFilter,
        [
          'in',
          ['get', 'kind'],
          ['literal', ['track', 'footway', 'path', 'cycleway', 'pedestrian']],
        ],
      ],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': mapVisualPalette.transport.path,
        ...mapVisualModePaint.vector[mapLayerIds.hikingPathDetails],
        'line-dasharray': [2, 1.5],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 16, 2.1],
      },
    },
    {
      id: mapLayerIds.hikingBridleways,
      type: 'line',
      source,
      'source-layer': sourceLayers.transportation,
      minzoom: pathMinZoom,
      filter: ['all', detailPathTileFilter, ['==', ['get', 'subclass'], 'bridleway']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': mapVisualPalette.transport.path,
        ...mapVisualModePaint.vector[mapLayerIds.hikingBridleways],
        'line-dasharray': [2, 1.5],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 16, 2.1],
      },
    },
    {
      id: mapLayerIds.hikingSteps,
      type: 'line',
      source: detailSource,
      'source-layer': detailSourceLayers.streets,
      minzoom: pathMinZoom,
      filter: ['all', detailPathTileFilter, ['==', ['get', 'kind'], 'steps']],
      paint: {
        'line-color': mapVisualPalette.transport.steps,
        ...mapVisualModePaint.vector[mapLayerIds.hikingSteps],
        'line-dasharray': [0.5, 1],
        'line-width': 2,
      },
    },
    // Pistes sit under lifts and above every other line; they start hidden and show only
    // in ski mode, so the archive is not read until then.
    {
      id: mapLayerIds.skiRunAreas,
      type: 'fill',
      source: mapSourceIds.skiRuns,
      'source-layer': skiRunSourceLayer,
      filter: ['==', ['geometry-type'], 'Polygon'],
      layout: { visibility: 'none' },
      paint: { 'fill-color': skiRunColor, 'fill-opacity': 0.18 },
    },
    {
      id: mapLayerIds.skiRunCasing,
      type: 'line',
      source: mapSourceIds.skiRuns,
      'source-layer': skiRunSourceLayer,
      layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 14, 5.5],
      },
    },
    {
      id: mapLayerIds.skiRuns,
      type: 'line',
      source: mapSourceIds.skiRuns,
      'source-layer': skiRunSourceLayer,
      layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': skiRunColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 14, 3.5],
      },
    },
    {
      // Lift type from the OSM `aerialway` tag, published as `subclass`: enclosed cabins,
      // chairs (and lift types without their own sign), and surface lifts.
      id: mapLayerIds.aerialways,
      type: 'line',
      source,
      'source-layer': sourceLayers.transportation,
      minzoom: 12,
      filter: ['all', aerialwayFilter, ['!', zipLineFilter]],
      paint: {
        'line-pattern': [
          'match',
          ['get', 'subclass'],
          ['gondola', 'cable_car', 'mixed_lift'],
          basemapImageIds.cabinLiftPattern,
          ['drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow', 'magic_carpet'],
          basemapImageIds.surfaceLiftPattern,
          basemapImageIds.aerialwayPattern,
        ],
        'line-width': 8,
      },
    },
    {
      // Zip lines are not lifts: ski mode hides them while it always shows lifts.
      id: mapLayerIds.zipLines,
      type: 'line',
      source,
      'source-layer': sourceLayers.transportation,
      minzoom: 12,
      filter: ['all', aerialwayFilter, zipLineFilter],
      paint: {
        'line-pattern': basemapImageIds.zipLinePattern,
        'line-width': 8,
      },
    },
    {
      id: mapLayerIds.ridges,
      type: 'line',
      source,
      'source-layer': sourceLayers.peaks,
      minzoom: 13,
      filter: ['==', ['get', 'class'], 'ridge'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': mapVisualPalette.terrain.ridge,
        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.5, 16, 1],
        ...mapVisualModePaint.vector[mapLayerIds.ridges],
      },
    },
    {
      id: mapLayerIds.cliffs,
      type: 'line',
      source,
      'source-layer': sourceLayers.peaks,
      minzoom: 13,
      filter: ['==', ['get', 'class'], 'cliff'],
      paint: {
        'line-pattern': basemapImageIds.cliffPattern,
        'line-width': 10,
      },
    },
    {
      id: mapLayerIds.fords,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.transportation,
      minzoom: 12,
      filter: ['==', ['get', 'brunnel'], 'ford'],
      layout: {
        'symbol-placement': 'line-center',
        'icon-image': basemapImageIds.ford,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
    // MapLibre places symbols from the top of the style down: labels and ski POIs above
    // take collision priority over the arrows.
    {
      id: mapLayerIds.skiRunArrows,
      type: 'symbol',
      source: mapSourceIds.skiRuns,
      'source-layer': skiRunSourceLayer,
      minzoom: 14,
      // Only lines the tiler marked as running downhill; others have unknown direction.
      filter: [
        'all',
        ['==', ['geometry-type'], 'LineString'],
        ['==', ['get', 'directed'], true],
      ],
      layout: {
        visibility: 'none',
        'symbol-placement': 'line',
        'symbol-spacing': 100,
        'icon-image': basemapImageIds.skiRunArrow,
        'icon-rotation-alignment': 'map',
        'icon-keep-upright': false,
        'icon-ignore-placement': true,
      },
    },
    {
      id: mapLayerIds.skiRunLabels,
      type: 'symbol',
      source: mapSourceIds.skiRuns,
      'source-layer': skiRunSourceLayer,
      minzoom: 14,
      filter: ['all', ['==', ['geometry-type'], 'LineString'], skiRunLabelFilter],
      layout: {
        visibility: 'none',
        'symbol-placement': 'line',
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Regular'],
        'text-size': skiRunLabelSize,
        // Line labels follow the slope, but stand up to face a tilted 3D camera.
        'text-pitch-alignment': 'viewport',
      },
      paint: skiRunLabelPaint,
    },
    {
      id: mapLayerIds.skiRunAreaLabels,
      type: 'symbol',
      source: mapSourceIds.skiRuns,
      'source-layer': skiRunSourceLayer,
      minzoom: 14,
      filter: ['all', ['==', ['geometry-type'], 'Polygon'], skiRunLabelFilter],
      layout: {
        visibility: 'none',
        'symbol-placement': 'point',
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Regular'],
        'text-size': skiRunLabelSize,
      },
      paint: skiRunLabelPaint,
    },
    {
      id: mapLayerIds.hikingPois,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.pois,
      minzoom: 11,
      // Lodging is limited to mountain huts: hotels and guest houses are not hiking POIs.
      // OpenMapTiles class `castle` carries `historic=castle` (fortresses included) and
      // `historic=ruins` as subclasses `castle` and `ruins`. Churches and monasteries are
      // Christian places of worship, whose subclass may list several religions.
      filter: [
        'any',
        [
          'in',
          ['get', 'class'],
          ['literal', ['campsite', 'attraction', 'castle', 'border_control']],
        ],
        [
          'all',
          ['==', ['get', 'class'], 'place_of_worship'],
          ['in', 'christian', ['coalesce', ['get', 'subclass'], '']],
        ],
        [
          'in',
          ['get', 'subclass'],
          [
            'literal',
            [
              'alpine_hut',
              'wilderness_hut',
              'shelter',
              'drinking_water',
              'viewpoint',
              'guidepost',
            ],
          ],
        ],
      ],
      layout: {
        'icon-image': [
          'match',
          ['get', 'subclass'],
          'drinking_water',
          basemapImageIds.drinkingWater,
          ['alpine_hut', 'wilderness_hut'],
          basemapImageIds.hut,
          'shelter',
          basemapImageIds.shelter,
          'viewpoint',
          basemapImageIds.viewpoint,
          'guidepost',
          basemapImageIds.guidepost,
          'castle',
          basemapImageIds.castle,
          'ruins',
          basemapImageIds.ruins,
          [
            'match',
            ['get', 'class'],
            'campsite',
            basemapImageIds.campSite,
            'place_of_worship',
            basemapImageIds.church,
            'border_control',
            basemapImageIds.borderControl,
            basemapImageIds.attraction,
          ],
        ],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
    overturePointLayer(
      mapLayerIds.waterPoints,
      pointFeatureSourceLayers.water,
      [
        'all',
        ['==', ['geometry-type'], 'Point'],
        ['in', ['get', 'class'], ['literal', ['spring', 'hot_spring', 'waterfall']]],
      ],
      [
        'match',
        ['get', 'class'],
        'waterfall',
        basemapImageIds.waterfall,
        'hot_spring',
        basemapImageIds.hotSpring,
        basemapImageIds.spring,
      ],
      mapVisualPalette.water.label,
    ),
    overturePointLayer(
      mapLayerIds.caves,
      pointFeatureSourceLayers.land,
      [
        'all',
        ['==', ['geometry-type'], 'Point'],
        ['==', ['get', 'class'], 'cave_entrance'],
      ],
      basemapImageIds.cave,
      mapVisualPalette.text.primary,
    ),
    {
      id: mapLayerIds.hikingPoiLabels,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.pois,
      minzoom: 13,
      filter: [
        'in',
        ['get', 'subclass'],
        [
          'literal',
          [
            'shelter',
            'alpine_hut',
            'wilderness_hut',
            'camp_site',
            'viewpoint',
            'castle',
            'ruins',
            'christian',
            'border_control',
          ],
        ],
      ],
      layout: { ...labelLayout, 'text-radial-offset': 1 },
      paint: {
        'text-color': mapVisualPalette.text.primary,
        'text-halo-color': mapVisualPalette.text.haloVector,
        'text-halo-width': 1.2,
      },
    },
    {
      id: mapLayerIds.peaks,
      type: 'circle',
      source,
      'source-layer': sourceLayers.peaks,
      minzoom: 9,
      filter: ['in', ['get', 'class'], ['literal', ['peak', 'volcano']]],
      paint: {
        'circle-color': mapVisualPalette.text.secondary,
        'circle-radius': 3,
        'circle-stroke-color': mapVisualPalette.text.haloVector,
        'circle-stroke-width': 1,
      },
    },
    {
      id: mapLayerIds.mountainPasses,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.peaks,
      minzoom: 9,
      filter: ['==', ['get', 'class'], 'saddle'],
      layout: {
        'icon-image': basemapImageIds.mountainPass,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
    {
      id: mapLayerIds.peakLabels,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.peaks,
      minzoom: 10,
      filter: ['in', ['get', 'class'], ['literal', ['peak', 'volcano', 'saddle']]],
      layout: {
        ...labelLayout,
        'text-field': [
          'concat',
          englishFirstLabelExpression,
          [
            'case',
            ['has', 'ele'],
            ['concat', '  ', ['to-string', ['get', 'ele']], ' m'],
            '',
          ],
        ],
      },
      paint: {
        'text-color': mapVisualPalette.text.primary,
        'text-halo-color': mapVisualPalette.text.haloVector,
        'text-halo-width': 1.2,
      },
    },
    transportationLabelLayer(mapLayerIds.roadLabels, sourceLayers.transportationNames, [
      'all',
      ['!', liftNameFilter],
      ['!', pathNameFilter],
    ]),
    transportationLabelLayer(
      mapLayerIds.hikingPathLabels,
      sourceLayers.transportationNames,
      ['all', ['!', liftNameFilter], pathNameFilter],
    ),
    // Lift names identify lines riders navigate by: a step larger and, like piste
    // names, upright in a tilted 3D view.
    transportationLabelLayer(
      mapLayerIds.aerialwayLabels,
      sourceLayers.transportationNames,
      liftNameFilter,
      {
        layout: { 'text-size': skiRunLabelSize, 'text-pitch-alignment': 'viewport' },
        paint: { 'text-color': mapVisualPalette.text.primary, 'text-halo-width': 1.6 },
      },
    ),
    {
      id: mapLayerIds.riverLabels,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.waterways,
      minzoom: 7,
      filter: ['==', ['get', 'class'], 'river'],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 750,
        'text-field': englishFirstLabelExpression,
        'text-font': ['Noto Sans Regular'],
        'text-size': 12,
      },
      paint: {
        'text-color': mapVisualPalette.water.label,
        'text-halo-color': mapVisualPalette.text.haloVector,
        'text-halo-width': 1,
      },
    },
    {
      id: mapLayerIds.ridgeLabels,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.peaks,
      minzoom: 13,
      filter: ['==', ['get', 'class'], 'ridge'],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 250,
        'text-field': englishFirstLabelExpression,
        'text-font': ['Noto Sans Regular'],
        'text-size': 12,
      },
      paint: {
        'text-color': mapVisualPalette.terrain.ridge,
        'text-halo-color': mapVisualPalette.text.haloVector,
        'text-halo-width': 1,
      },
    },
    {
      // The provider publishes one point per protected area inside its polygon, so each
      // name is drawn once near the middle instead of repeating along the outline.
      id: mapLayerIds.protectedAreaLabels,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.parks,
      minzoom: 8,
      filter: ['all', ['==', ['geometry-type'], 'Point'], protectedAreaFilter],
      layout: { ...labelLayout, 'text-size': 12 },
      paint: {
        'text-color': mapVisualPalette.protectedArea.label,
        ...mapVisualModePaint.vector[mapLayerIds.protectedAreaLabels],
        'text-halo-width': 1,
      },
    },
    {
      id: mapLayerIds.waterLabels,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.waterNames,
      minzoom: 7,
      layout: labelLayout,
      paint: {
        'text-color': mapVisualPalette.water.label,
        'text-halo-color': mapVisualPalette.text.haloVector,
        'text-halo-width': 1,
      },
    },
    {
      id: mapLayerIds.placeLabels,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.places,
      layout: {
        ...labelLayout,
        'text-size': [
          'interpolate',
          ['linear'],
          ['zoom'],
          5,
          ['match', ['get', 'class'], 'city', 16, 13],
          12,
          ['match', ['get', 'class'], 'city', 19, 14],
        ],
      },
      paint: {
        'text-color': mapVisualPalette.text.primary,
        'text-halo-color': mapVisualPalette.text.haloVector,
        'text-halo-width': 1.4,
      },
    },
    // Lift stations and toilets are the top basemap symbols: MapLibre places upper
    // layers first, so peak, piste, and lift labels make way for them.
    {
      // Stations from the ski archive carry the type of the lift they belong to, so
      // they share the lift line's three groups.
      id: mapLayerIds.skiLiftStations,
      type: 'symbol',
      source: mapSourceIds.skiRuns,
      'source-layer': skiLiftStationSourceLayer,
      minzoom: 14,
      layout: {
        visibility: 'none',
        'icon-image': [
          'match',
          ['get', 'lift_type'],
          // Funiculars and rack railways also carry riders in enclosed cars.
          ['gondola', 'cable_car', 'mixed_lift', 'funicular', 'railway'],
          basemapImageIds.skiCabinLiftStation,
          ['drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow', 'magic_carpet'],
          basemapImageIds.skiSurfaceLiftStation,
          basemapImageIds.skiChairLiftStation,
        ],
      },
    },
    {
      // Mapped toilets only, above stations so they win collisions; the map makes no
      // claim that they are open or accessible.
      id: mapLayerIds.skiPois,
      type: 'symbol',
      source,
      'source-layer': sourceLayers.pois,
      minzoom: 14,
      filter: ['==', ['get', 'class'], 'toilets'],
      layout: { visibility: 'none', 'icon-image': basemapImageIds.skiToilet },
    },
  ];
}

/**
 * Builds the complete deterministic hiking basemap style from validated provider
 * mappings. Stable IDs and layer order are integration contracts for later overlays.
 */
export function createHikingMapStyle(
  configuration: MapProviderConfiguration,
): StyleSpecification {
  return {
    version: 8,
    name: 'Georgia hiking basemap v1',
    glyphs: configuration.vector.glyphsUrl,
    // In 3D, MapLibre draws fill, line, raster, and hillshade layers into cached terrain
    // textures on the first frame after a paint change and never redraws them while a
    // transition runs, so a fade freezes at its starting value until the camera moves.
    // Paint changes therefore apply instantly; animated fades step opacity per frame.
    transition: { duration: 0, delay: 0 },
    sources: {
      [mapSourceIds.basemapVector]: {
        type: 'vector',
        url: configuration.vector.tileJsonUrl,
        attribution: configuration.vector.attribution,
      },
      [mapSourceIds.basemapDetailVector]: {
        type: 'vector',
        url: configuration.detailVector.tileJsonUrl,
        attribution: configuration.detailVector.attribution,
      },
      [mapSourceIds.pointFeatures]: {
        type: 'vector',
        url: pmtilesArchiveUrl(configuration.pointFeatures),
        attribution: configuration.pointFeatures.attribution,
      },
      [mapSourceIds.skiRuns]: {
        type: 'vector',
        // Inline tiles skip the protocol's archive-header lookup, so a source whose
        // layers are all hidden reads nothing from the archive.
        tiles: [`${pmtilesArchiveUrl(configuration.skiRuns)}/{z}/{x}/{y}`],
        minzoom: 10,
        maxzoom: 13,
        attribution: configuration.skiRuns.attribution,
      },
      [mapSourceIds.satelliteBasemap]: {
        type: 'raster',
        tiles: [...configuration.satelliteBasemap.tileUrls],
        tileSize: configuration.satelliteBasemap.tileSize,
        attribution: configuration.satelliteBasemap.attribution,
      },
      [mapSourceIds.bingSatelliteBasemap]: {
        type: 'raster',
        tiles: [...configuration.bingSatelliteBasemap.tileUrls],
        tileSize: configuration.bingSatelliteBasemap.tileSize,
        attribution: configuration.bingSatelliteBasemap.attribution,
      },
      [mapSourceIds.esriSatelliteBasemap]: {
        type: 'raster',
        tiles: [...configuration.esriSatelliteBasemap.tileUrls],
        tileSize: configuration.esriSatelliteBasemap.tileSize,
        attribution: configuration.esriSatelliteBasemap.attribution,
      },
      [naprOrthophotoSourceIds.national2016To2017]: {
        type: 'raster',
        tiles: [...configuration.naprOrthophoto.sources.national2016To2017.tileUrls],
        tileSize: configuration.naprOrthophoto.sources.national2016To2017.tileSize,
        minzoom: configuration.naprOrthophoto.sources.national2016To2017.minZoom,
        maxzoom: configuration.naprOrthophoto.sources.national2016To2017.maxZoom,
        bounds: [...configuration.naprOrthophoto.sources.national2016To2017.bounds],
        attribution: configuration.naprOrthophoto.attribution,
      },
      [naprOrthophotoSourceIds.westernGeorgia2020]: {
        type: 'raster',
        tiles: [...configuration.naprOrthophoto.sources.westernGeorgia2020.tileUrls],
        tileSize: configuration.naprOrthophoto.sources.westernGeorgia2020.tileSize,
        minzoom: configuration.naprOrthophoto.sources.westernGeorgia2020.minZoom,
        maxzoom: configuration.naprOrthophoto.sources.westernGeorgia2020.maxZoom,
        bounds: [...configuration.naprOrthophoto.sources.westernGeorgia2020.bounds],
        attribution: configuration.naprOrthophoto.attribution,
      },
      [naprOrthophotoSourceIds.kutaisi2020]: {
        type: 'raster',
        tiles: [...configuration.naprOrthophoto.sources.kutaisi2020.tileUrls],
        tileSize: configuration.naprOrthophoto.sources.kutaisi2020.tileSize,
        minzoom: configuration.naprOrthophoto.sources.kutaisi2020.minZoom,
        maxzoom: configuration.naprOrthophoto.sources.kutaisi2020.maxZoom,
        bounds: [...configuration.naprOrthophoto.sources.kutaisi2020.bounds],
        attribution: configuration.naprOrthophoto.attribution,
      },
      [naprOrthophotoSourceIds.racha2025]: {
        type: 'raster',
        tiles: [...configuration.naprOrthophoto.sources.racha2025.tileUrls],
        tileSize: configuration.naprOrthophoto.sources.racha2025.tileSize,
        minzoom: configuration.naprOrthophoto.sources.racha2025.minZoom,
        maxzoom: configuration.naprOrthophoto.sources.racha2025.maxZoom,
        bounds: [...configuration.naprOrthophoto.sources.racha2025.bounds],
        attribution: configuration.naprOrthophoto.attribution,
      },
      [sovietTopographicSourceIds.nationwide25k]: {
        type: 'raster',
        tiles: [...configuration.sovietTopographicMap.sources.nationwide25k.tileUrls],
        tileSize: configuration.sovietTopographicMap.sources.nationwide25k.tileSize,
        minzoom: configuration.sovietTopographicMap.sources.nationwide25k.minZoom,
        maxzoom: configuration.sovietTopographicMap.sources.nationwide25k.maxZoom,
        bounds: [...configuration.sovietTopographicMap.sources.nationwide25k.bounds],
        attribution: configuration.sovietTopographicMap.attribution,
      },
      [sovietTopographicSourceIds.detailed10k]: {
        type: 'raster',
        tiles: [...configuration.sovietTopographicMap.sources.detailed10k.tileUrls],
        tileSize: configuration.sovietTopographicMap.sources.detailed10k.tileSize,
        minzoom: configuration.sovietTopographicMap.sources.detailed10k.minZoom,
        maxzoom: configuration.sovietTopographicMap.sources.detailed10k.maxZoom,
        bounds: [...configuration.sovietTopographicMap.sources.detailed10k.bounds],
        attribution: configuration.sovietTopographicMap.attribution,
      },
    },
    layers: [
      ...createBasemapLayers(
        configuration.vector.sourceLayers,
        configuration.detailVector.sourceLayers,
        configuration.pointFeatures.sourceLayers,
      ),
    ],
  };
}

export interface SatelliteCompareMapStyleOptions {
  /**
   * null => plain vector pane with the main map's relief and isolines. `basemap` => the
   * static imagery that `baseLayerVisibility` turns on, in the satellite visual mode;
   * `scene` => the same mode over the scene raster and its footprint.
   */
  readonly imagery:
    | { readonly kind: 'basemap' }
    | {
        readonly kind: 'scene';
        readonly scene: SatelliteScene;
        readonly raster: {
          readonly tileUrl: string;
          readonly tileSize: number;
          readonly minzoom: number;
          readonly maxzoom: number;
          readonly attribution: string;
        };
      }
    | null;
  /**
   * Native base-layer visibility under the pane's logical layer choices, including
   * which static imagery basemap, if any, is shown.
   */
  readonly baseLayerVisibility: ReadonlyMap<string, boolean>;
  /** OSM overlay opacity paint in the satellite visual mode; unused on a plain pane. */
  readonly openStreetMapOpacityPaint: MapVisualModePaint;
  readonly overlays: SatelliteComparisonOverlays;
}

/**
 * Builds a comparison pane style: the hiking basemap as the main map draws it with the
 * imported track, and the pane's base-layer visibility baked in. Over imagery (a static
 * basemap or a scene), the pane uses the satellite visual mode with the OSM overlay
 * opacity; without, it is the vector map with the main map's relief and isolines.
 */
export function createSatelliteCompareMapStyle(
  configuration: MapProviderConfiguration,
  options: SatelliteCompareMapStyleOptions,
): StyleSpecification {
  const style = createHikingMapStyle(configuration);
  const { imagery } = options;
  const { importedTrack, terrain } = options.overlays;
  const sources: Record<string, SourceSpecification> = {
    ...style.sources,
    [mapSourceIds.importedTrack]: {
      type: 'geojson',
      data: { type: 'Feature', properties: {}, geometry: importedTrack.geometry },
    },
    [mapSourceIds.importedTrackEndpoints]: {
      type: 'geojson',
      data: importedTrack.endpoints,
    },
  };
  // Each overlay is drawn directly below its base layer, in this order, where the main
  // map's controller settles it.
  const overlayLayers: (readonly [beforeId: string, layer: LayerSpecification])[] = [];
  let paintByLayer: MapVisualModePaint;
  if (imagery === null) {
    sources[mapSourceIds.terrainDem] = terrain.demSource;
    sources[mapSourceIds.terrainContours] = terrain.contourSource;
    overlayLayers.push(
      [
        mapInsertionPoints.contoursBeforeLayerId,
        createReliefShadeLayer(terrain.reliefVisible),
      ],
      [
        mapInsertionPoints.contoursBeforeLayerId,
        createContourLineLayer(
          'minor',
          terrain.contourMinZoom,
          terrain.isolinesVisible,
        ),
      ],
      [
        mapInsertionPoints.contoursBeforeLayerId,
        createContourLineLayer(
          'index',
          terrain.contourMinZoom,
          terrain.isolinesVisible,
        ),
      ],
      [
        mapInsertionPoints.contourLabelsBeforeLayerId,
        createContourLabelLayer(terrain.contourMinZoom, terrain.isolinesVisible),
      ],
    );
    paintByLayer = mapVisualModePaint.vector;
  } else {
    if (imagery.kind === 'scene') {
      const { scene, raster } = imagery;
      sources[mapSourceIds.sentinelRasterA] = {
        type: 'raster',
        tiles: [raster.tileUrl],
        tileSize: raster.tileSize,
        minzoom: raster.minzoom,
        maxzoom: raster.maxzoom,
        bounds: satelliteSceneBounds(scene),
        attribution: raster.attribution,
      };
      sources[mapSourceIds.sentinelFootprint] = {
        type: 'geojson',
        data: { type: 'Feature', properties: {}, geometry: scene.footprint },
      };
      overlayLayers.push(
        [
          mapInsertionPoints.satelliteBeforeLayerId,
          {
            id: sentinelMapLayerIds.rasterA,
            type: 'raster',
            source: mapSourceIds.sentinelRasterA,
            paint: { ...sentinelRasterPaint },
          },
        ],
        [
          mapInsertionPoints.satelliteFootprintBeforeLayerId,
          {
            id: sentinelMapLayerIds.footprint,
            type: 'line',
            source: mapSourceIds.sentinelFootprint,
            paint: { ...satelliteFootprintPaint },
          },
        ],
      );
    }
    const satellitePaint: MapVisualModePaint = mapVisualModePaint.satellite;
    paintByLayer = Object.fromEntries(
      [
        ...Object.keys(satellitePaint),
        ...Object.keys(options.openStreetMapOpacityPaint),
      ].map((layerId) => [
        layerId,
        { ...satellitePaint[layerId], ...options.openStreetMapOpacityPaint[layerId] },
      ]),
    );
  }
  overlayLayers.push(
    [
      mapInsertionPoints.importedTracksBeforeLayerId,
      createImportedTrackLineLayer(
        'casing',
        importedTrack.visible,
        importedTrack.opacity,
      ),
    ],
    [
      mapInsertionPoints.importedTracksBeforeLayerId,
      createImportedTrackLineLayer(
        'line',
        importedTrack.visible,
        importedTrack.opacity,
      ),
    ],
    [
      mapInsertionPoints.importedTracksBeforeLayerId,
      createImportedTrackEndpointLayer(importedTrack.visible, importedTrack.opacity),
    ],
  );
  const orderedLayers = style.layers.flatMap((baseLayer) => [
    ...overlayLayers.flatMap(([beforeId, overlay]) =>
      beforeId === baseLayer.id ? [overlay] : [],
    ),
    baseLayer,
  ]);
  const layers = orderedLayers.map((layer): LayerSpecification => {
    const visible = options.baseLayerVisibility.get(layer.id);
    const paint = paintByLayer[layer.id];
    const compareLayer = { ...layer };
    // Layer unions cannot type a per-property spread. The keys are the ones the main map
    // writes through setLayoutProperty and setPaintProperty for the same layer IDs.
    if (visible !== undefined) {
      Object.assign(compareLayer, {
        layout: { ...layer.layout, visibility: visible ? 'visible' : 'none' },
      });
    }
    if (paint !== undefined && Object.keys(paint).length > 0) {
      Object.assign(compareLayer, { paint: { ...layer.paint, ...paint } });
    }
    return compareLayer;
  });
  return { ...style, sources, layers };
}
