import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import {
  createExpression,
  featureFilter,
  validateStyleMin,
} from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';

import { romanizePlaceLabel } from '@/domain/tracks/trackNaming';
import {
  defaultMapProviderConfigurationInput,
  parseMapProviderConfiguration,
} from '@/bootstrap/configuration/MapProviderConfiguration';
import {
  basemapImageIds,
  importedTrackEndpointImageIds,
  importedTrackLayerIds,
  mapInsertionPoints,
  mapLayerIds,
  mapSourceIds,
  naprOrthophotoLayerIds,
  naprOrthophotoSourceIds,
  satelliteBasemapLayerIds,
  sentinelMapLayerIds,
  sovietTopographicLayerIds,
  sovietTopographicSourceIds,
  terrainOverlayLayerIds,
} from '@/presentation/map/mapIds';
import {
  createHikingMapStyle,
  createImportedTrackEndpointCollection,
  createSatelliteCompareMapStyle,
} from '@/presentation/map/mapStyleFactory';
import { englishFirstLabelExpression } from '@/presentation/map/mapStyleFactory';
import {
  baseNativeLayerVisibility,
  openStreetMapOpacityPaint,
  type SatelliteComparisonOverlays,
} from '@/presentation/map/MapLibreLayerController';
import { mapLayerStore } from '@/presentation/map/mapLayerStore';
import {
  mapVisualModePaint,
  mapVisualPalette,
} from '@/presentation/map/mapVisualPalette';
import {
  createTerrainContourSource,
  createTerrainDemSource,
} from '@/presentation/map/terrainOverlayStyle';
import { createTrackEndpointImage } from '@/presentation/map/trackEndpointIcons';
import type { LogicalMapLayerId } from '@/application/ports/MapLayerPreferencesRepository';
import type { SatelliteScene } from '@/domain/satellite/SatelliteScene';

const configuration = parseMapProviderConfiguration(
  defaultMapProviderConfigurationInput,
  'https://example.test/georgia-routing-planner/',
);

describe('createHikingMapStyle', () => {
  it('passes the MapLibre style specification validator', () => {
    expect(validateStyleMin(createHikingMapStyle(configuration))).toEqual([]);
  });

  it('maps the provider schema into a deterministic hiking-focused layer order', () => {
    const style = createHikingMapStyle(configuration);
    const layerIds = style.layers.map((layer) => layer.id);

    expect(style.sources[mapSourceIds.basemapVector]).toMatchObject({
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet',
    });
    expect(style.sources[mapSourceIds.satelliteBasemap]).toEqual({
      type: 'raster',
      tiles: [
        'https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        'https://mt2.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        'https://mt3.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
      ],
      tileSize: 256,
      attribution: '<a href="https://www.google.com/maps" target="_blank">© Google</a>',
    });
    expect(style.sources[mapSourceIds.bingSatelliteBasemap]).toEqual({
      type: 'raster',
      tiles: [
        'https://ecn.t0.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
        'https://ecn.t1.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
        'https://ecn.t2.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
        'https://ecn.t3.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
      ],
      tileSize: 256,
      attribution:
        '<a href="https://www.microsoft.com/maps/product/terms.html" target="_blank">© Microsoft Bing</a>',
    });
    expect(style.sources[mapSourceIds.esriSatelliteBasemap]).toEqual({
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      attribution:
        '<a href="https://www.esri.com/" target="_blank">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
    });
    const naprSourceEntries = [
      ['national2016To2017', naprOrthophotoSourceIds.national2016To2017],
      ['westernGeorgia2020', naprOrthophotoSourceIds.westernGeorgia2020],
      ['kutaisi2020', naprOrthophotoSourceIds.kutaisi2020],
      ['racha2025', naprOrthophotoSourceIds.racha2025],
    ] as const;
    for (const [name, sourceId] of naprSourceEntries) {
      const source = configuration.naprOrthophoto.sources[name];
      expect(style.sources[sourceId]).toEqual({
        type: 'raster',
        tiles: source.tileUrls,
        tileSize: source.tileSize,
        minzoom: source.minZoom,
        maxzoom: source.maxZoom,
        bounds: source.bounds,
        attribution: configuration.naprOrthophoto.attribution,
      });
      const layerId = naprOrthophotoLayerIds[name];
      expect(style.layers.find((layer) => layer.id === layerId)).toMatchObject({
        type: 'raster',
        source: sourceId,
        layout: { visibility: 'none' },
        paint: { 'raster-fade-duration': 0 },
      });
    }
    const sovietSourceEntries = [
      ['nationwide25k', sovietTopographicSourceIds.nationwide25k],
      ['detailed10k', sovietTopographicSourceIds.detailed10k],
    ] as const;
    for (const [name, sourceId] of sovietSourceEntries) {
      const source = configuration.sovietTopographicMap.sources[name];
      expect(style.sources[sourceId]).toEqual({
        type: 'raster',
        tiles: source.tileUrls,
        tileSize: source.tileSize,
        minzoom: source.minZoom,
        maxzoom: source.maxZoom,
        bounds: source.bounds,
        attribution: configuration.sovietTopographicMap.attribution,
      });
      expect(
        style.layers.find((layer) => layer.id === sovietTopographicLayerIds[name]),
      ).toMatchObject({
        type: 'raster',
        source: sourceId,
        layout: { visibility: 'none' },
        paint: { 'raster-fade-duration': 0 },
      });
    }
    expect(layerIds).toEqual([
      mapLayerIds.background,
      satelliteBasemapLayerIds.imagery,
      satelliteBasemapLayerIds.bing,
      satelliteBasemapLayerIds.esri,
      naprOrthophotoLayerIds.national2016To2017,
      naprOrthophotoLayerIds.westernGeorgia2020,
      naprOrthophotoLayerIds.kutaisi2020,
      naprOrthophotoLayerIds.racha2025,
      sovietTopographicLayerIds.nationwide25k,
      sovietTopographicLayerIds.detailed10k,
      ...Object.values(mapLayerIds).slice(1),
    ]);
    expect(layerIds.indexOf(naprOrthophotoLayerIds.national2016To2017)).toBeLessThan(
      layerIds.indexOf(naprOrthophotoLayerIds.westernGeorgia2020),
    );
    expect(layerIds.indexOf(naprOrthophotoLayerIds.westernGeorgia2020)).toBeLessThan(
      layerIds.indexOf(naprOrthophotoLayerIds.kutaisi2020),
    );
    expect(layerIds.indexOf(naprOrthophotoLayerIds.kutaisi2020)).toBeLessThan(
      layerIds.indexOf(naprOrthophotoLayerIds.racha2025),
    );
    expect(layerIds.indexOf(naprOrthophotoLayerIds.racha2025)).toBeLessThan(
      layerIds.indexOf(mapLayerIds.landcover),
    );
    expect(layerIds.indexOf(sovietTopographicLayerIds.nationwide25k)).toBeLessThan(
      layerIds.indexOf(sovietTopographicLayerIds.detailed10k),
    );
    expect(layerIds.indexOf(sovietTopographicLayerIds.detailed10k)).toBeLessThan(
      layerIds.indexOf(mapLayerIds.landcover),
    );
    expect(layerIds.indexOf(mapInsertionPoints.satelliteBeforeLayerId)).toBeLessThan(
      layerIds.indexOf(mapLayerIds.water),
    );
    expect(layerIds.indexOf(mapLayerIds.waterways)).toBeLessThan(
      layerIds.indexOf(mapLayerIds.water),
    );
    expect(layerIds.indexOf(mapLayerIds.hikingPaths)).toBeGreaterThan(
      layerIds.indexOf(mapLayerIds.roads),
    );
    expect(layerIds.indexOf(mapLayerIds.placeLabels)).toBeGreaterThan(
      layerIds.indexOf(mapLayerIds.hikingPois),
    );
    expect(
      layerIds.slice(
        layerIds.indexOf(mapLayerIds.roadLabels),
        layerIds.indexOf(mapLayerIds.waterLabels) + 1,
      ),
    ).toEqual([
      mapLayerIds.roadLabels,
      mapLayerIds.hikingPathLabels,
      mapLayerIds.aerialwayLabels,
      mapLayerIds.riverLabels,
      mapLayerIds.ridgeLabels,
      mapLayerIds.protectedAreaLabels,
      mapLayerIds.waterLabels,
    ]);
  });

  it('keeps every 3D-draped basemap layer below the first icon or label layer', () => {
    // MapLibre drapes consecutive layers of these types into one texture per terrain
    // tile; any other layer between them starts another full set of 3D textures.
    const drapedLayerTypes: Record<string, true> = {
      background: true,
      fill: true,
      line: true,
      raster: true,
      hillshade: true,
    };
    const layers = createHikingMapStyle(configuration).layers;
    const firstUndrapedIndex = layers.findIndex(
      (layer) => drapedLayerTypes[layer.type] !== true,
    );

    expect(layers[firstUndrapedIndex]?.id).toBe(
      mapInsertionPoints.importedTracksBeforeLayerId,
    );
    expect(
      layers
        .slice(firstUndrapedIndex)
        .filter((layer) => drapedLayerTypes[layer.type] === true)
        .map((layer) => layer.id),
    ).toEqual([]);
  });

  const skiStyleLayerIds = [
    mapLayerIds.skiForests,
    mapLayerIds.skiForestPatterns,
    mapLayerIds.skiRunAreas,
    mapLayerIds.skiRunCasing,
    mapLayerIds.skiRuns,
    mapLayerIds.skiRunArrows,
    mapLayerIds.skiRunLabels,
    mapLayerIds.skiRunAreaLabels,
    mapLayerIds.skiLiftStations,
    mapLayerIds.skiPois,
  ];

  function styleLayer(style: StyleSpecification, layerId: string): LayerSpecification {
    const found = style.layers.find((candidate) => candidate.id === layerId);
    if (found === undefined) throw new Error(`Missing layer ${layerId}.`);
    return found;
  }

  function drawsFeature(
    style: StyleSpecification,
    layerId: string,
    type: 1 | 2 | 3,
    properties: Record<string, unknown>,
  ): boolean {
    const found = styleLayer(style, layerId);
    if (!('filter' in found)) throw new Error(`Layer ${layerId} has no filter.`);
    return featureFilter(found.filter, 'filter').filter(
      { zoom: 14 },
      { type, properties },
    );
  }

  it('reads the ski archive through inline tiles and starts every ski layer hidden', () => {
    const style = createHikingMapStyle(configuration);

    // A TileJSON `url` would read the archive header even while ski mode is off.
    expect(style.sources[mapSourceIds.skiRuns]).toEqual({
      type: 'vector',
      tiles: ['pmtiles://ski-runs/{z}/{x}/{y}'],
      minzoom: 10,
      maxzoom: 13,
      attribution: configuration.skiRuns.attribution,
    });
    expect(style.sources[mapSourceIds.pointFeatures]).toEqual({
      type: 'vector',
      url: 'pmtiles://overture-base',
      attribution: configuration.pointFeatures.attribution,
    });
    for (const layerId of skiStyleLayerIds) {
      expect(styleLayer(style, layerId), layerId).toHaveProperty(
        'layout.visibility',
        'none',
      );
    }
  });

  it('draws only forests, in a colder colour, as ski-mode vegetation', () => {
    const style = createHikingMapStyle(configuration);

    expect(styleLayer(style, mapLayerIds.skiForests)).toMatchObject({
      type: 'fill',
      source: mapSourceIds.basemapVector,
      'source-layer': configuration.vector.sourceLayers.landcover,
      paint: { 'fill-color': mapVisualPalette.ski.forest },
    });
    expect(mapVisualPalette.ski.forest).not.toBe(mapVisualPalette.vegetation.forest);
    const drawn = (layerId: string, properties: Record<string, string>) =>
      drawsFeature(style, layerId, 3, properties);
    expect(styleLayer(style, mapLayerIds.skiForestPatterns)).toHaveProperty(
      'paint.fill-pattern',
      basemapImageIds.forestPattern,
    );
    for (const layerId of [mapLayerIds.skiForests, mapLayerIds.skiForestPatterns]) {
      expect(drawn(layerId, { class: 'wood', subclass: 'forest' }), layerId).toBe(true);
      for (const meadow of [
        { class: 'grass', subclass: 'grassland' },
        { class: 'grass', subclass: 'meadow' },
        { class: 'grass', subclass: 'scrub' },
        { class: 'farmland', subclass: 'farmland' },
        { class: 'wetland', subclass: 'bog' },
      ]) {
        expect(drawn(layerId, meadow), `${layerId} ${meadow.subclass}`).toBe(false);
      }
    }
  });

  it('draws pistes under lifts in their difficulty colour with a white casing', () => {
    const style = createHikingMapStyle(configuration);
    const layerIds = style.layers.map((candidate) => candidate.id);

    expect(
      layerIds.slice(
        layerIds.indexOf(mapLayerIds.skiRunAreas),
        layerIds.indexOf(mapLayerIds.aerialways) + 1,
      ),
    ).toEqual([
      mapLayerIds.skiRunAreas,
      mapLayerIds.skiRunCasing,
      mapLayerIds.skiRuns,
      mapLayerIds.aerialways,
    ]);
    expect(layerIds.indexOf(mapLayerIds.aerialways)).toBeLessThan(
      layerIds.indexOf(mapLayerIds.fords),
    );
    expect(styleLayer(style, mapLayerIds.skiRunAreas)).toMatchObject({
      type: 'fill',
      source: mapSourceIds.skiRuns,
      'source-layer': 'ski_runs',
      paint: { 'fill-opacity': 0.18 },
    });
    expect(drawsFeature(style, mapLayerIds.skiRunAreas, 3, {})).toBe(true);
    expect(drawsFeature(style, mapLayerIds.skiRunAreas, 2, {})).toBe(false);
    expect(styleLayer(style, mapLayerIds.skiRunCasing)).toMatchObject({
      type: 'line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#FFFFFF',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 14, 5.5],
      },
    });
    const runs = styleLayer(style, mapLayerIds.skiRuns);
    expect(runs).toMatchObject({
      type: 'line',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 14, 3.5] },
    });
    // Line layers draw both piste lines and the outlines of piste areas.
    expect(runs).not.toHaveProperty('filter');
    if (runs.type !== 'line') throw new Error('Pistes must be a line layer.');
    const color = createExpression(runs.paint?.['line-color'], {
      type: 'color',
      'property-type': 'data-driven',
      expression: { interpolated: false, parameters: ['zoom', 'feature'] },
    } as never);
    if (color.result !== 'success') throw new Error(JSON.stringify(color.value));
    const colorOf = (difficulty: string | undefined) =>
      String(
        color.value.evaluate(
          { zoom: 14 },
          {
            type: 'LineString',
            properties: difficulty === undefined ? {} : { color: difficulty },
          },
        ),
      );
    expect(
      new Set(['green', 'blue', 'red', 'black', 'orange', 'grey'].map(colorOf)).size,
    ).toBe(6);
    expect(colorOf('purple')).toBe(colorOf('grey'));
    expect(colorOf(undefined)).toBe(colorOf('grey'));
  });

  it('points arrows only along directed lines and labels pistes as mapped', () => {
    const style = createHikingMapStyle(configuration);
    const layerIds = style.layers.map((candidate) => candidate.id);
    const fordsIndex = layerIds.indexOf(mapLayerIds.fords);

    // Upper symbol layers are placed first and win collisions: piste labels above the
    // arrows, and lift stations and toilets above every basemap label.
    expect(layerIds.slice(fordsIndex, fordsIndex + 4)).toEqual([
      mapLayerIds.fords,
      mapLayerIds.skiRunArrows,
      mapLayerIds.skiRunLabels,
      mapLayerIds.skiRunAreaLabels,
    ]);
    expect(layerIds.slice(-2)).toEqual([
      mapLayerIds.skiLiftStations,
      mapLayerIds.skiPois,
    ]);
    expect(styleLayer(style, mapLayerIds.skiRunArrows)).toMatchObject({
      minzoom: 14,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 100,
        'icon-image': basemapImageIds.skiRunArrow,
        'icon-rotation-alignment': 'map',
        'icon-keep-upright': false,
        'icon-ignore-placement': true,
      },
    });
    expect(styleLayer(style, mapLayerIds.skiRunArrows)).not.toHaveProperty(
      'layout.icon-allow-overlap',
    );
    const arrows = (type: 2 | 3, properties: Record<string, unknown>) =>
      drawsFeature(style, mapLayerIds.skiRunArrows, type, properties);
    expect(arrows(2, { directed: true })).toBe(true);
    expect(arrows(2, {})).toBe(false);
    expect(arrows(2, { directed: 'true' })).toBe(false);
    expect(arrows(3, { directed: true })).toBe(false);

    const labels = (
      layerId: string,
      type: 2 | 3,
      properties: Record<string, unknown>,
    ) => drawsFeature(style, layerId, type, properties);
    expect(labels(mapLayerIds.skiRunLabels, 2, { label: 'Sport 5' })).toBe(true);
    expect(labels(mapLayerIds.skiRunLabels, 3, { label: 'Sport 5' })).toBe(false);
    expect(labels(mapLayerIds.skiRunLabels, 2, {})).toBe(false);
    expect(labels(mapLayerIds.skiRunLabels, 2, { label: '' })).toBe(false);
    expect(labels(mapLayerIds.skiRunAreaLabels, 3, { label: 'Тесто' })).toBe(true);
    expect(labels(mapLayerIds.skiRunAreaLabels, 2, { label: 'Тесто' })).toBe(false);
    for (const [layerId, placement] of [
      [mapLayerIds.skiRunLabels, 'line'],
      [mapLayerIds.skiRunAreaLabels, 'point'],
    ] as const) {
      // Raw labels: piste references and names are not romanized or translated.
      const label = styleLayer(style, layerId);
      expect(label).toMatchObject({
        minzoom: 14,
        layout: {
          'symbol-placement': placement,
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Regular'],
        },
        paint: {
          'text-color': mapVisualPalette.text.primary,
          'text-halo-color': '#FFFFFF',
        },
      });
      // Piste names stay readable on busy slopes: never smaller than 14 px.
      if (label.type !== 'symbol')
        throw new Error(`${layerId} must be a symbol layer.`);
      const size = createExpression(label.layout?.['text-size'], {
        type: 'number',
        'property-type': 'data-constant',
        expression: { interpolated: true, parameters: ['zoom'] },
      } as never);
      if (size.result !== 'success') throw new Error(JSON.stringify(size.value));
      for (const zoom of [14, 16, 18]) {
        expect(size.value.evaluate({ zoom })).toBeGreaterThanOrEqual(14);
      }
    }
    // Pitched 3D views keep piste and lift names upright instead of lying on the slope.
    for (const layerId of [mapLayerIds.skiRunLabels, mapLayerIds.aerialwayLabels]) {
      expect(styleLayer(style, layerId), layerId).toHaveProperty(
        'layout.text-pitch-alignment',
        'viewport',
      );
    }
  });

  it('types lift stations from the ski archive and shows only mapped toilets as POIs', () => {
    const style = createHikingMapStyle(configuration);
    const stations = styleLayer(style, mapLayerIds.skiLiftStations);
    expect(stations).toMatchObject({
      type: 'symbol',
      source: mapSourceIds.skiRuns,
      'source-layer': 'ski_lift_stations',
      minzoom: 14,
    });
    expect(stations).not.toHaveProperty('layout.icon-allow-overlap');
    if (stations.type !== 'symbol') throw new Error('Stations must be symbols.');
    const icon = createExpression(stations.layout?.['icon-image'], {
      type: 'resolvedImage',
      'property-type': 'data-driven',
      expression: { interpolated: false, parameters: ['zoom', 'feature'] },
    } as never);
    if (icon.result !== 'success') throw new Error(JSON.stringify(icon.value));
    const iconOf = (liftType: string) =>
      String(
        icon.value.evaluate(
          { zoom: 14 },
          { type: 'Point', properties: { lift_type: liftType } },
        ),
      );
    for (const liftType of [
      'gondola',
      'cable_car',
      'mixed_lift',
      'funicular',
      'railway',
    ]) {
      expect(iconOf(liftType), liftType).toBe(basemapImageIds.skiCabinLiftStation);
    }
    for (const liftType of ['chair_lift', 'goods']) {
      expect(iconOf(liftType), liftType).toBe(basemapImageIds.skiChairLiftStation);
    }
    for (const liftType of [
      'drag_lift',
      't-bar',
      'platter',
      'rope_tow',
      'magic_carpet',
    ]) {
      expect(iconOf(liftType), liftType).toBe(basemapImageIds.skiSurfaceLiftStation);
    }

    const pois = styleLayer(style, mapLayerIds.skiPois);
    expect(pois).toMatchObject({
      type: 'symbol',
      source: mapSourceIds.basemapVector,
      'source-layer': configuration.vector.sourceLayers.pois,
      minzoom: 14,
      layout: { 'icon-image': basemapImageIds.skiToilet },
    });
    const shown = (properties: Record<string, string>) =>
      drawsFeature(style, mapLayerIds.skiPois, 1, properties);
    expect(shown({ class: 'toilets', subclass: 'toilets' })).toBe(true);
    // Untyped OpenFreeMap stations would duplicate the archive's typed ones.
    expect(shown({ class: 'aerialway', subclass: 'station' })).toBe(false);
    expect(shown({ class: 'fast_food', subclass: 'fast_food' })).toBe(false);
    expect(shown({ class: 'shop', subclass: 'sports' })).toBe(false);
  });

  it('splits transportation names into disjoint road, path, and lift labels', () => {
    const style = createHikingMapStyle(configuration);
    const labelLayerIds = [
      mapLayerIds.roadLabels,
      mapLayerIds.hikingPathLabels,
      mapLayerIds.aerialwayLabels,
    ];
    const owners = (properties: Record<string, string>) =>
      labelLayerIds.filter((layerId) => drawsFeature(style, layerId, 2, properties));

    expect(owners({ class: 'primary' })).toEqual([mapLayerIds.roadLabels]);
    expect(owners({ class: 'minor', subclass: 'residential' })).toEqual([
      mapLayerIds.roadLabels,
    ]);
    expect(owners({ class: 'track' })).toEqual([mapLayerIds.hikingPathLabels]);
    for (const subclass of [
      'footway',
      'pedestrian',
      'steps',
      'bridleway',
      'cycleway',
    ]) {
      expect(owners({ class: 'path', subclass })).toEqual([
        mapLayerIds.hikingPathLabels,
      ]);
      expect(owners({ class: 'minor', subclass })).toEqual([
        mapLayerIds.hikingPathLabels,
      ]);
    }
    expect(owners({ class: 'aerialway', subclass: 'chair_lift' })).toEqual([
      mapLayerIds.aerialwayLabels,
    ]);
    // Zip lines are not lifts, so their names follow Roads rather than ski mode.
    expect(owners({ class: 'aerialway', subclass: 'zip_line' })).toEqual([
      mapLayerIds.roadLabels,
    ]);
    for (const layerId of labelLayerIds) {
      expect(styleLayer(style, layerId), layerId).toMatchObject({
        'source-layer': configuration.vector.sourceLayers.transportationNames,
        minzoom: 11,
        layout: {
          'symbol-placement': 'line',
          'text-field': englishFirstLabelExpression,
          'text-font': ['Noto Sans Regular'],
        },
      });
      for (const mode of ['vector', 'satellite'] as const) {
        expect(mapVisualModePaint[mode][layerId]).toEqual(
          mapVisualModePaint[mode][mapLayerIds.roadLabels],
        );
      }
    }
    // Lift names are larger than road names at every detail zoom.
    const textSizeAt = (layerId: string, zoom: number) => {
      const label = styleLayer(style, layerId);
      if (label.type !== 'symbol')
        throw new Error(`${layerId} must be a symbol layer.`);
      const size = createExpression(label.layout?.['text-size'], {
        type: 'number',
        'property-type': 'data-constant',
        expression: { interpolated: true, parameters: ['zoom'] },
      } as never);
      if (size.result !== 'success') throw new Error(JSON.stringify(size.value));
      return Number(size.value.evaluate({ zoom }));
    };
    for (const zoom of [12, 14, 17]) {
      expect(textSizeAt(mapLayerIds.aerialwayLabels, zoom)).toBeGreaterThan(
        textSizeAt(mapLayerIds.roadLabels, zoom),
      );
    }
  });

  it('draws cabin, chair, and surface lifts distinctly and zip lines apart', () => {
    const style = createHikingMapStyle(configuration);
    const lifts = styleLayer(style, mapLayerIds.aerialways);
    if (lifts.type !== 'line') throw new Error('Lifts must be a line layer.');
    const pattern = createExpression(lifts.paint?.['line-pattern'], {
      type: 'resolvedImage',
      'property-type': 'data-driven',
      expression: { interpolated: false, parameters: ['zoom', 'feature'] },
    } as never);
    if (pattern.result !== 'success') throw new Error(JSON.stringify(pattern.value));
    const patternOf = (subclass: string) =>
      String(
        pattern.value.evaluate(
          { zoom: 14 },
          { type: 'LineString', properties: { subclass } },
        ),
      );

    for (const subclass of ['gondola', 'cable_car', 'mixed_lift']) {
      expect(patternOf(subclass), subclass).toBe(basemapImageIds.cabinLiftPattern);
    }
    for (const subclass of ['chair_lift', 'goods']) {
      expect(patternOf(subclass), subclass).toBe(basemapImageIds.aerialwayPattern);
    }
    for (const subclass of ['drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow']) {
      expect(patternOf(subclass), subclass).toBe(basemapImageIds.surfaceLiftPattern);
    }
    const lift = { class: 'aerialway', subclass: 'gondola' };
    const zipLine = { class: 'aerialway', subclass: 'zip_line' };
    expect(drawsFeature(style, mapLayerIds.aerialways, 2, lift)).toBe(true);
    expect(drawsFeature(style, mapLayerIds.aerialways, 2, zipLine)).toBe(false);
    expect(drawsFeature(style, mapLayerIds.zipLines, 2, zipLine)).toBe(true);
    expect(drawsFeature(style, mapLayerIds.zipLines, 2, lift)).toBe(false);
  });

  it('applies paint changes instantly so 3D-draped textures never freeze mid-fade', () => {
    // MapLibre redraws draped terrain textures only on the first frame of a paint change;
    // a transition would leave OSM fills stuck at their previous opacity in 3D.
    expect(createHikingMapStyle(configuration).transition).toEqual({
      duration: 0,
      delay: 0,
    });
  });

  it('renders Shortbread brownfields, buildings, service roads, and detailed paths', () => {
    const style = createHikingMapStyle(configuration);
    const orderedLayerIds = style.layers.map((layer) => layer.id);
    const brownfields = style.layers.find(
      (layer) => layer.id === mapLayerIds.brownfieldAreas,
    );
    const buildings = style.layers.find((layer) => layer.id === mapLayerIds.buildings);
    const roads = style.layers.find((layer) => layer.id === mapLayerIds.roads);
    const overviewPaths = style.layers.find(
      (layer) => layer.id === mapLayerIds.hikingPaths,
    );
    const detailPaths = style.layers.find(
      (layer) => layer.id === mapLayerIds.hikingPathDetails,
    );
    const bridleways = style.layers.find(
      (layer) => layer.id === mapLayerIds.hikingBridleways,
    );
    const steps = style.layers.find((layer) => layer.id === mapLayerIds.hikingSteps);

    expect(style.sources[mapSourceIds.basemapDetailVector]).toEqual({
      type: 'vector',
      url: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
      attribution:
        '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>',
    });
    expect(brownfields).toMatchObject({
      type: 'fill',
      source: mapSourceIds.basemapDetailVector,
      'source-layer': 'land',
      filter: ['==', ['get', 'kind'], 'brownfield'],
      paint: {
        'fill-antialias': false,
        'fill-color': mapVisualPalette.base.brownfield,
        'fill-opacity': 1,
      },
    });
    expect(buildings).toMatchObject({
      type: 'fill',
      source: mapSourceIds.basemapDetailVector,
      'source-layer': 'buildings',
      paint: {
        'fill-antialias': false,
        'fill-color': mapVisualPalette.base.building,
        'fill-opacity': 1,
      },
    });
    expect(roads).toMatchObject({
      type: 'line',
      source: mapSourceIds.basemapDetailVector,
      'source-layer': 'streets',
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
      },
    });
    expect(overviewPaths).toMatchObject({ source: mapSourceIds.basemapVector });
    expect(detailPaths).toMatchObject({
      source: mapSourceIds.basemapDetailVector,
      'source-layer': 'streets',
      paint: { 'line-color': mapVisualPalette.transport.path, 'line-opacity': 0.9 },
    });
    expect(bridleways).toMatchObject({
      source: mapSourceIds.basemapVector,
      'source-layer': 'transportation',
    });
    expect(steps).toMatchObject({
      source: mapSourceIds.basemapDetailVector,
      'source-layer': 'streets',
    });
    expect(
      orderedLayerIds.slice(
        orderedLayerIds.indexOf(mapLayerIds.landuse) + 1,
        orderedLayerIds.indexOf(mapLayerIds.landuse) + 4,
      ),
    ).toEqual([
      mapLayerIds.cemeteries,
      mapLayerIds.brownfieldAreas,
      mapLayerIds.restrictedAreas,
    ]);
    expect(
      orderedLayerIds.slice(
        orderedLayerIds.indexOf(mapLayerIds.water) + 1,
        orderedLayerIds.indexOf(mapLayerIds.water) + 5,
      ),
    ).toEqual([
      mapLayerIds.waterOutlines,
      mapLayerIds.intermittentWaterOutlines,
      mapLayerIds.buildings,
      mapLayerIds.boundaries,
    ]);
  });

  it('hands paths from overview to detail lines by tile zoom, not map zoom', () => {
    const style = createHikingMapStyle(configuration);
    const pathLayer = (layerId: string) => {
      const layer = style.layers.find((candidate) => candidate.id === layerId);
      if (layer?.type !== 'line') throw new Error(`Missing line layer ${layerId}`);
      return layer;
    };
    // A pitched 3D view at map zoom 12.86 or 13.02 draws z12 and z13 tiles at once, so
    // every path layer must be in range at both map zooms and pick features per tile.
    const pathLayerIds = [
      mapLayerIds.hikingPaths,
      mapLayerIds.hikingPathDetails,
      mapLayerIds.hikingBridleways,
      mapLayerIds.hikingSteps,
    ];
    for (const mapZoom of [12.86, 13.02]) {
      for (const layerId of pathLayerIds) {
        const { minzoom = 0, maxzoom = 24 } = pathLayer(layerId);
        expect(
          minzoom <= mapZoom && mapZoom < maxzoom,
          `${layerId} at ${String(mapZoom)}`,
        ).toBe(true);
      }
    }
    const drawsOnTile = (
      layerId: string,
      tileZoom: number,
      properties: Record<string, string>,
    ) =>
      featureFilter(pathLayer(layerId).filter, 'filter').filter(
        { zoom: tileZoom },
        { type: 2, properties },
      );

    // OpenFreeMap `transportation` and Shortbread `streets` properties of one track.
    expect(drawsOnTile(mapLayerIds.hikingPaths, 12, { class: 'track' })).toBe(true);
    expect(drawsOnTile(mapLayerIds.hikingPaths, 13, { class: 'track' })).toBe(false);
    expect(drawsOnTile(mapLayerIds.hikingPathDetails, 12, { kind: 'track' })).toBe(
      false,
    );
    expect(drawsOnTile(mapLayerIds.hikingPathDetails, 13, { kind: 'track' })).toBe(
      true,
    );
    const bridleway = { class: 'path', subclass: 'bridleway' };
    expect(drawsOnTile(mapLayerIds.hikingPaths, 12, bridleway)).toBe(true);
    expect(drawsOnTile(mapLayerIds.hikingBridleways, 12, bridleway)).toBe(false);
    expect(drawsOnTile(mapLayerIds.hikingBridleways, 13, bridleway)).toBe(true);
    expect(drawsOnTile(mapLayerIds.hikingSteps, 12, { kind: 'steps' })).toBe(false);
    expect(drawsOnTile(mapLayerIds.hikingSteps, 13, { kind: 'steps' })).toBe(true);
  });

  it('retains provider attribution and contains no query secrets', () => {
    const style = createHikingMapStyle(configuration);
    const serialized = JSON.stringify(style);

    expect(serialized).toContain('OpenFreeMap');
    expect(serialized).toContain('OpenStreetMap');
    expect(serialized).toContain('© Google');
    expect(serialized).not.toContain('access_token');
    expect(serialized).not.toContain('api_key');
    expect(serialized).not.toContain('token=');
  });

  it('uses one semantic palette for terrain, transport, vegetation, and future GPX', () => {
    const style = createHikingMapStyle(configuration);
    const serialized = JSON.stringify(style);

    expect(serialized).toContain(mapVisualPalette.base.background);
    expect(serialized).toContain(mapVisualPalette.vegetation.forest);
    expect(serialized).toContain(mapVisualPalette.transport.motorway);
    expect(mapVisualPalette.vegetation.grass).toBe('#DEE2DA');
    expect(mapVisualPalette.vegetation.farmland).toBe('#DFE0DA');
    expect(mapVisualPalette.water.line).toBe(mapVisualPalette.water.fill);
    expect(mapVisualPalette.terrain.contourIndex).toBe('#023047');
    expect(mapVisualPalette.userGeometry.gpxTrack).toBe('#168BFF');
    const roads = style.layers.find((layer) => layer.id === mapLayerIds.roads);
    const hikingPaths = style.layers.find(
      (layer) => layer.id === mapLayerIds.hikingPaths,
    );
    expect(roads).toHaveProperty('paint.line-opacity', 0.86);
    expect(hikingPaths).toHaveProperty(
      'paint.line-color',
      mapVisualPalette.transport.path,
    );
    expect(hikingPaths).toHaveProperty('paint.line-opacity', 0.9);
  });

  it('renders vegetation, glaciers, and provider-supported restricted areas distinctly', () => {
    const style = createHikingMapStyle(configuration);
    const vegetation = style.layers.find((layer) => layer.id === mapLayerIds.landcover);
    const restricted = style.layers.find(
      (layer) => layer.id === mapLayerIds.restrictedAreas,
    );
    const glaciers = style.layers.find(
      (layer) => layer.id === mapLayerIds.glacierAreas,
    );

    expect(vegetation).toHaveProperty('source-layer', 'landcover');
    expect(vegetation).toHaveProperty('filter', ['!=', ['get', 'class'], 'ice']);
    expect(vegetation).toHaveProperty('paint.fill-antialias', false);
    expect(vegetation).toHaveProperty('paint.fill-opacity', 1);
    expect(JSON.stringify(vegetation)).toContain('wood');
    expect(JSON.stringify(vegetation)).toContain('scrub');
    const landuse = style.layers.find((layer) => layer.id === mapLayerIds.landuse);
    expect(landuse).toHaveProperty('filter', [
      'in',
      ['get', 'class'],
      ['literal', ['residential', 'commercial', 'industrial', 'cemetery']],
    ]);
    expect(landuse).toHaveProperty('paint.fill-antialias', false);
    expect(glaciers).toHaveProperty('source-layer', 'landcover');
    expect(glaciers).toHaveProperty('paint.fill-antialias', false);
    expect(glaciers).toHaveProperty('filter', ['==', ['get', 'class'], 'ice']);
    expect(restricted).toHaveProperty('source-layer', 'landuse');
    expect(restricted).toHaveProperty('type', 'line');
    expect(restricted).toHaveProperty(
      'paint.line-color',
      mapVisualPalette.restricted.line,
    );
    expect(restricted).toHaveProperty('paint.line-opacity', 0.88);
    expect(restricted).toHaveProperty('filter', ['==', ['get', 'class'], 'military']);
  });

  it('draws land country borders black and disputed-territory lines as a red dash', () => {
    const style = createHikingMapStyle(configuration);
    const boundaryLayerIds = [
      mapLayerIds.boundaries,
      mapLayerIds.countryBorders,
      mapLayerIds.disputedBorders,
    ];
    // Property sets as published in OpenFreeMap boundary tiles.
    const layersDrawing = (properties: Record<string, string | number>) =>
      boundaryLayerIds.filter((layerId) => {
        const layer = style.layers.find((candidate) => candidate.id === layerId);
        if (layer?.type !== 'line') throw new Error(`Missing line layer ${layerId}`);
        return featureFilter(layer.filter, 'filter').filter(
          { zoom: 10 },
          { type: 2, properties },
        );
      });

    expect(
      layersDrawing({
        disputed: 1,
        disputed_name: 'Territory',
        maritime: 0,
        admin_level: 3,
      }),
    ).toEqual([mapLayerIds.disputedBorders]);
    expect(
      layersDrawing({
        disputed: 1,
        disputed_name: 'Territory',
        maritime: 0,
        admin_level: 2,
      }),
    ).toEqual([mapLayerIds.countryBorders]);
    expect(
      layersDrawing({
        adm0_l: 'GEO',
        adm0_r: 'ARM',
        disputed: 0,
        maritime: 0,
        admin_level: 2,
      }),
    ).toEqual([mapLayerIds.countryBorders]);
    expect(
      layersDrawing({ adm0_r: 'GEO', disputed: 0, maritime: 1, admin_level: 2 }),
    ).toEqual([mapLayerIds.boundaries]);
    expect(
      layersDrawing({ disputed: 1, disputed_name: 'Sea', maritime: 1, admin_level: 2 }),
    ).toEqual([mapLayerIds.boundaries]);
    expect(layersDrawing({ disputed: 0, maritime: 0, admin_level: 4 })).toEqual([
      mapLayerIds.boundaries,
    ]);
    expect(layersDrawing({ disputed: 0, maritime: 0, admin_level: 3 })).toEqual([]);

    const country = style.layers.find(
      (layer) => layer.id === mapLayerIds.countryBorders,
    );
    const disputed = style.layers.find(
      (layer) => layer.id === mapLayerIds.disputedBorders,
    );
    expect(country).toHaveProperty(
      'paint.line-color',
      mapVisualPalette.boundary.country,
    );
    expect(country).not.toHaveProperty('paint.line-dasharray');
    expect(disputed).toHaveProperty(
      'paint.line-color',
      mapVisualPalette.boundary.disputed,
    );
    expect(disputed).toHaveProperty('paint.line-dasharray');
  });

  it('labels each protected area once from its provider point, not along its polygon', () => {
    const style = createHikingMapStyle(configuration);
    const labels = style.layers.find(
      (layer) => layer.id === mapLayerIds.protectedAreaLabels,
    );
    if (labels?.type !== 'symbol') throw new Error('Missing protected-area labels');
    const filter = featureFilter(labels.filter, 'filter');
    const properties = { class: 'national_park', name: 'Park' };

    expect(filter.filter({ zoom: 12 }, { type: 1, properties })).toBe(true);
    expect(filter.filter({ zoom: 12 }, { type: 3, properties })).toBe(false);
  });

  it('draws national parks and reserves but leaves protected landscapes out', () => {
    const style = createHikingMapStyle(configuration);
    // Classes observed in OpenFreeMap park tiles over Georgia; each layer is checked
    // with the geometry it draws: polygons for sign and outline, points for the name.
    const drawn = (protectionClass: string) =>
      (
        [
          [mapLayerIds.protectedAreas, 3],
          [mapLayerIds.protectedAreaOutlines, 3],
          [mapLayerIds.protectedAreaLabels, 1],
        ] as const
      ).map(([layerId, type]) => {
        const layer = style.layers.find((candidate) => candidate.id === layerId);
        if (layer === undefined || !('filter' in layer)) throw new Error(layerId);
        return featureFilter(layer.filter, 'filter').filter(
          { zoom: 12 },
          { type, properties: { class: protectionClass } },
        );
      });

    for (const protectionClass of ['national_park', 'sustainable', 'nature_reserve']) {
      expect(drawn(protectionClass)).toEqual([true, true, true]);
    }
    expect(drawn('conservation')).toEqual([false, false, false]);
  });

  it('labels Overture springs and waterfalls by English common name, else the romanized primary', () => {
    const style = createHikingMapStyle(configuration);
    const points = style.layers.find((layer) => layer.id === mapLayerIds.waterPoints);
    if (points?.type !== 'symbol') throw new Error('Missing water points');
    const parsed = createExpression(points.layout?.['text-field'], 'text-field');
    if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
    const label = (properties: Record<string, string>, zoom = 14) =>
      parsed.value.evaluate({ zoom }, { type: 'Point', properties }) as string;

    // Names join the icons from z13 only.
    expect(label({ '@name': 'Pansheti Mineral Spring' }, 12)).toBe('');

    // Property shapes as published in the Overture base theme over Georgia.
    expect(
      label({
        '@name': 'არშას პატარა ჩანჩქერი',
        names:
          '{"common":{"ru":"Малый водопад Арша","en":"Arsha Small Waterfall","ka":"არშას პატარა ჩანჩქერი"},"primary":"არშას პატარა ჩანჩქერი"}',
      }),
    ).toBe('Arsha Small Waterfall');
    expect(
      label({
        '@name': 'არშას დიდი ჩანჩქერი',
        names:
          '{"rules":[{"variant":"alternate","language":"en","value":"Woman\'s Hair Waterfall"}],"common":{"ru":"Большой водопад Арша","ka":"არშას დიდი ჩანჩქერი"},"primary":"არშას დიდი ჩანჩქერი"}',
      }),
    ).toBe(romanizePlaceLabel('არშას დიდი ჩანჩქერი'));
    expect(label({ '@name': 'Pansheti Mineral Spring' })).toBe(
      'Pansheti Mineral Spring',
    );
  });

  it('labels English first and romanizes native names like track names', () => {
    const parsed = createExpression(englishFirstLabelExpression, 'text-field');
    if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
    const label = (properties: Record<string, string>) =>
      parsed.value.evaluate({ zoom: 14 }, { type: 'Point', properties }) as string;

    expect(label({ 'name:en': 'Keli Pass', name: 'Кельский' })).toBe('Keli Pass');
    expect(label({ 'name:en': 'Qelitsadi Lake', name: 'ყელიცადის ტბა' })).toBe(
      'Kelitsadi Lake',
    );
    expect(label({ 'name:en': 'Mosque Square', name: 'მეჩეთის მოედანი' })).toBe(
      'Mosque Square',
    );
    expect(label({ 'name:en': 'Qatar', 'name:ka': 'კატარი', name: 'قطر' })).toBe(
      'Qatar',
    );
    for (const nativeName of [
      'ესის უღელტეხილი',
      'ჭაუხის ორმაგი უღელტეხილი',
      '\u1C9B\u1C94\u1CA1\u1CA2\u1C98\u1C90',
      'Верхние ночевки',
      'Ёлка',
      'Хъелы хох',
      'სტეფანწმინდა — გველეთი',
    ]) {
      expect(label({ name_en: nativeName, name: nativeName })).toBe(
        romanizePlaceLabel(nativeName),
      );
    }
    expect(label({})).toBe('');

    const style = createHikingMapStyle(configuration);
    for (const layerId of [
      mapLayerIds.hikingPoiLabels,
      mapLayerIds.roadLabels,
      mapLayerIds.waterLabels,
      mapLayerIds.placeLabels,
    ]) {
      expect(style.layers.find((layer) => layer.id === layerId)).toHaveProperty(
        'layout.text-field',
        englishFirstLabelExpression,
      );
    }
  });

  it('places English-first river labels along river geometry before water-body labels', () => {
    const style = createHikingMapStyle(configuration);
    const riverLabels = style.layers.find(
      (layer) => layer.id === mapLayerIds.riverLabels,
    );

    expect(riverLabels).toMatchObject({
      id: mapLayerIds.riverLabels,
      type: 'symbol',
      source: mapSourceIds.basemapVector,
      'source-layer': 'waterway',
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
    });
  });

  it('renders ridge geometry and places English-first labels along it', () => {
    const style = createHikingMapStyle(configuration);
    const ridges = style.layers.find((layer) => layer.id === mapLayerIds.ridges);
    const peakLabels = style.layers.find(
      (layer) => layer.id === mapLayerIds.peakLabels,
    );
    const ridgeLabels = style.layers.find(
      (layer) => layer.id === mapLayerIds.ridgeLabels,
    );

    expect(ridges).toMatchObject({
      id: mapLayerIds.ridges,
      type: 'line',
      source: mapSourceIds.basemapVector,
      'source-layer': 'mountain_peak',
      minzoom: 13,
      filter: ['==', ['get', 'class'], 'ridge'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': mapVisualPalette.terrain.ridge,
        'line-opacity': 0.48,
        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.5, 16, 1],
      },
    });
    expect(ridgeLabels).toMatchObject({
      id: mapLayerIds.ridgeLabels,
      type: 'symbol',
      source: mapSourceIds.basemapVector,
      'source-layer': 'mountain_peak',
      minzoom: 13,
      filter: ['==', ['get', 'class'], 'ridge'],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 250,
        'text-field': englishFirstLabelExpression,
        'text-font': ['Noto Sans Regular'],
        'text-size': 12,
      },
    });
    expect(peakLabels).toHaveProperty('filter', [
      'in',
      ['get', 'class'],
      ['literal', ['peak', 'volcano', 'saddle']],
    ]);
  });

  it('draws passes as crosses, GOST cliffs, fords, and hiking and historic POIs without hotels', () => {
    const style = createHikingMapStyle(configuration);
    const layer = (id: string) => style.layers.find((candidate) => candidate.id === id);

    expect(layer(mapLayerIds.peaks)).toHaveProperty('filter', [
      'in',
      ['get', 'class'],
      ['literal', ['peak', 'volcano']],
    ]);
    expect(layer(mapLayerIds.mountainPasses)).toMatchObject({
      type: 'symbol',
      'source-layer': 'mountain_peak',
      filter: ['==', ['get', 'class'], 'saddle'],
      layout: { 'icon-image': basemapImageIds.mountainPass },
    });
    expect(layer(mapLayerIds.cliffs)).toMatchObject({
      type: 'line',
      'source-layer': 'mountain_peak',
      filter: ['==', ['get', 'class'], 'cliff'],
      paint: { 'line-pattern': basemapImageIds.cliffPattern },
    });
    expect(layer(mapLayerIds.fords)).toMatchObject({
      type: 'symbol',
      'source-layer': 'transportation',
      filter: ['==', ['get', 'brunnel'], 'ford'],
      layout: { 'icon-image': basemapImageIds.ford },
    });
    const pois = layer(mapLayerIds.hikingPois);
    const poiFilter = featureFilter(
      pois && 'filter' in pois ? pois.filter : undefined,
      'filter',
    );
    const showsPoi = (properties: Record<string, string>) =>
      poiFilter.filter({ zoom: 14 }, { type: 1, properties });
    expect(showsPoi({ class: 'lodging', subclass: 'alpine_hut' })).toBe(true);
    expect(showsPoi({ class: 'drinking_water', subclass: 'drinking_water' })).toBe(
      true,
    );
    expect(showsPoi({ class: 'information', subclass: 'guidepost' })).toBe(true);
    expect(showsPoi({ class: 'lodging', subclass: 'hotel' })).toBe(false);
    expect(showsPoi({ class: 'lodging', subclass: 'guest_house' })).toBe(false);
    if (pois?.type !== 'symbol') throw new Error('Missing hiking POI symbol layer');
    const iconImage = createExpression(pois.layout?.['icon-image'], 'icon-image');
    if (iconImage.result !== 'success') throw new Error('Invalid POI icon expression');
    const poiIcon = (properties: Record<string, string>) =>
      iconImage.value.evaluate({ zoom: 14 }, { type: 'Point', properties }) as unknown;
    for (const subclass of ['castle', 'ruins']) {
      expect(showsPoi({ class: 'castle', subclass })).toBe(true);
    }
    expect(poiIcon({ class: 'castle', subclass: 'castle' })).toBe(
      basemapImageIds.castle,
    );
    expect(poiIcon({ class: 'castle', subclass: 'ruins' })).toBe(basemapImageIds.ruins);
    expect(poiIcon({ class: 'attraction', subclass: 'attraction' })).toBe(
      basemapImageIds.attraction,
    );
    // OpenMapTiles subclasses seen over Georgia; a shared shrine still counts as a church.
    for (const subclass of ['christian', 'christian;pagan']) {
      expect(showsPoi({ class: 'place_of_worship', subclass })).toBe(true);
      expect(poiIcon({ class: 'place_of_worship', subclass })).toBe(
        basemapImageIds.church,
      );
    }
    expect(showsPoi({ class: 'place_of_worship', subclass: 'muslim' })).toBe(false);
    const borderControl = { class: 'border_control', subclass: 'border_control' };
    expect(showsPoi(borderControl)).toBe(true);
    expect(poiIcon(borderControl)).toBe(basemapImageIds.borderControl);
  });

  it('draws GOST signs for vegetation, plantings, swamps, scree, and cemeteries', () => {
    const style = createHikingMapStyle(configuration);
    const signFor = (layerId: string, properties: Record<string, string>) => {
      const layer = style.layers.find((candidate) => candidate.id === layerId);
      if (layer?.type !== 'fill') throw new Error(`Missing fill layer ${layerId}`);
      const feature = { type: 3 as const, properties };
      if (!featureFilter(layer.filter, 'filter').filter({ zoom: 14 }, feature))
        return null;
      const pattern = createExpression(layer.paint?.['fill-pattern'], 'fill-pattern');
      if (pattern.result !== 'success') throw new Error(JSON.stringify(pattern.value));
      return pattern.value.evaluate({ zoom: 14 }, feature) as unknown;
    };
    const provider = mapLayerIds.landcoverPatterns;
    const detail = mapLayerIds.landcoverPatternDetails;

    expect(signFor(provider, { class: 'wood', subclass: 'forest' })).toBe(
      basemapImageIds.forestPattern,
    );
    expect(signFor(provider, { class: 'grass', subclass: 'scrub' })).toBe(
      basemapImageIds.scrubPattern,
    );
    expect(signFor(provider, { class: 'farmland', subclass: 'vineyard' })).toBe(
      basemapImageIds.plantationPattern,
    );
    expect(signFor(provider, { class: 'farmland', subclass: 'orchard' })).toBe(
      basemapImageIds.plantationPattern,
    );
    expect(signFor(provider, { class: 'wetland', subclass: 'wetland' })).toBe(
      basemapImageIds.wetlandPattern,
    );
    expect(signFor(provider, { class: 'grass', subclass: 'meadow' })).toBeNull();
    expect(signFor(detail, { kind: 'bog' })).toBe(basemapImageIds.wetlandPattern);
    expect(signFor(detail, { kind: 'vineyard' })).toBe(
      basemapImageIds.plantationPattern,
    );
    expect(signFor(detail, { kind: 'scree' })).toBe(basemapImageIds.screePattern);
    expect(signFor(detail, { kind: 'brownfield' })).toBeNull();
    expect(signFor(mapLayerIds.cemeteries, { kind: 'grave_yard' })).toBe(
      basemapImageIds.cemeteryPattern,
    );

    const detailFill = style.layers.find(
      (candidate) => candidate.id === mapLayerIds.landcoverDetails,
    );
    if (detailFill?.type !== 'fill') throw new Error('Missing detail fill layer');
    const fillFor = (kind: string) => {
      const feature = { type: 3 as const, properties: { kind } };
      if (!featureFilter(detailFill.filter, 'filter').filter({ zoom: 14 }, feature)) {
        return null;
      }
      const color = createExpression(detailFill.paint?.['fill-color'], 'fill-color');
      if (color.result !== 'success') throw new Error(JSON.stringify(color.value));
      return String(color.value.evaluate({ zoom: 14 }, feature));
    };
    // Shortbread-only areas get the fill their signs belong to; swamps stay plain land.
    expect(fillFor('forest')).toBe(mapVisualPalette.vegetation.forest);
    expect(fillFor('vineyard')).toBe(mapVisualPalette.vegetation.farmland);
    expect(fillFor('bog')).toBeNull();
  });

  it('keeps labels readable across nearby and distant map detail', () => {
    const style = createHikingMapStyle(configuration);

    for (const layerId of [
      mapLayerIds.hikingPoiLabels,
      mapLayerIds.peakLabels,
      mapLayerIds.waterLabels,
    ]) {
      expect(style.layers.find((layer) => layer.id === layerId)).toHaveProperty(
        'layout.text-size',
        13,
      );
    }
    expect(
      style.layers.find((layer) => layer.id === mapLayerIds.roadLabels),
    ).toHaveProperty('layout.text-size', 12);
    expect(
      style.layers.find((layer) => layer.id === mapLayerIds.placeLabels),
    ).toHaveProperty('layout.text-size', [
      'interpolate',
      ['linear'],
      ['zoom'],
      5,
      ['match', ['get', 'class'], 'city', 16, 13],
      12,
      ['match', ['get', 'class'], 'city', 19, 14],
    ]);
  });

  it('uses the configured source-layer mapping exactly once at the style boundary', () => {
    const customConfiguration = {
      ...configuration,
      vector: {
        ...configuration.vector,
        sourceLayers: {
          ...configuration.vector.sourceLayers,
          transportation: 'fixture_transport',
          peaks: 'fixture_peaks',
        },
      },
      detailVector: {
        ...configuration.detailVector,
        sourceLayers: {
          ...configuration.detailVector.sourceLayers,
          land: 'fixture_land',
          buildings: 'fixture_buildings',
          streets: 'fixture_streets',
        },
      },
    };
    const style = createHikingMapStyle(customConfiguration);
    const hikingPaths = style.layers.find(
      (layer) => layer.id === mapLayerIds.hikingPaths,
    );
    const peaks = style.layers.find((layer) => layer.id === mapLayerIds.peaks);
    const ridges = style.layers.find((layer) => layer.id === mapLayerIds.ridges);

    const brownfields = style.layers.find(
      (layer) => layer.id === mapLayerIds.brownfieldAreas,
    );
    const buildings = style.layers.find((layer) => layer.id === mapLayerIds.buildings);
    const roads = style.layers.find((layer) => layer.id === mapLayerIds.roads);
    expect(hikingPaths).toHaveProperty('source-layer', 'fixture_transport');
    expect(peaks).toHaveProperty('source-layer', 'fixture_peaks');
    expect(ridges).toHaveProperty('source-layer', 'fixture_peaks');
    expect(brownfields).toHaveProperty('source-layer', 'fixture_land');
    expect(buildings).toHaveProperty('source-layer', 'fixture_buildings');
    expect(roads).toHaveProperty('source-layer', 'fixture_streets');
  });
});

describe('createSatelliteCompareMapStyle', () => {
  const scene: SatelliteScene = {
    id: 'S2A_38TMN_20190814',
    collection: 'sentinel-2-l2a',
    platform: 'sentinel-2a',
    productLevel: 'L2A',
    acquiredAt: '2019-08-14T07:52:00.000Z',
    cloudCoverPercent: 4,
    footprint: {
      type: 'Polygon',
      coordinates: [
        [
          [44, 42],
          [45, 42],
          [45, 43],
          [44, 43],
          [44, 42],
        ],
      ],
    },
    tileId: '38TMN',
    orbit: 'R036',
    productId: 'S2A_38TMN_20190814',
    thumbnailHref: null,
    visualAsset: {
      kind: 'sentinel-l2a',
      itemHref: 'https://earth-search.example.test/items/S2A_38TMN_20190814',
      visualHref: 'https://sentinel.example.test/S2A_38TMN_20190814/TCI.tif',
      mediaType: 'image/tiff; application=geotiff; profile=cloud-optimized',
      projectionEpsg: 32638,
    },
    attribution: 'Synthetic test data',
  };
  const tileUrl = 'https://titiler.example.test/tiles/{z}/{x}/{y}.png?item=fixture';
  const contourTileUrl = 'test-contour://tiles/{z}/{x}/{y}?minor=25&major=200';

  function overlays(
    visibility: Readonly<Record<LogicalMapLayerId, boolean>>,
  ): SatelliteComparisonOverlays {
    return {
      importedTrack: {
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [
              [44.2, 42.2],
              [44.3, 42.3],
            ],
          ],
        },
        endpoints: createImportedTrackEndpointCollection([
          { kind: 'finish', coordinate: [44.3, 42.3] },
          { kind: 'start', coordinate: [44.2, 42.2] },
        ]),
        opacity: 0.6,
        visible: visibility['imported-tracks'],
      },
      terrain: {
        demSource: createTerrainDemSource(configuration.terrain, 256),
        contourSource: createTerrainContourSource(
          configuration.terrain,
          contourTileUrl,
        ),
        contourMinZoom: configuration.terrain.overlays.contourMinZoom,
        reliefVisible: visibility['terrain-relief'],
        isolinesVisible: visibility['elevation-isolines'],
      },
    };
  }

  function compareStyle(
    visibilityChanges: Partial<Record<LogicalMapLayerId, boolean>>,
    openStreetMapOpacity: number,
    imagery: 'scene' | 'basemap' | null = 'scene',
  ): StyleSpecification {
    const visibility = {
      ...mapLayerStore.getState().visibility,
      ...visibilityChanges,
    };
    return createSatelliteCompareMapStyle(configuration, {
      imagery:
        imagery === 'scene'
          ? {
              kind: 'scene',
              scene,
              raster: {
                tileUrl,
                tileSize: 256,
                minzoom: 8,
                maxzoom: 14,
                attribution: 'Sentinel-2 test attribution',
              },
            }
          : imagery === 'basemap'
            ? { kind: 'basemap' }
            : null,
      baseLayerVisibility: baseNativeLayerVisibility(visibility),
      openStreetMapOpacityPaint: openStreetMapOpacityPaint(
        'satellite',
        openStreetMapOpacity,
      ),
      overlays: overlays(visibility),
    });
  }

  function plainStyle(
    visibilityChanges: Partial<Record<LogicalMapLayerId, boolean>> = {},
  ): StyleSpecification {
    return compareStyle(visibilityChanges, 0.5, null);
  }

  function layer(style: StyleSpecification, layerId: string): LayerSpecification {
    const found = style.layers.find((candidate) => candidate.id === layerId);
    if (found === undefined) throw new Error(`Missing layer ${layerId}.`);
    return found;
  }

  it('passes the MapLibre style specification validator', () => {
    expect(validateStyleMin(compareStyle({}, 1))).toEqual([]);
    expect(validateStyleMin(plainStyle())).toEqual([]);
  });

  it('draws the scene below land cover and its footprint below the track and first icons', () => {
    const style = compareStyle({}, 1);
    const layerIds = style.layers.map((candidate) => candidate.id);

    expect(layerIds.indexOf(sentinelMapLayerIds.rasterA)).toBe(
      layerIds.indexOf(mapInsertionPoints.satelliteBeforeLayerId) - 1,
    );
    // As on the main map, the imported track settles between the footprint and the icons.
    expect(layerIds.indexOf(sentinelMapLayerIds.footprint)).toBe(
      layerIds.indexOf(importedTrackLayerIds.casing) - 1,
    );
    expect(layerIds.indexOf(importedTrackLayerIds.endpoints)).toBe(
      layerIds.indexOf(mapInsertionPoints.satelliteFootprintBeforeLayerId) - 1,
    );
    expect(style.sources[mapSourceIds.sentinelRasterA]).toEqual({
      type: 'raster',
      tiles: [tileUrl],
      tileSize: 256,
      minzoom: 8,
      maxzoom: 14,
      bounds: [44, 42, 45, 43],
      attribution: 'Sentinel-2 test attribution',
    });
    expect(layer(style, sentinelMapLayerIds.rasterA)).toHaveProperty('paint', {
      'raster-opacity': 1,
      'raster-fade-duration': 0,
    });
  });

  it('draws a basemap pane as the shown static imagery in the satellite mode', () => {
    const style = compareStyle(
      { 'google-satellite': true, roads: false },
      1,
      'basemap',
    );

    expect(style.sources).not.toHaveProperty(mapSourceIds.sentinelRasterA);
    expect(layer(style, satelliteBasemapLayerIds.imagery)).toHaveProperty(
      'layout.visibility',
      'visible',
    );
    for (const layerId of [
      naprOrthophotoLayerIds.national2016To2017,
      mapLayerIds.roads,
      mapLayerIds.roadLabels,
    ]) {
      expect(layer(style, layerId)).toHaveProperty('layout.visibility', 'none');
    }
    expect(layer(style, mapLayerIds.landcover)).toHaveProperty(
      ['paint', 'fill-opacity'],
      0,
    );
    expect(validateStyleMin(style)).toEqual([]);
  });

  it('applies the satellite contrast paint scaled by the OSM overlay opacity', () => {
    const style = compareStyle({}, 0.5);

    expect(layer(style, mapLayerIds.landcover)).toHaveProperty(
      ['paint', 'fill-opacity'],
      0,
    );
    expect(layer(style, mapLayerIds.roads)).toHaveProperty(
      ['paint', 'line-opacity'],
      1,
    );
    expect(layer(style, mapLayerIds.roads)).toHaveProperty(
      ['paint', 'line-layer-opacity'],
      0.48,
    );
    expect(layer(style, mapLayerIds.placeLabels)).toHaveProperty(
      ['paint', 'text-opacity'],
      0.5,
    );
    expect(layer(style, mapLayerIds.placeLabels)).toHaveProperty(
      ['paint', 'text-halo-color'],
      mapVisualPalette.text.haloSatellite,
    );
  });

  it.each([
    ['satellite', 'scene'],
    ['basemap', 'basemap'],
    ['plain', null],
  ] as const)('inherits ski mode on a %s pane from the main map', (_, imagery) => {
    const skiing = compareStyle(
      { 'ski-runs': true, roads: false, 'hiking-paths': true },
      1,
      imagery,
    );
    const notSkiing = compareStyle(
      { 'ski-runs': false, roads: false, 'hiking-paths': true },
      1,
      imagery,
    );

    for (const layerId of [
      mapLayerIds.skiRunAreas,
      mapLayerIds.skiRuns,
      mapLayerIds.skiRunArrows,
      mapLayerIds.skiPois,
      mapLayerIds.aerialways,
      mapLayerIds.aerialwayLabels,
    ]) {
      expect(layer(skiing, layerId), layerId).toHaveProperty(
        'layout.visibility',
        'visible',
      );
      expect(layer(notSkiing, layerId), layerId).toHaveProperty(
        'layout.visibility',
        'none',
      );
    }
    for (const layerId of [mapLayerIds.hikingPaths, mapLayerIds.landcover]) {
      expect(layer(skiing, layerId), layerId).toHaveProperty(
        'layout.visibility',
        'none',
      );
      expect(layer(notSkiing, layerId), layerId).toHaveProperty(
        'layout.visibility',
        'visible',
      );
    }
    expect(layer(skiing, mapLayerIds.roads)).toHaveProperty(
      'layout.visibility',
      'none',
    );
    expect(skiing.sources[mapSourceIds.skiRuns]).toEqual(
      createHikingMapStyle(configuration).sources[mapSourceIds.skiRuns],
    );
  });

  it('scales lifts, transport labels, and ski facilities by the OSM overlay opacity, not pistes', () => {
    const style = compareStyle({ 'ski-runs': true }, 0.5);
    const pisteStyle = createHikingMapStyle(configuration);

    expect(layer(style, mapLayerIds.aerialways)).toHaveProperty(
      ['paint', 'line-layer-opacity'],
      0.5,
    );
    for (const layerId of [
      mapLayerIds.roadLabels,
      mapLayerIds.hikingPathLabels,
      mapLayerIds.aerialwayLabels,
    ]) {
      expect(layer(style, layerId), layerId).toHaveProperty(
        ['paint', 'text-opacity'],
        0.5,
      );
      expect(layer(style, layerId), layerId).toHaveProperty(
        ['paint', 'text-halo-color'],
        mapVisualPalette.text.haloSatellite,
      );
    }
    expect(layer(style, mapLayerIds.skiPois)).toHaveProperty(
      ['paint', 'icon-opacity'],
      0.5,
    );
    // Pistes and stations come from the ski archive, not OSM: the overlay leaves them.
    for (const layerId of [
      mapLayerIds.skiRunAreas,
      mapLayerIds.skiRunCasing,
      mapLayerIds.skiRuns,
      mapLayerIds.skiRunLabels,
      mapLayerIds.skiLiftStations,
    ]) {
      expect(layer(style, layerId).paint, layerId).toEqual(
        layer(pisteStyle, layerId).paint,
      );
    }
  });

  it('draws an empty pane as the vector map with the relief and isolines', () => {
    const style = plainStyle();
    const layerIds = style.layers.map((candidate) => candidate.id);

    expect(style.sources).not.toHaveProperty(mapSourceIds.sentinelRasterA);
    expect(style.sources).not.toHaveProperty(mapSourceIds.sentinelFootprint);
    expect(layerIds).not.toContain(sentinelMapLayerIds.rasterA);
    expect(style.sources[mapSourceIds.terrainDem]).toEqual(
      createTerrainDemSource(configuration.terrain, 256),
    );
    expect(style.sources[mapSourceIds.terrainContours]).toHaveProperty('tiles', [
      contourTileUrl,
    ]);
    const waterIndex = layerIds.indexOf(mapInsertionPoints.contoursBeforeLayerId);
    expect(layerIds.slice(waterIndex - 3, waterIndex)).toEqual([
      terrainOverlayLayerIds.reliefShade,
      terrainOverlayLayerIds.contourMinor,
      terrainOverlayLayerIds.contourIndex,
    ]);
    expect(layerIds.indexOf(terrainOverlayLayerIds.contourLabels)).toBe(
      layerIds.indexOf(mapInsertionPoints.contourLabelsBeforeLayerId) - 1,
    );
    for (const layerId of [
      terrainOverlayLayerIds.reliefShade,
      terrainOverlayLayerIds.contourMinor,
      terrainOverlayLayerIds.contourIndex,
      terrainOverlayLayerIds.contourLabels,
    ]) {
      expect(layer(style, layerId)).toHaveProperty('layout.visibility', 'visible');
    }
    // The vector visual mode, unscaled by the OSM overlay opacity.
    for (const [layerId, paint] of Object.entries(mapVisualModePaint.vector)) {
      const found = style.layers.find((candidate) => candidate.id === layerId);
      if (found === undefined) continue;
      for (const [property, value] of Object.entries(paint)) {
        expect(found).toHaveProperty(['paint', property], value);
      }
    }
    expect(layer(style, mapLayerIds.roads)).not.toHaveProperty(
      ['paint', 'line-opacity'],
      0.48,
    );
    expect(layer(style, satelliteBasemapLayerIds.imagery)).toHaveProperty(
      'layout.visibility',
      'none',
    );
  });

  it('hides the relief and isolines the main map hides', () => {
    const style = plainStyle({ 'terrain-relief': false, 'elevation-isolines': false });

    for (const layerId of [
      terrainOverlayLayerIds.reliefShade,
      terrainOverlayLayerIds.contourMinor,
      terrainOverlayLayerIds.contourIndex,
      terrainOverlayLayerIds.contourLabels,
    ]) {
      expect(layer(style, layerId)).toHaveProperty('layout.visibility', 'none');
    }
  });

  it('keeps relief and isolines off satellite panes', () => {
    const style = compareStyle({}, 1);
    const layerIds = style.layers.map((candidate) => candidate.id);

    expect(style.sources).not.toHaveProperty(mapSourceIds.terrainDem);
    expect(style.sources).not.toHaveProperty(mapSourceIds.terrainContours);
    for (const layerId of Object.values(terrainOverlayLayerIds)) {
      expect(layerIds).not.toContain(layerId);
    }
  });

  it.each([
    ['satellite', 'scene'],
    ['basemap', 'basemap'],
    ['plain', null],
  ] as const)(
    'draws the imported track on a %s pane below the first icons',
    (_, imagery) => {
      const style = compareStyle({}, 1, imagery);
      const layerIds = style.layers.map((candidate) => candidate.id);

      expect(style.sources[mapSourceIds.importedTrack]).toHaveProperty(
        'data.geometry.coordinates',
        [
          [
            [44.2, 42.2],
            [44.3, 42.3],
          ],
        ],
      );
      expect(style.sources[mapSourceIds.importedTrackEndpoints]).toHaveProperty(
        'data.features',
        [
          ['finish', [44.3, 42.3]],
          ['start', [44.2, 42.2]],
        ].map(([endpoint, coordinates]) => ({
          type: 'Feature',
          properties: { endpoint },
          geometry: { type: 'Point', coordinates },
        })),
      );
      const fordsIndex = layerIds.indexOf(
        mapInsertionPoints.importedTracksBeforeLayerId,
      );
      expect(layerIds.slice(fordsIndex - 3, fordsIndex)).toEqual([
        importedTrackLayerIds.casing,
        importedTrackLayerIds.line,
        importedTrackLayerIds.endpoints,
      ]);
      expect(layer(style, importedTrackLayerIds.casing)).toMatchObject({
        layout: { visibility: 'visible' },
        paint: {
          'line-color': mapVisualPalette.userGeometry.gpxTrackCasing,
          'line-width': 7,
          'line-opacity': 0.6,
        },
      });
      expect(layer(style, importedTrackLayerIds.line)).toMatchObject({
        layout: { visibility: 'visible' },
        paint: { 'line-width': 4, 'line-opacity': 0.6 },
      });
      expect(layer(style, importedTrackLayerIds.endpoints)).toMatchObject({
        layout: { visibility: 'visible' },
        paint: { 'icon-opacity': 0.6 },
      });
      for (const layerId of [
        importedTrackLayerIds.highlight,
        importedTrackLayerIds.focusLineA,
        importedTrackLayerIds.trace,
      ]) {
        expect(layerIds).not.toContain(layerId);
      }
    },
  );

  it.each([
    ['satellite', 'scene'],
    ['plain', null],
  ] as const)(
    'hides the imported track on a %s pane with imported tracks off',
    (_, imagery) => {
      const style = compareStyle({ 'imported-tracks': false }, 1, imagery);

      for (const layerId of [
        importedTrackLayerIds.casing,
        importedTrackLayerIds.line,
        importedTrackLayerIds.endpoints,
      ]) {
        expect(layer(style, layerId)).toHaveProperty('layout.visibility', 'none');
      }
    },
  );

  it('resolves the track endpoint images a pane requests on demand', () => {
    expect(createTrackEndpointImage(importedTrackEndpointImageIds.start)).toMatchObject(
      {
        image: { width: 40, height: 40 },
        pixelRatio: 2,
      },
    );
    expect(
      createTrackEndpointImage(importedTrackEndpointImageIds.finish),
    ).not.toBeNull();
    expect(createTrackEndpointImage(basemapImageIds.attraction)).toBeNull();
  });
});
