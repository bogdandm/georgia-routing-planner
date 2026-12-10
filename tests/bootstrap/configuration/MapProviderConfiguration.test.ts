import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  defaultMapProviderConfigurationInput,
  loadMapProviderConfiguration,
  parseMapProviderConfiguration,
  summarizeMapProviderConfiguration,
} from '@/bootstrap/configuration/MapProviderConfiguration';

const baseUrl = 'https://example.test/georgia-routing-planner/';
const devBaseUrl = 'http://localhost:5184/trails/';
const hostedSkiRuns = {
  id: 'ski-runs',
  label: 'OpenSkiData',
  releaseCatalogUrl:
    'https://pnyhktwpwxjydihrqrok.supabase.co/storage/v1/object/public/ski-map-data/latest.json',
  archiveUrlTemplate:
    'https://pnyhktwpwxjydihrqrok.supabase.co/storage/v1/object/public/ski-map-data/runs/{release}.pmtiles',
};

describe('MapProviderConfiguration', () => {
  it('parses the production-shaped configuration and exposes a safe summary', () => {
    const configuration = parseMapProviderConfiguration(
      defaultMapProviderConfigurationInput,
      baseUrl,
    );

    expect(configuration.vector.sourceLayers.transportation).toBe('transportation');
    expect(configuration.schemaVersion).toBe(2);
    expect(configuration.detailVector).toEqual({
      id: 'osm-shortbread-v1',
      label: 'OSM Shortbread',
      tileJsonUrl: 'https://vector.openstreetmap.org/shortbread_v1/tilejson.json',
      attribution:
        '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>',
      sourceLayers: { land: 'land', buildings: 'buildings', streets: 'streets' },
    });
    expect(configuration.terrain).toMatchObject({
      id: 'mapterhorn',
      tileUrl: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
      encoding: 'terrarium',
      tileSize: 512,
      minZoom: 0,
      maxZoom: 12,
      overlays: {
        contourMinZoom: 11,
        contourMaxZoom: 12,
        contourCacheSize: 32,
      },
    });
    expect(configuration.terrain).not.toHaveProperty('filter');
    expect(configuration.terrain.attribution).toContain('© Mapterhorn');
    expect(configuration.terrain.attribution).toContain(
      'provided under COPERNICUS by the European Union and ESA',
    );
    expect(configuration.satellite).toMatchObject({
      id: 'earth-search-v1',
      collections: { L1C: 'sentinel-2-l1c', L2A: 'sentinel-2-l2a' },
      maximumPages: 10,
      renderer: { maxZoom: 14 },
    });
    expect(configuration.satelliteBasemap).toEqual({
      id: 'google-satellite',
      label: 'Google satellite imagery',
      tileUrls: [
        'https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        'https://mt2.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        'https://mt3.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
      ],
      tileSize: 256,
      attribution: '<a href="https://www.google.com/maps" target="_blank">© Google</a>',
    });
    expect(configuration.bingSatelliteBasemap).toEqual({
      id: 'bing-satellite',
      label: 'Bing aerial imagery',
      tileUrls: [
        'https://ecn.t0.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
        'https://ecn.t1.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
        'https://ecn.t2.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
        'https://ecn.t3.tiles.virtualearth.net/tiles/a{quadkey}.jpeg?g=1&mkt=en-US&n=z',
      ],
      tileSize: 256,
      attribution:
        '<a href="https://www.microsoft.com/maps/product/terms.html" target="_blank">© Microsoft Bing</a>',
    });
    expect(configuration.esriSatelliteBasemap).toEqual({
      id: 'esri-satellite',
      label: 'Esri World Imagery',
      tileUrls: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      attribution:
        '<a href="https://www.esri.com/" target="_blank">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
    });
    expect(configuration.naprOrthophoto).toEqual({
      id: 'napr-orthophoto',
      label: 'NAPR orthophoto mosaic',
      sources: {
        national2016To2017: {
          tileUrls: [
            'https://nt0.napr.gov.ge/NGCache?x={x}&y={y}&z={z}&l=ORTHO_GEORGIA_4',
          ],
          tileSize: 256,
          minZoom: 0,
          maxZoom: 19,
          bounds: [
            39.854887835932935, 40.95043078335194, 46.811064678938735,
            43.68599206966364,
          ],
        },
        westernGeorgia2020: {
          tileUrls: [
            'https://mp.napr.gov.ge/ORTHO_2020_DASAVLETI/wmts/ORTHO_2020_DASAVLETI/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
          ],
          tileSize: 256,
          minZoom: 0,
          maxZoom: 19,
          bounds: [
            41.397448792721505, 41.5288960450433, 43.455051840654676,
            42.815072774303644,
          ],
        },
        kutaisi2020: {
          tileUrls: [
            'https://mp.napr.gov.ge/ORTHO_2020_KUTAISI/wmts/ORTHO_2020_KUTAISI/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
          ],
          tileSize: 256,
          minZoom: 0,
          maxZoom: 20,
          bounds: [
            42.598257144482105, 42.211097128103006, 42.74659092533837,
            42.29503776969293,
          ],
        },
        racha2025: {
          tileUrls: [
            'https://mp.napr.gov.ge/ORTHO_2025_BLK4/wmts/ORTHO_2025_BLK4/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
          ],
          tileSize: 256,
          minZoom: 0,
          maxZoom: 19,
          bounds: [
            41.496791459122655, 41.9954418326647, 43.67097971829147, 43.16476392114931,
          ],
        },
      },
      attribution:
        'Imagery: <a href="https://maps.gov.ge/" target="_blank">National Agency of Public Registry (NAPR), orthophotos 2016–2017, 2020, and 2025</a>',
    });
    expect(configuration.sovietTopographicMap).toEqual({
      id: 'soviet-topographic',
      label: 'Soviet topographic maps',
      sources: {
        nationwide25k: {
          tileUrls: [
            'https://mp.napr.gov.ge/TOPO_25k_1953-2004/wmts/TOPO_25000_1953-2004/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
          ],
          tileSize: 256,
          minZoom: 0,
          maxZoom: 16,
          bounds: [
            39.97466826053387, 40.82104762068601, 46.92637978480328, 43.802903144991,
          ],
        },
        detailed10k: {
          tileUrls: [
            'https://mp.napr.gov.ge/TOPO_10k_1952_2007/wmts/TOPO_10000_1952_2007/GLOBAL_MERCATOR/{z}/{x}/{y}.png',
          ],
          tileSize: 256,
          minZoom: 0,
          maxZoom: 17,
          bounds: [
            41.59260724154067, 40.94360901669176, 46.86812724513158, 42.46084232353987,
          ],
        },
      },
      attribution:
        'Topographic maps: <a href="https://nsdi.gov.ge/en/geoportal?layers=1%3A112%2C1%3A113%2C2%3A112%2C2%3A113%2C3%3A112%2C3%3A113" target="_blank">National Agency of Public Registry (NAPR) / NSDI, Soviet-era scans 1:10,000 and 1:25,000</a>',
    });
    expect(summarizeMapProviderConfiguration(configuration)).toEqual({
      schemaVersion: 2,
      vectorId: 'openfreemap-openmaptiles',
      vectorOrigin: 'https://tiles.openfreemap.org',
      detailVectorId: 'osm-shortbread-v1',
      detailVectorOrigin: 'https://vector.openstreetmap.org',
      terrainId: 'mapterhorn',
      terrainOrigin: 'https://tiles.mapterhorn.com',
      satelliteId: 'earth-search-v1',
      satelliteOrigin: 'https://earth-search.aws.element84.com',
      satelliteRendererId: 'titiler-demo-stac-rgb',
      satelliteRendererOrigin: 'https://titiler.xyz',
      satelliteBasemapId: 'google-satellite',
      satelliteBasemapOrigins: [
        'https://mt0.google.com',
        'https://mt1.google.com',
        'https://mt2.google.com',
        'https://mt3.google.com',
      ],
      bingSatelliteBasemapId: 'bing-satellite',
      bingSatelliteBasemapOrigins: [
        'https://ecn.t0.tiles.virtualearth.net',
        'https://ecn.t1.tiles.virtualearth.net',
        'https://ecn.t2.tiles.virtualearth.net',
        'https://ecn.t3.tiles.virtualearth.net',
      ],
      esriSatelliteBasemapId: 'esri-satellite',
      esriSatelliteBasemapOrigins: ['https://server.arcgisonline.com'],
      naprOrthophotoId: 'napr-orthophoto',
      naprOrthophotoOrigins: ['https://nt0.napr.gov.ge', 'https://mp.napr.gov.ge'],
      sovietTopographicMapId: 'soviet-topographic',
      sovietTopographicMapOrigins: ['https://mp.napr.gov.ge'],
      pointFeaturesId: 'overture-base',
      pointFeaturesOrigin:
        'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com',
      skiRunsId: 'ski-runs',
      skiRunsOrigin: 'https://pnyhktwpwxjydihrqrok.supabase.co',
    });
    expect(configuration.skiRuns).toMatchObject(hostedSkiRuns);
    for (const credit of [
      'OpenSkiData / OpenSkiMap.org',
      '© OpenStreetMap contributors',
      'Skimap.org',
      "Who's On First",
      '© Mapterhorn',
      'ODbL',
    ]) {
      expect(configuration.skiRuns.attribution).toContain(credit);
    }
  });

  it('documents exactly the hosted defaults in the example configuration', () => {
    // Vitest runs from the repository root.
    const example: unknown = JSON.parse(
      readFileSync('docs/map-provider-configuration.example.json', 'utf8'),
    );

    expect(parseMapProviderConfiguration(example, baseUrl)).toEqual(
      parseMapProviderConfiguration(defaultMapProviderConfigurationInput, baseUrl),
    );
  });

  it('defaults ski runs for existing external configuration', () => {
    const input = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    delete input.skiRuns;

    expect(parseMapProviderConfiguration(input, baseUrl).skiRuns).toMatchObject(
      hostedSkiRuns,
    );
  });

  it('reads ski runs from the Vite dev server unless the override configures them', () => {
    const withoutSkiRuns = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    delete withoutSkiRuns.skiRuns;
    const localSkiRuns = {
      releaseCatalogUrl: 'http://localhost:5184/trails/__ski-map/latest.json',
      archiveUrlTemplate:
        'http://localhost:5184/trails/__ski-map/runs/{release}.pmtiles',
    };
    const dev = { useLocalSkiRuns: true };

    for (const override of [undefined, '', '  ', JSON.stringify(withoutSkiRuns)]) {
      const result = loadMapProviderConfiguration(override, devBaseUrl, dev);
      expect(result.status).toBe('valid');
      if (result.status !== 'valid') continue;
      expect(result.value.skiRuns).toMatchObject({
        ...localSkiRuns,
        id: 'ski-runs',
        label: 'OpenSkiData',
      });
      expect(result.value.skiRuns.attribution).toContain('OpenSkiData');
    }

    const hosted = loadMapProviderConfiguration(undefined, devBaseUrl);
    expect(hosted.status === 'valid' && hosted.value.skiRuns).toMatchObject(
      hostedSkiRuns,
    );

    const explicit = {
      ...withoutSkiRuns,
      skiRuns: {
        ...hostedSkiRuns,
        releaseCatalogUrl: 'https://ski.example.test/latest.json',
        archiveUrlTemplate: 'https://ski.example.test/runs/{release}.pmtiles',
        attribution: 'OpenSkiData',
      },
    };
    const configured = loadMapProviderConfiguration(
      JSON.stringify(explicit),
      devBaseUrl,
      dev,
    );
    expect(configured.status === 'valid' && configured.value.skiRuns).toMatchObject({
      releaseCatalogUrl: 'https://ski.example.test/latest.json',
      archiveUrlTemplate: 'https://ski.example.test/runs/{release}.pmtiles',
    });

    const invalid = loadMapProviderConfiguration(
      JSON.stringify({
        ...explicit,
        skiRuns: {
          ...explicit.skiRuns,
          archiveUrlTemplate: 'http://ski.test/a.pmtiles',
        },
      }),
      devBaseUrl,
      dev,
    );
    expect(invalid.status).toBe('invalid');
  });

  it('defaults Overture point features and keeps the release token of the archive URL', () => {
    const input = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    delete input.pointFeatures;

    const configuration = parseMapProviderConfiguration(input, baseUrl);

    expect(configuration.pointFeatures.archiveUrlTemplate).toBe(
      'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/{release}/base.pmtiles',
    );
  });

  it('defaults all static satellite basemaps for existing external configuration', () => {
    const input = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    delete input.satelliteBasemap;
    delete input.bingSatelliteBasemap;
    delete input.esriSatelliteBasemap;

    const configuration = parseMapProviderConfiguration(input, baseUrl);

    expect(configuration.satelliteBasemap.tileUrls).toHaveLength(4);
    expect(configuration.satelliteBasemap.id).toBe('google-satellite');
    expect(configuration.bingSatelliteBasemap.id).toBe('bing-satellite');
    expect(configuration.esriSatelliteBasemap.id).toBe('esri-satellite');
  });

  it('defaults NAPR orthophoto for existing schema-v2 external configuration', () => {
    const input = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    delete input.naprOrthophoto;

    const configuration = parseMapProviderConfiguration(input, baseUrl);

    expect(configuration.naprOrthophoto.sources.kutaisi2020.maxZoom).toBe(20);
  });

  it('defaults Soviet topographic maps for existing schema-v2 external configuration', () => {
    const input = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    delete input.sovietTopographicMap;

    const configuration = parseMapProviderConfiguration(input, baseUrl);

    expect(configuration.sovietTopographicMap.sources.nationwide25k.maxZoom).toBe(16);
    expect(configuration.sovietTopographicMap.sources.detailed10k.maxZoom).toBe(17);
  });

  it('resolves fixture endpoints under a GitHub Pages-style base path', () => {
    const input = structuredClone(defaultMapProviderConfigurationInput) as unknown as {
      vector: {
        tileJsonUrl: string;
        glyphsUrl: string;
      };
      detailVector: { tileJsonUrl: string };
      terrain: { tileUrl: string };
      satellite: { searchUrl: string };
      satelliteBasemap: { tileUrls: string[] };
      bingSatelliteBasemap: { tileUrls: string[] };
      esriSatelliteBasemap: { tileUrls: string[] };
      naprOrthophoto: {
        sources: Record<string, { tileUrls: string[] }>;
      };
      sovietTopographicMap: {
        sources: Record<string, { tileUrls: string[] }>;
      };
    };
    input.vector.tileJsonUrl = './fixtures/vector/tiles.json';
    input.vector.glyphsUrl = './fixtures/fonts/{fontstack}/{range}.pbf';
    input.detailVector.tileJsonUrl = './fixtures/detail-vector/tilejson.json';
    input.terrain.tileUrl = './fixtures/terrain/{z}/{x}/{y}.png';
    input.satellite.searchUrl = './fixtures/stac/search';
    input.satelliteBasemap.tileUrls = [
      './fixtures/satellite/{z}/{x}/{y}.jpg',
      './fixtures/satellite/{z}/{x}/{y}.jpg',
    ];
    input.bingSatelliteBasemap.tileUrls = [
      './fixtures/bing/{quadkey}.jpg',
      './fixtures/bing/{quadkey}.jpg',
    ];
    input.esriSatelliteBasemap.tileUrls = ['./fixtures/esri/{z}/{y}/{x}.jpg'];
    for (const source of Object.values(input.naprOrthophoto.sources)) {
      source.tileUrls = ['./fixtures/napr/{z}/{x}/{y}.png'];
    }
    for (const source of Object.values(input.sovietTopographicMap.sources)) {
      source.tileUrls = ['./fixtures/soviet-topographic/{z}/{x}/{y}.png'];
    }

    const configuration = parseMapProviderConfiguration(input, baseUrl);

    expect(configuration.vector.tileJsonUrl).toBe(
      'https://example.test/georgia-routing-planner/fixtures/vector/tiles.json',
    );
    expect(configuration.detailVector.tileJsonUrl).toBe(
      'https://example.test/georgia-routing-planner/fixtures/detail-vector/tilejson.json',
    );
    expect(configuration.terrain.tileUrl).toBe(
      'https://example.test/georgia-routing-planner/fixtures/terrain/{z}/{x}/{y}.png',
    );
    expect(configuration.satellite.searchUrl).toBe(
      'https://example.test/georgia-routing-planner/fixtures/stac/search',
    );
    expect(configuration.satelliteBasemap.tileUrls).toEqual([
      'https://example.test/georgia-routing-planner/fixtures/satellite/{z}/{x}/{y}.jpg',
      'https://example.test/georgia-routing-planner/fixtures/satellite/{z}/{x}/{y}.jpg',
    ]);
    expect(configuration.bingSatelliteBasemap.tileUrls).toEqual([
      'https://example.test/georgia-routing-planner/fixtures/bing/{quadkey}.jpg',
      'https://example.test/georgia-routing-planner/fixtures/bing/{quadkey}.jpg',
    ]);
    expect(configuration.esriSatelliteBasemap.tileUrls).toEqual([
      'https://example.test/georgia-routing-planner/fixtures/esri/{z}/{y}/{x}.jpg',
    ]);
    expect(
      Object.values(configuration.naprOrthophoto.sources).map(
        (source) => source.tileUrls,
      ),
    ).toEqual([
      ['https://example.test/georgia-routing-planner/fixtures/napr/{z}/{x}/{y}.png'],
      ['https://example.test/georgia-routing-planner/fixtures/napr/{z}/{x}/{y}.png'],
      ['https://example.test/georgia-routing-planner/fixtures/napr/{z}/{x}/{y}.png'],
      ['https://example.test/georgia-routing-planner/fixtures/napr/{z}/{x}/{y}.png'],
    ]);
    expect(
      Object.values(configuration.sovietTopographicMap.sources).map(
        (source) => source.tileUrls,
      ),
    ).toEqual([
      [
        'https://example.test/georgia-routing-planner/fixtures/soviet-topographic/{z}/{x}/{y}.png',
      ],
      [
        'https://example.test/georgia-routing-planner/fixtures/soviet-topographic/{z}/{x}/{y}.png',
      ],
    ]);
  });

  it.each([
    {
      name: 'missing source-layer mapping',
      mutate: (input: Record<string, unknown>) => {
        const vector = input.vector as Record<string, unknown>;
        const sourceLayers = vector.sourceLayers as Record<string, unknown>;
        delete sourceLayers.transportation;
      },
    },
    {
      name: 'missing detail source-layer mapping',
      mutate: (input: Record<string, unknown>) => {
        const detailVector = input.detailVector as Record<string, unknown>;
        const sourceLayers = detailVector.sourceLayers as Record<string, unknown>;
        delete sourceLayers.streets;
      },
    },
    {
      name: 'unsupported DEM encoding',
      mutate: (input: Record<string, unknown>) => {
        const terrain = input.terrain as Record<string, unknown>;
        terrain.encoding = 'raw';
      },
    },
    {
      name: 'invalid tile size',
      mutate: (input: Record<string, unknown>) => {
        const terrain = input.terrain as Record<string, unknown>;
        terrain.tileSize = 300;
      },
    },
    {
      name: 'reversed zoom range',
      mutate: (input: Record<string, unknown>) => {
        const terrain = input.terrain as Record<string, unknown>;
        terrain.minZoom = 15;
        terrain.maxZoom = 3;
      },
    },
    {
      name: 'contours beyond the terrain zoom range',
      mutate: (input: Record<string, unknown>) => {
        const terrain = input.terrain as Record<string, unknown>;
        terrain.overlays = {
          contourMinZoom: 11,
          contourMaxZoom: 16,
          contourCacheSize: 32,
        };
      },
    },
    {
      name: 'duplicate satellite collections',
      mutate: (input: Record<string, unknown>) => {
        const satellite = input.satellite as Record<string, unknown>;
        satellite.collections = { L1C: 'sentinel', L2A: 'sentinel' };
      },
    },
    {
      name: 'insecure endpoint',
      mutate: (input: Record<string, unknown>) => {
        const vector = input.vector as Record<string, unknown>;
        vector.tileJsonUrl = 'http://tiles.example.test/tiles.json';
      },
    },
    ...[
      'javascript:alert(1)',
      'data:text/plain,private',
      'mailto:user@example.com',
    ].map((endpoint) => ({
      name: `unsafe ${endpoint.split(':')[0] ?? 'unknown'} URI`,
      mutate: (input: Record<string, unknown>) => {
        const vector = input.vector as Record<string, unknown>;
        vector.tileJsonUrl = endpoint;
      },
    })),
    {
      name: 'protocol-relative endpoint',
      mutate: (input: Record<string, unknown>) => {
        const vector = input.vector as Record<string, unknown>;
        vector.tileJsonUrl = '//tiles.example.test/tiles.json';
      },
    },
    {
      name: 'insecure satellite endpoint',
      mutate: (input: Record<string, unknown>) => {
        const satellite = input.satellite as Record<string, unknown>;
        satellite.searchUrl = 'http://earth-search.example.test/search';
      },
    },
    {
      name: 'satellite basemap endpoint missing map tokens',
      mutate: (input: Record<string, unknown>) => {
        const satelliteBasemap = input.satelliteBasemap as Record<string, unknown>;
        satelliteBasemap.tileUrls = ['https://tiles.example.test/{z}/{x}/tile.jpg'];
      },
    },
    {
      name: 'ski-run archive endpoint missing the release token',
      mutate: (input: Record<string, unknown>) => {
        const skiRuns = input.skiRuns as Record<string, unknown>;
        skiRuns.archiveUrlTemplate = 'https://ski.example.test/runs/latest.pmtiles';
      },
    },
    {
      name: 'ski runs sharing the point-feature archive ID',
      mutate: (input: Record<string, unknown>) => {
        const skiRuns = input.skiRuns as Record<string, unknown>;
        skiRuns.id = 'overture-base';
      },
    },
  ])('rejects $name', ({ mutate }) => {
    const input = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    mutate(input);

    expect(() => parseMapProviderConfiguration(input, baseUrl)).toThrow();
  });

  it.each([
    'national2016To2017',
    'westernGeorgia2020',
    'kutaisi2020',
    'racha2025',
  ] as const)('rejects malformed reusable NAPR source %s', (sourceName) => {
    const invalidMutations = [
      (source: Record<string, unknown>) => {
        source.tileUrls = ['http://tiles.example.test/{z}/{x}/{y}.png'];
      },
      (source: Record<string, unknown>) => {
        source.tileUrls = ['https://tiles.example.test/{z}/{x}/tile.png'];
      },
      (source: Record<string, unknown>) => {
        source.tileSize = 300;
      },
      (source: Record<string, unknown>) => {
        source.minZoom = 19;
        source.maxZoom = 0;
      },
      (source: Record<string, unknown>) => {
        source.bounds = [44, 41, 43, 44];
      },
    ];
    for (const mutate of invalidMutations) {
      const input = structuredClone(
        defaultMapProviderConfigurationInput,
      ) as unknown as {
        naprOrthophoto: { sources: Record<string, Record<string, unknown>> };
      };
      const source = input.naprOrthophoto.sources[sourceName];
      if (source === undefined) throw new Error('Missing NAPR test source.');
      mutate(source);

      expect(() => parseMapProviderConfiguration(input, baseUrl)).toThrow();
    }
  });

  it('rejects unsafe NAPR attribution', () => {
    const input = structuredClone(defaultMapProviderConfigurationInput) as unknown as {
      naprOrthophoto: { attribution: string };
    };
    input.naprOrthophoto.attribution = '<a href="javascript:alert(1)">NAPR</a>';

    expect(() => parseMapProviderConfiguration(input, baseUrl)).toThrow();
  });

  it('returns an actionable error without echoing secrets or raw input', () => {
    const fakeSecret = 'token=super-private-test-value';
    const result = loadMapProviderConfiguration(
      JSON.stringify({ vector: { tileJsonUrl: `https://tiles.test/?${fakeSecret}` } }),
      baseUrl,
    );

    expect(result.status).toBe('invalid');
    if (result.status === 'invalid') {
      expect(result.message).toContain('VITE_MAP_PROVIDER_CONFIGURATION');
      expect(result.message).not.toContain(fakeSecret);
      expect(result.message).not.toContain('tiles.test');
    }
  });
  it('rejects schema-v1 configuration rather than silently upgrading it', () => {
    const input = structuredClone(
      defaultMapProviderConfigurationInput,
    ) as unknown as Record<string, unknown>;
    input.schemaVersion = 1;

    expect(() => parseMapProviderConfiguration(input, baseUrl)).toThrow();
  });
});
