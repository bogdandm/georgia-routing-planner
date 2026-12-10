import { z } from 'zod';

function isApplicationRelativeEndpoint(value: string): boolean {
  if (value.startsWith('//') || value.includes('\\')) return false;
  if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) return false;
  return /^(?:\/|\.\.?\/|[a-z0-9_{])/iu.test(value);
}

const endpointSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => value.startsWith('https://') || isApplicationRelativeEndpoint(value),
    'Endpoints must use HTTPS or a relative application path.',
  );

const safeAttributionSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => !/<script|javascript:|\son\w+\s*=/iu.test(value),
    'Attribution contains unsafe markup.',
  );

const defaultSatelliteBasemap = {
  id: 'google-satellite',
  label: 'Google satellite imagery',
  tileUrls: [
    'https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    'https://mt2.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    'https://mt3.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
  ],
  tileSize: 256 as const,
  attribution: '<a href="https://www.google.com/maps" target="_blank">© Google</a>',
};

const defaultBingSatelliteBasemap = {
  id: 'bing-satellite',
  label: 'Bing aerial imagery',
  tileUrls: [
    'https://ecn.t0.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
    'https://ecn.t1.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
    'https://ecn.t2.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
    'https://ecn.t3.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
  ],
  tileSize: 256 as const,
  attribution:
    '<a href="https://www.microsoft.com/maps/product/terms.html" target="_blank">© Microsoft Bing</a>',
};

const defaultEsriSatelliteBasemap = {
  id: 'esri-satellite',
  label: 'Esri World Imagery',
  tileUrls: [
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  ],
  tileSize: 256 as const,
  attribution:
    '<a href="https://www.esri.com/" target="_blank">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
};

const defaultNaprOrthophoto = {
  id: 'napr-orthophoto',
  label: 'NAPR orthophoto mosaic',
  sources: {
    national2016To2017: {
      tileUrls: ['https://nt0.napr.gov.ge/NGCache?x={x}&y={y}&z={z}&l=ORTHO_GEORGIA_4'],
      tileSize: 256 as const,
      minZoom: 0,
      maxZoom: 19,
      bounds: [
        39.854887835932935, 40.95043078335194, 46.811064678938735, 43.68599206966364,
      ] as [number, number, number, number],
    },
    westernGeorgia2020: {
      tileUrls: [
        'https://mp.napr.gov.ge/ORTHO_2020_DASAVLETI/wmts/ORTHO_2020_DASAVLETI/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
      ],
      tileSize: 256 as const,
      minZoom: 0,
      maxZoom: 19,
      bounds: [
        41.397448792721505, 41.5288960450433, 43.455051840654676, 42.815072774303644,
      ] as [number, number, number, number],
    },
    kutaisi2020: {
      tileUrls: [
        'https://mp.napr.gov.ge/ORTHO_2020_KUTAISI/wmts/ORTHO_2020_KUTAISI/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
      ],
      tileSize: 256 as const,
      minZoom: 0,
      maxZoom: 20,
      bounds: [
        42.598257144482105, 42.211097128103006, 42.74659092533837, 42.29503776969293,
      ] as [number, number, number, number],
    },
    racha2025: {
      tileUrls: [
        'https://mp.napr.gov.ge/ORTHO_2025_BLK4/wmts/ORTHO_2025_BLK4/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
      ],
      tileSize: 256 as const,
      minZoom: 0,
      maxZoom: 19,
      bounds: [
        41.496791459122655, 41.9954418326647, 43.67097971829147, 43.16476392114931,
      ] as [number, number, number, number],
    },
  },
  attribution:
    'Imagery: <a href="https://maps.gov.ge/" target="_blank">National Agency of Public Registry (NAPR), orthophotos 2016–2017, 2020, and 2025</a>',
};

const defaultSovietTopographicMap = {
  id: 'soviet-topographic',
  label: 'Soviet topographic maps',
  sources: {
    nationwide25k: {
      tileUrls: [
        'https://mp.napr.gov.ge/TOPO_25k_1953-2004/wmts/TOPO_25000_1953-2004/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
      ],
      tileSize: 256 as const,
      minZoom: 0,
      maxZoom: 16,
      bounds: [
        39.97466826053387, 40.82104762068601, 46.92637978480328, 43.802903144991,
      ] as [number, number, number, number],
    },
    detailed10k: {
      tileUrls: [
        'https://mp.napr.gov.ge/TOPO_10k_1952_2007/wmts/TOPO_10000_1952_2007/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
      ],
      tileSize: 256 as const,
      minZoom: 0,
      maxZoom: 17,
      bounds: [
        41.59260724154067, 40.94360901669176, 46.86812724513158, 42.46084232353987,
      ] as [number, number, number, number],
    },
  },
  attribution:
    'Topographic maps: <a href="https://nsdi.gov.ge/en/geoportal?layers=1%3A112%2C1%3A113%2C2%3A112%2C2%3A113%2C3%3A112%2C3%3A113" target="_blank">National Agency of Public Registry (NAPR) / NSDI, Soviet-era scans 1:10,000 and 1:25,000</a>',
};

/**
 * Overture Maps base theme as PMTiles: OSM springs, waterfalls, and cave entrances as
 * points, which OpenMapTiles and Shortbread omit. Only the latest
 * releases stay online, so the archive URL is completed with the catalog's `latest`.
 */
const defaultPointFeatures = {
  id: 'overture-base',
  label: 'Overture Maps',
  releaseCatalogUrl: 'https://stac.overturemaps.org/catalog.json',
  archiveUrlTemplate:
    'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/{release}/base.pmtiles',
  sourceLayers: {
    water: 'water',
    land: 'land',
  },
  // Overture's ODbL credit is "© OpenStreetMap contributors, Overture Maps Foundation";
  // the OSM half is already credited by the detail vector source.
  attribution:
    '<a href="https://docs.overturemaps.org/attribution/" target="_blank">Overture Maps Foundation</a>',
};

/**
 * Worldwide downhill pistes as PMTiles, built from OpenSkiData and published weekly with
 * a `latest.json` catalog. Development builds read the archive Vite serves locally instead
 * (see {@link loadMapProviderConfiguration}).
 */
const defaultSkiRuns = {
  id: 'ski-runs',
  label: 'OpenSkiData',
  releaseCatalogUrl:
    'https://pnyhktwpwxjydihrqrok.supabase.co/storage/v1/object/public/ski-map-data/latest.json',
  archiveUrlTemplate:
    'https://pnyhktwpwxjydihrqrok.supabase.co/storage/v1/object/public/ski-map-data/runs/{release}.pmtiles',
  attribution:
    '<a href="https://www.openskidata.org/" target="_blank">OpenSkiData / OpenSkiMap.org</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a> · <a href="https://skimap.org/" target="_blank">Skimap.org</a> · <a href="https://whosonfirst.org/docs/licenses/" target="_blank">Who\'s On First</a> · <a href="https://mapterhorn.com/attribution" target="_blank">© Mapterhorn</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank">ODbL</a>',
};

const sourceLayerMappingSchema = z
  .object({
    landcover: z.string().min(1),
    landuse: z.string().min(1),
    parks: z.string().min(1),
    water: z.string().min(1),
    waterways: z.string().min(1),
    boundaries: z.string().min(1),
    transportation: z.string().min(1),
    transportationNames: z.string().min(1),
    peaks: z.string().min(1),
    pois: z.string().min(1),
    places: z.string().min(1),
    waterNames: z.string().min(1),
  })
  .strict();

const detailVectorSourceLayerMappingSchema = z
  .object({
    land: z.string().min(1),
    buildings: z.string().min(1),
    streets: z.string().min(1),
  })
  .strict();

const detailVectorSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/u),
    label: z.string().min(1).max(80),
    tileJsonUrl: endpointSchema,
    attribution: safeAttributionSchema,
    sourceLayers: detailVectorSourceLayerMappingSchema,
  })
  .strict();

const boundedRasterSourceSchema = z
  .object({
    tileUrls: z
      .array(
        endpointSchema.refine(
          (value) =>
            value.includes('{z}') && value.includes('{x}') && value.includes('{y}'),
          'Raster tile endpoint must contain {z}, {x}, and {y}.',
        ),
      )
      .min(1)
      .max(4),
    tileSize: z.union([z.literal(256), z.literal(512)]),
    minZoom: z.number().int().min(0).max(22),
    maxZoom: z.number().int().min(0).max(22),
    bounds: z.tuple([
      z.number().min(-180).max(180),
      z.number().min(-90).max(90),
      z.number().min(-180).max(180),
      z.number().min(-90).max(90),
    ]),
  })
  .strict()
  .superRefine((orthophoto, context) => {
    if (orthophoto.maxZoom <= orthophoto.minZoom) {
      context.addIssue({
        code: 'custom',
        message: 'Raster source maxZoom must be greater than minZoom.',
        path: ['maxZoom'],
      });
    }

    const [west, south, east, north] = orthophoto.bounds;
    if (west >= east) {
      context.addIssue({
        code: 'custom',
        message: 'Raster source bounds west must be less than east.',
        path: ['bounds'],
      });
    }
    if (south >= north) {
      context.addIssue({
        code: 'custom',
        message: 'Raster source bounds south must be less than north.',
        path: ['bounds'],
      });
    }
  });

const satelliteBasemapSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/u),
    label: z.string().min(1).max(80),
    tileUrls: z
      .array(
        endpointSchema.refine(
          (value) =>
            value.includes('{quadkey}') ||
            (value.includes('{z}') && value.includes('{x}') && value.includes('{y}')),
          'Satellite basemap endpoint must contain {quadkey} or {z}, {x}, and {y}.',
        ),
      )
      .min(1)
      .max(4),
    tileSize: z.union([z.literal(256), z.literal(512)]),
    attribution: safeAttributionSchema,
  })
  .strict();

const pointFeaturesSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/u),
    label: z.string().min(1).max(80),
    releaseCatalogUrl: endpointSchema,
    archiveUrlTemplate: endpointSchema.refine(
      (value) => value.includes('{release}'),
      'Point-feature archive endpoint must contain {release}.',
    ),
    sourceLayers: z
      .object({
        water: z.string().min(1),
        land: z.string().min(1),
      })
      .strict(),
    attribution: safeAttributionSchema,
  })
  .strict();

const skiRunsSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/u),
    label: z.string().min(1).max(80),
    releaseCatalogUrl: endpointSchema,
    archiveUrlTemplate: endpointSchema.refine(
      (value) => value.includes('{release}'),
      'Ski-run archive endpoint must contain {release}.',
    ),
    attribution: safeAttributionSchema,
  })
  .strict();

const mapProviderConfigurationInputSchema = z
  .object({
    schemaVersion: z.literal(2),
    vector: z
      .object({
        id: z.string().regex(/^[a-z0-9-]+$/u),
        label: z.string().min(1).max(80),
        tileJsonUrl: endpointSchema,
        glyphsUrl: endpointSchema.refine(
          (value) => value.includes('{fontstack}') && value.includes('{range}'),
          'Glyph endpoint must contain {fontstack} and {range}.',
        ),
        attribution: safeAttributionSchema,
        sourceLayers: sourceLayerMappingSchema,
      })
      .strict(),
    detailVector: detailVectorSchema,
    terrain: z
      .object({
        id: z.string().regex(/^[a-z0-9-]+$/u),
        label: z.string().min(1).max(80),
        tileUrl: endpointSchema.refine(
          (value) =>
            value.includes('{z}') && value.includes('{x}') && value.includes('{y}'),
          'Terrain endpoint must contain {z}, {x}, and {y}.',
        ),
        encoding: z.enum(['mapbox', 'terrarium']),
        tileSize: z.union([z.literal(256), z.literal(512)]),
        minZoom: z.number().int().min(0).max(22),
        maxZoom: z.number().int().min(0).max(22),
        attribution: safeAttributionSchema,
        exaggeration: z.number().min(1).max(2),
        overlays: z
          .object({
            contourMinZoom: z.number().int().min(0).max(22),
            contourMaxZoom: z.number().int().min(0).max(22),
            contourCacheSize: z.number().int().min(8).max(128),
          })
          .strict(),
      })
      .strict()
      .superRefine((terrain, context) => {
        if (terrain.maxZoom <= terrain.minZoom) {
          context.addIssue({
            code: 'custom',
            message: 'Terrain maxZoom must be greater than minZoom.',
            path: ['maxZoom'],
          });
        }
        if (terrain.overlays.contourMaxZoom < terrain.overlays.contourMinZoom) {
          context.addIssue({
            code: 'custom',
            message: 'Contour maxZoom must not be less than contourMinZoom.',
            path: ['overlays', 'contourMaxZoom'],
          });
        }
        if (terrain.overlays.contourMaxZoom > terrain.maxZoom) {
          context.addIssue({
            code: 'custom',
            message: 'Contour maxZoom must not exceed the terrain provider maxZoom.',
            path: ['overlays', 'contourMaxZoom'],
          });
        }
      }),
    satellite: z
      .object({
        id: z.string().regex(/^[a-z0-9-]+$/u),
        label: z.string().min(1).max(80),
        searchUrl: endpointSchema,
        collections: z
          .object({
            L1C: z.string().min(1).max(80),
            L2A: z.string().min(1).max(80),
          })
          .strict()
          .refine((collections) => collections.L1C !== collections.L2A, {
            message: 'Satellite collections must be distinct.',
          }),
        attribution: z.string().trim().min(1).max(200),
        maximumPages: z.number().int().min(1).max(10),
        renderer: z
          .object({
            id: z.string().regex(/^[a-z0-9-]+$/u),
            cachePartition: z.enum(['none', 'application-origin']),
            tileUrlTemplate: endpointSchema.refine(
              (value) =>
                value.includes('{z}') &&
                value.includes('{x}') &&
                value.includes('{y}') &&
                value.includes('{itemUrl}') &&
                value.includes('{reflectanceMax}') &&
                value.includes('{gamma}') &&
                value.includes('{saturation}'),
              'Satellite renderer endpoint must contain map, item, and rendering-tuning tokens.',
            ),
            tileSize: z.union([z.literal(256), z.literal(512)]),
            minZoom: z.number().int().min(0).max(22),
            maxZoom: z.number().int().min(0).max(22),
            attribution: safeAttributionSchema,
          })
          .strict()
          .refine((renderer) => renderer.maxZoom > renderer.minZoom, {
            message: 'Satellite renderer maxZoom must be greater than minZoom.',
            path: ['maxZoom'],
          }),
      })
      .strict(),
    satelliteBasemap: satelliteBasemapSchema.default(defaultSatelliteBasemap),
    bingSatelliteBasemap: satelliteBasemapSchema.default(defaultBingSatelliteBasemap),
    esriSatelliteBasemap: satelliteBasemapSchema.default(defaultEsriSatelliteBasemap),
    naprOrthophoto: z
      .object({
        id: z.string().regex(/^[a-z0-9-]+$/u),
        label: z.string().min(1).max(80),
        sources: z
          .object({
            national2016To2017: boundedRasterSourceSchema,
            westernGeorgia2020: boundedRasterSourceSchema,
            kutaisi2020: boundedRasterSourceSchema,
            racha2025: boundedRasterSourceSchema,
          })
          .strict(),
        attribution: safeAttributionSchema,
      })
      .strict()
      .default(defaultNaprOrthophoto),
    sovietTopographicMap: z
      .object({
        id: z.string().regex(/^[a-z0-9-]+$/u),
        label: z.string().min(1).max(80),
        sources: z
          .object({
            nationwide25k: boundedRasterSourceSchema,
            detailed10k: boundedRasterSourceSchema,
          })
          .strict(),
        attribution: safeAttributionSchema,
      })
      .strict()
      .default(defaultSovietTopographicMap),
    pointFeatures: pointFeaturesSchema.default(defaultPointFeatures),
    skiRuns: skiRunsSchema.default(defaultSkiRuns),
    policy: z
      .object({
        requestTimeoutMs: z.number().int().min(1_000).max(30_000),
        equivalentErrorWindowMs: z.number().int().min(1_000).max(60_000),
      })
      .strict(),
  })
  .strict()
  // Both archives share one `pmtiles` protocol keyed by these IDs.
  .refine((input) => input.pointFeatures.id !== input.skiRuns.id, {
    message: 'Point-feature and ski-run archives need distinct IDs.',
    path: ['skiRuns', 'id'],
  });

interface BoundedRasterSource {
  readonly tileUrls: readonly string[];
  readonly tileSize: 256 | 512;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly bounds: readonly [number, number, number, number];
}

interface StaticSatelliteBasemap {
  readonly id: string;
  readonly label: string;
  readonly tileUrls: readonly string[];
  readonly tileSize: 256 | 512;
  readonly attribution: string;
}

interface DetailVectorConfiguration {
  readonly id: string;
  readonly label: string;
  readonly tileJsonUrl: string;
  readonly attribution: string;
  readonly sourceLayers: {
    readonly land: string;
    readonly buildings: string;
    readonly streets: string;
  };
}

interface MapProviderConfigurationInput {
  readonly schemaVersion: 2;
  readonly vector: {
    readonly id: string;
    readonly label: string;
    readonly tileJsonUrl: string;
    readonly glyphsUrl: string;
    readonly attribution: string;
    readonly sourceLayers: {
      readonly landcover: string;
      readonly landuse: string;
      readonly parks: string;
      readonly water: string;
      readonly waterways: string;
      readonly boundaries: string;
      readonly transportation: string;
      readonly transportationNames: string;
      readonly peaks: string;
      readonly pois: string;
      readonly places: string;
      readonly waterNames: string;
    };
  };
  readonly detailVector: DetailVectorConfiguration;
  readonly terrain: {
    readonly id: string;
    readonly label: string;
    readonly tileUrl: string;
    readonly encoding: 'mapbox' | 'terrarium';
    readonly tileSize: 256 | 512;
    readonly minZoom: number;
    readonly maxZoom: number;
    readonly attribution: string;
    readonly exaggeration: number;
    readonly overlays: {
      readonly contourMinZoom: number;
      readonly contourMaxZoom: number;
      readonly contourCacheSize: number;
    };
  };
  readonly satellite: {
    readonly id: string;
    readonly label: string;
    readonly searchUrl: string;
    readonly collections: {
      readonly L1C: string;
      readonly L2A: string;
    };
    readonly attribution: string;
    readonly maximumPages: number;
    readonly renderer: {
      readonly id: string;
      readonly cachePartition: 'none' | 'application-origin';
      readonly tileUrlTemplate: string;
      readonly tileSize: 256 | 512;
      readonly minZoom: number;
      readonly maxZoom: number;
      readonly attribution: string;
    };
  };
  readonly satelliteBasemap: StaticSatelliteBasemap;
  readonly bingSatelliteBasemap: StaticSatelliteBasemap;
  readonly esriSatelliteBasemap: StaticSatelliteBasemap;
  readonly naprOrthophoto: {
    readonly id: string;
    readonly label: string;
    readonly sources: {
      readonly national2016To2017: BoundedRasterSource;
      readonly westernGeorgia2020: BoundedRasterSource;
      readonly kutaisi2020: BoundedRasterSource;
      readonly racha2025: BoundedRasterSource;
    };
    readonly attribution: string;
  };
  readonly sovietTopographicMap: {
    readonly id: string;
    readonly label: string;
    readonly sources: {
      readonly nationwide25k: BoundedRasterSource;
      readonly detailed10k: BoundedRasterSource;
    };
    readonly attribution: string;
  };
  readonly pointFeatures: {
    readonly id: string;
    readonly label: string;
    readonly releaseCatalogUrl: string;
    readonly archiveUrlTemplate: string;
    readonly sourceLayers: {
      readonly water: string;
      readonly land: string;
    };
    readonly attribution: string;
  };
  readonly skiRuns: {
    readonly id: string;
    readonly label: string;
    readonly releaseCatalogUrl: string;
    readonly archiveUrlTemplate: string;
    readonly attribution: string;
  };
  readonly policy: {
    readonly requestTimeoutMs: number;
    readonly equivalentErrorWindowMs: number;
  };
}

export type MapProviderConfiguration = MapProviderConfigurationInput;

export type MapProviderConfigurationResult =
  | { readonly status: 'valid'; readonly value: MapProviderConfiguration }
  | { readonly status: 'invalid'; readonly message: string };

interface MapProviderConfigurationSummary {
  readonly schemaVersion: 2;
  readonly vectorId: string;
  readonly vectorOrigin: string;
  readonly detailVectorId: string;
  readonly detailVectorOrigin: string;
  readonly terrainId: string;
  readonly terrainOrigin: string;
  readonly satelliteId: string;
  readonly satelliteOrigin: string;
  readonly satelliteRendererId: string;
  readonly satelliteRendererOrigin: string;
  readonly satelliteBasemapId: string;
  readonly satelliteBasemapOrigins: readonly string[];
  readonly bingSatelliteBasemapId: string;
  readonly bingSatelliteBasemapOrigins: readonly string[];
  readonly esriSatelliteBasemapId: string;
  readonly esriSatelliteBasemapOrigins: readonly string[];
  readonly naprOrthophotoId: string;
  readonly naprOrthophotoOrigins: readonly string[];
  readonly sovietTopographicMapId: string;
  readonly sovietTopographicMapOrigins: readonly string[];
  readonly pointFeaturesId: string;
  readonly pointFeaturesOrigin: string;
  readonly skiRunsId: string;
  readonly skiRunsOrigin: string;
}

/** Anonymous, credential-free provider defaults used when no public override is supplied. */
export const defaultMapProviderConfigurationInput = {
  schemaVersion: 2,
  vector: {
    id: 'openfreemap-openmaptiles',
    label: 'OpenFreeMap',
    tileJsonUrl: 'https://tiles.openfreemap.org/planet',
    glyphsUrl: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    attribution:
      '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/" target="_blank">© OpenMapTiles</a>',
    sourceLayers: {
      landcover: 'landcover',
      landuse: 'landuse',
      parks: 'park',
      water: 'water',
      waterways: 'waterway',
      boundaries: 'boundary',
      transportation: 'transportation',
      transportationNames: 'transportation_name',
      peaks: 'mountain_peak',
      pois: 'poi',
      places: 'place',
      waterNames: 'water_name',
    },
  },
  detailVector: {
    id: 'osm-shortbread-v1',
    label: 'OSM Shortbread',
    tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
    attribution:
      '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>',
    sourceLayers: {
      land: 'land',
      buildings: 'buildings',
      streets: 'streets',
    },
  },
  terrain: {
    id: 'mapterhorn',
    label: 'Mapterhorn',
    tileUrl: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
    encoding: 'terrarium',
    tileSize: 512,
    minZoom: 0,
    maxZoom: 12,
    attribution:
      '<a href="https://mapterhorn.com/attribution" target="_blank">© Mapterhorn</a>, <a href="https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM" target="_blank">Copernicus GLO-30 DEM</a>: DLR e.V. 2010-2014, Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA',
    exaggeration: 1.15,
    overlays: {
      contourMinZoom: 11,
      contourMaxZoom: 12,
      contourCacheSize: 32,
    },
  },
  satellite: {
    id: 'earth-search-v1',
    label: 'Earth Search',
    searchUrl: 'https://earth-search.aws.element84.com/v1/search',
    collections: {
      L1C: 'sentinel-2-l1c',
      L2A: 'sentinel-2-l2a',
    },
    attribution: 'Copernicus Sentinel data · Earth Search / Element 84',
    maximumPages: 10,
    renderer: {
      id: 'titiler-demo-stac-rgb',
      cachePartition: 'application-origin',
      tileUrlTemplate:
        'https://titiler.xyz/stac/tiles/WebMercatorQuad/{z}/{x}/{y}.webp?url={itemUrl}&assets=red&assets=green&assets=blue&asset_as_band=true&rescale=0%2C{reflectanceMax}&rescale=0%2C{reflectanceMax}&rescale=0%2C{reflectanceMax}&color_formula=Gamma%20RGB%20{gamma}%2C%20Saturation%20{saturation}&resampling=bilinear&reproject=bilinear',
      tileSize: 256,
      minZoom: 5,
      // Sentinel-2's 10 m visual resolution is already reached around z14 in Georgia.
      // MapLibre overzooms this level instead of multiplying equivalent tile requests.
      maxZoom: 14,
      attribution: 'Copernicus Sentinel data · Earth Search / Element 84',
    },
  },
  satelliteBasemap: defaultSatelliteBasemap,
  bingSatelliteBasemap: defaultBingSatelliteBasemap,
  esriSatelliteBasemap: defaultEsriSatelliteBasemap,
  naprOrthophoto: defaultNaprOrthophoto,
  sovietTopographicMap: defaultSovietTopographicMap,
  pointFeatures: defaultPointFeatures,
  skiRuns: defaultSkiRuns,
  policy: {
    requestTimeoutMs: 15_000,
    equivalentErrorWindowMs: 10_000,
  },
} as const satisfies MapProviderConfigurationInput;

function resolveEndpoint(value: string, baseUrl: string): string {
  return new URL(value, baseUrl)
    .toString()
    .replaceAll('%7B', '{')
    .replaceAll('%7D', '}');
}

/** Validates provider input and resolves application-relative endpoints against `baseUrl`. */
export function parseMapProviderConfiguration(
  input: unknown,
  baseUrl: string,
): MapProviderConfiguration {
  const parsed = mapProviderConfigurationInputSchema.parse(input);
  return {
    ...parsed,
    vector: {
      ...parsed.vector,
      tileJsonUrl: resolveEndpoint(parsed.vector.tileJsonUrl, baseUrl),
      glyphsUrl: resolveEndpoint(parsed.vector.glyphsUrl, baseUrl),
    },
    detailVector: {
      ...parsed.detailVector,
      tileJsonUrl: resolveEndpoint(parsed.detailVector.tileJsonUrl, baseUrl),
    },
    terrain: {
      ...parsed.terrain,
      tileUrl: resolveEndpoint(parsed.terrain.tileUrl, baseUrl),
    },
    satellite: {
      ...parsed.satellite,
      searchUrl: resolveEndpoint(parsed.satellite.searchUrl, baseUrl),
      renderer: {
        ...parsed.satellite.renderer,
        tileUrlTemplate: resolveEndpoint(
          parsed.satellite.renderer.tileUrlTemplate,
          baseUrl,
        ),
      },
    },
    satelliteBasemap: {
      ...parsed.satelliteBasemap,
      tileUrls: parsed.satelliteBasemap.tileUrls.map((tileUrl) =>
        resolveEndpoint(tileUrl, baseUrl),
      ),
    },
    bingSatelliteBasemap: {
      ...parsed.bingSatelliteBasemap,
      tileUrls: parsed.bingSatelliteBasemap.tileUrls.map((tileUrl) =>
        resolveEndpoint(tileUrl, baseUrl),
      ),
    },
    esriSatelliteBasemap: {
      ...parsed.esriSatelliteBasemap,
      tileUrls: parsed.esriSatelliteBasemap.tileUrls.map((tileUrl) =>
        resolveEndpoint(tileUrl, baseUrl),
      ),
    },
    naprOrthophoto: {
      ...parsed.naprOrthophoto,
      sources: {
        national2016To2017: {
          ...parsed.naprOrthophoto.sources.national2016To2017,
          tileUrls: parsed.naprOrthophoto.sources.national2016To2017.tileUrls.map(
            (tileUrl) => resolveEndpoint(tileUrl, baseUrl),
          ),
        },
        westernGeorgia2020: {
          ...parsed.naprOrthophoto.sources.westernGeorgia2020,
          tileUrls: parsed.naprOrthophoto.sources.westernGeorgia2020.tileUrls.map(
            (tileUrl) => resolveEndpoint(tileUrl, baseUrl),
          ),
        },
        kutaisi2020: {
          ...parsed.naprOrthophoto.sources.kutaisi2020,
          tileUrls: parsed.naprOrthophoto.sources.kutaisi2020.tileUrls.map((tileUrl) =>
            resolveEndpoint(tileUrl, baseUrl),
          ),
        },
        racha2025: {
          ...parsed.naprOrthophoto.sources.racha2025,
          tileUrls: parsed.naprOrthophoto.sources.racha2025.tileUrls.map((tileUrl) =>
            resolveEndpoint(tileUrl, baseUrl),
          ),
        },
      },
    },
    sovietTopographicMap: {
      ...parsed.sovietTopographicMap,
      sources: {
        nationwide25k: {
          ...parsed.sovietTopographicMap.sources.nationwide25k,
          tileUrls: parsed.sovietTopographicMap.sources.nationwide25k.tileUrls.map(
            (tileUrl) => resolveEndpoint(tileUrl, baseUrl),
          ),
        },
        detailed10k: {
          ...parsed.sovietTopographicMap.sources.detailed10k,
          tileUrls: parsed.sovietTopographicMap.sources.detailed10k.tileUrls.map(
            (tileUrl) => resolveEndpoint(tileUrl, baseUrl),
          ),
        },
      },
    },
    pointFeatures: {
      ...parsed.pointFeatures,
      releaseCatalogUrl: resolveEndpoint(
        parsed.pointFeatures.releaseCatalogUrl,
        baseUrl,
      ),
      archiveUrlTemplate: resolveEndpoint(
        parsed.pointFeatures.archiveUrlTemplate,
        baseUrl,
      ),
    },
    skiRuns: {
      ...parsed.skiRuns,
      releaseCatalogUrl: resolveEndpoint(parsed.skiRuns.releaseCatalogUrl, baseUrl),
      archiveUrlTemplate: resolveEndpoint(parsed.skiRuns.archiveUrlTemplate, baseUrl),
    },
  };
}

/**
 * Loads the optional serialized Vite override and fails closed with a payload-safe
 * message. The returned error never echoes provider URLs or configuration contents.
 *
 * With `useLocalSkiRuns` (Vite development), ski runs come from the archive the dev
 * server serves under `__ski-map/` unless the override configures `skiRuns` itself.
 */
export function loadMapProviderConfiguration(
  serializedOverride: string | undefined,
  baseUrl: string,
  options: { readonly useLocalSkiRuns?: boolean } = {},
): MapProviderConfigurationResult {
  try {
    const hasOverride =
      serializedOverride !== undefined && serializedOverride.trim() !== '';
    const input: unknown = hasOverride
      ? JSON.parse(serializedOverride)
      : defaultMapProviderConfigurationInput;
    const configuration = parseMapProviderConfiguration(input, baseUrl);
    const overridesSkiRuns =
      hasOverride && typeof input === 'object' && input !== null && 'skiRuns' in input;
    if (options.useLocalSkiRuns !== true || overridesSkiRuns) {
      return { status: 'valid', value: configuration };
    }
    return {
      status: 'valid',
      value: {
        ...configuration,
        skiRuns: {
          ...configuration.skiRuns,
          // No leading slash: the paths stay under Vite's `base`.
          releaseCatalogUrl: resolveEndpoint('__ski-map/latest.json', baseUrl),
          archiveUrlTemplate: resolveEndpoint(
            '__ski-map/runs/{release}.pmtiles',
            baseUrl,
          ),
        },
      },
    };
  } catch (error) {
    const issueCount = error instanceof z.ZodError ? error.issues.length : 1;
    return {
      status: 'invalid',
      message: `Map provider configuration is invalid (${String(issueCount)} validation issue${issueCount === 1 ? '' : 's'}). Check the public VITE_MAP_PROVIDER_CONFIGURATION setting.`,
    };
  }
}

/** Reduces provider configuration to identifiers and origins safe for diagnostics. */
export function summarizeMapProviderConfiguration(
  configuration: MapProviderConfiguration,
): MapProviderConfigurationSummary {
  return {
    schemaVersion: 2,
    vectorId: configuration.vector.id,
    vectorOrigin: new URL(configuration.vector.tileJsonUrl).origin,
    detailVectorId: configuration.detailVector.id,
    detailVectorOrigin: new URL(configuration.detailVector.tileJsonUrl).origin,
    terrainId: configuration.terrain.id,
    terrainOrigin: new URL(configuration.terrain.tileUrl).origin,
    satelliteId: configuration.satellite.id,
    satelliteOrigin: new URL(configuration.satellite.searchUrl).origin,
    satelliteRendererId: configuration.satellite.renderer.id,
    satelliteRendererOrigin: new URL(configuration.satellite.renderer.tileUrlTemplate)
      .origin,
    satelliteBasemapId: configuration.satelliteBasemap.id,
    satelliteBasemapOrigins: [
      ...new Set(
        configuration.satelliteBasemap.tileUrls.map(
          (tileUrl) => new URL(tileUrl).origin,
        ),
      ),
    ],
    bingSatelliteBasemapId: configuration.bingSatelliteBasemap.id,
    bingSatelliteBasemapOrigins: [
      ...new Set(
        configuration.bingSatelliteBasemap.tileUrls.map(
          (tileUrl) => new URL(tileUrl).origin,
        ),
      ),
    ],
    esriSatelliteBasemapId: configuration.esriSatelliteBasemap.id,
    esriSatelliteBasemapOrigins: [
      ...new Set(
        configuration.esriSatelliteBasemap.tileUrls.map(
          (tileUrl) => new URL(tileUrl).origin,
        ),
      ),
    ],
    naprOrthophotoId: configuration.naprOrthophoto.id,
    naprOrthophotoOrigins: [
      ...new Set(
        Object.values(configuration.naprOrthophoto.sources).flatMap((source) =>
          source.tileUrls.map((tileUrl) => new URL(tileUrl).origin),
        ),
      ),
    ],
    sovietTopographicMapId: configuration.sovietTopographicMap.id,
    sovietTopographicMapOrigins: [
      ...new Set(
        Object.values(configuration.sovietTopographicMap.sources).flatMap((source) =>
          source.tileUrls.map((tileUrl) => new URL(tileUrl).origin),
        ),
      ),
    ],
    pointFeaturesId: configuration.pointFeatures.id,
    pointFeaturesOrigin: new URL(configuration.pointFeatures.archiveUrlTemplate).origin,
    skiRunsId: configuration.skiRuns.id,
    skiRunsOrigin: new URL(configuration.skiRuns.archiveUrlTemplate).origin,
  };
}
