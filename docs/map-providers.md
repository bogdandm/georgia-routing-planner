# Map providers

The application is an anonymous static client hosted on GitHub Pages. Every default
provider is keyless: no API key, cookie, account, signed request, or referrer-restricted
secret is bundled. Provider behavior and policy are time-sensitive; recheck this file
before a public traffic increase or whenever a default changes.

## Configuration

Schemas and defaults live in `src/bootstrap/configuration`:

| Area                               | Schema and defaults                 | Public override                         |
| ---------------------------------- | ----------------------------------- | --------------------------------------- |
| Basemap, terrain, and imagery      | `MapProviderConfiguration.ts`       | `VITE_MAP_PROVIDER_CONFIGURATION`       |
| Place search, reverse, nearby name | `GeocodingProviderConfiguration.ts` | `VITE_GEOCODING_PROVIDER_CONFIGURATION` |
| Point forecast and weather map     | `WeatherProviderConfiguration.ts`   | none                                    |

Overrides are JSON validated by strict Zod schemas; see the
[map](./map-provider-configuration.example.json) and
[geocoding](./geocoding-provider-configuration.example.json) examples, which equal the
defaults. Map endpoints must be HTTPS or application-relative, templates must contain
their tile tokens, and attribution rejects script markup. The imagery basemap sections
(`satelliteBasemap`, `bingSatelliteBasemap`, `esriSatelliteBasemap`, `naprOrthophoto`,
and `sovietTopographicMap`) and `pointFeatures` fall back to their defaults when
omitted. An invalid override fails closed with a message that never echoes URLs or
contents; diagnostics record only provider IDs and origins.

Replacing a provider requires a compatible schema or tile format, updated attribution,
and a review of the style mapping and limits below, not changes to React workflows.

## Hiking vector: OpenFreeMap/OpenMapTiles

The basemap is a hybrid of two vector sources. OpenFreeMap serves the unmodified
[OpenMapTiles schema](https://openmaptiles.org/schema/) through the TileJSON endpoint
`https://tiles.openfreemap.org/planet` (z0–14) and glyphs from
`https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf`. The
[provider](https://openfreemap.org/) requires no registration or key and currently
imposes no request limit, but offers no SLA. Provider sprites are not used: hiking icons
come from the bundled CC0 Pinhead set and line patterns are drawn by the client, both
generated on first use (`src/presentation/map/basemapSymbols.ts`).

| Application concept           | Source layer          | Relevant fields/values                                                                                                 |
| ----------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Land cover                    | `landcover`           | `class` (`wood`, `grass`, `farmland`, `wetland`, `ice`, etc.) and `subclass`                                           |
| Human land use                | `landuse`             | `class` (`military`, residential, and other uses)                                                                      |
| Protected land                | `park`                | free-form `class` from `protection_title`; all but `conservation` drawn                                                |
| Water                         | `water`, `waterway`   | geometry, `class` (width), `intermittent` (dashed), `brunnel = tunnel` (pale)                                          |
| Boundaries                    | `boundary`            | `admin_level`, `disputed`, `maritime`; `adm0_l`/`adm0_r` for border zones                                              |
| Overview paths and bridleways | `transportation`      | `class`, `subclass`, `brunnel`; overview paths stop at z13 tiles                                                       |
| Fords and aerialways          | `transportation`      | `brunnel = ford` (icon), `class = aerialway` (crossbar line)                                                           |
| Road/path labels              | `transportation_name` | names, `class`, `subclass`                                                                                             |
| Peaks, passes, and cliffs     | `mountain_peak`       | `class` (`peak`, `saddle` as a cross, `cliff` as a GOST toothed line), `ele`                                           |
| Hiking POIs                   | `poi`                 | huts, shelters, camp sites, drinking water, viewpoints, guideposts, border control                                     |
| Historic POIs                 | `poi`                 | `class = castle`: subclass `castle` (fortresses too) and `ruins`; Christian `place_of_worship` (churches, monasteries) |
| Settlements                   | `place`               | `class`, names, `rank`, `capital`                                                                                      |
| Water labels                  | `water_name`          | names and geometry-specific fields                                                                                     |

OpenMapTiles has no hiking-route relation layer, so the style shows physical ways
(`path`, `track`, `footway`, `steps`, `bridleway`, `cycleway`) rather than official
marked routes. Map labels are English-first in every UI language: `name:en`, then the
provider-generated `name:latin`, then legacy fallbacks. The chosen label is romanized in
the style expression with the same rules as track names, so native-only Georgian or
Cyrillic names never appear; on places whose native `name` is Georgian, the
national-system `q` of English names is written `k` unless `u` follows
(`src/presentation/map/mapStyleFactory.ts`). MapLibre expressions have no string
replacement, so the expression maps each of the first 40 characters separately; longer
labels are shown as published, and the expression adds roughly 50 KB per label layer to
the style. Land-cover `ice` supplies glaciers and land-use `military` supplies
restricted areas; the schema has no dependable access/ownership field, so
private-property closures are not inferred. New source-layer families must get a Layers
control in the same change as their style.

Land boundaries with `admin_level = 2` are country borders, including segments flagged
`disputed`. Lines with `disputed = 1` below country level are drawn as
disputed-territory lines. The flag is the only signal: a de facto line published as an
ordinary boundary is indistinguishable by its fields from other lines of its level and
is not highlighted. Region lines (`admin_level = 4`) and sea borders stay grey and
dashed.

Border zones read the same `boundary` tiles outside the style
(`src/infrastructure/map/BasemapBorderLineGateway.ts`): land lines with
`admin_level = 2`, `disputed = 0`, and `maritime = 0`, whose `adm0_l` and `adm0_r` carry
the ISO 3166-1 alpha-3 countries on each side from z5 to z14 (absent at z4). Following a
line's vertices in longitude/latitude with north up, `adm0_l` lies on the left; tile
pixel rows grow downward, so the rule applies only after conversion. Some undisputed
lines lack one side, such as about 70 km of Armenia–Azerbaijan and 170 km of
Uzbekistan–Tajikistan; that side gets the default width. Disputed lines carry no
countries and get no zone. Against z14, line geometry differs by up to 12 m at z10 and
56 m at z8, so the 15 km proximity test reads z8 tiles and zones and the entry warning
read z10. MVT has no per-layer fetch: a z10 tile near a border is 14–100 KB and a z8
tile 44–208 KB. Decoded tiles stay cached for the session, up to 256 of them, and one
request may need at most 160 tiles. Each tile clips a border at its edges; pieces whose
ends meet within three tile pixels with matching sides are joined again, so a turn at a
tile seam keeps its full zone instead of a notch.

Lodging is limited to `alpine_hut` and `wilderness_hut`; hotels and guest houses are not
drawn. OpenMapTiles puts hiking and historic POIs only in z14 tiles (its z12–13 `poi`
layer carries only stations and large campuses), so these icons appear from map zoom 14
whatever the style's `minzoom`. Cliffs follow the OSM convention that the lower side
lies to the right of the way, so the teeth point downhill as on Soviet GOST topographic
maps. Neither source carries springs (`natural=spring`), waterfalls, or cave entrances,
which come from Overture (below), nor trail difficulty or path visibility, and both
start paths and tracks at z12–13. Defensive towers are not drawn: OSM maps most of them
(the Ushguli towers included) as buildings with `tower:type=defensive`, a tag no tile
source here keeps on buildings; Overture's `infrastructure` points cover only the few
mapped as nodes. Lift gates (`barrier=lift_gate`) are in the `poi` layer but not drawn:
Tbilisi and Batumi carry 550–720 of them in nine z14 tiles from parking lots and yards
against one or two in a mountain area, and a style filter cannot tell a city barrier
from one on a mountain track.

Land cover carries sparse GOST signs over its fill from z10: OpenFreeMap `landcover`
everywhere plus Shortbread `land` from z12, which adds small areas OpenFreeMap omits.
Swamps (bogs, marshes, reed beds, wet meadows) are irregular blue dashes on plain land,
forest a generic crown-on-stem tree, scrub and heath three-dot clumps, scree and shingle
scattered dots, and orchards, vineyards, and nurseries share one regular grid of circles
that marks man-made plantings. Shortbread cemeteries and grave yards get small crosses
from z12. Neither source records leaf type or whether a swamp is passable, so forest
type and swamp passability are not drawn. Over imagery these signs are hidden with the
vegetation fills, and the Layers tab's **Area patterns** hides them on their own.

## Detail vector: OSM Shortbread v1

The OSM Foundation endpoint
`https://vector.openstreetmap.org/shortbread_v1/tilejson.json` (z0–14, overzoomed above)
is a second source, not a replacement. Shortbread supplies `land` (`kind = brownfield`,
vegetation, wetland, scree, and cemetery kinds), unfiltered `buildings`, and `streets`;
OpenFreeMap stays authoritative for peaks, saddles, ridges, POIs, water and place
labels, glyphs, and overview paths in z10–12 tiles.

Visible roads use Shortbread `motorway`, `trunk`, `primary`, `secondary`, `tertiary`,
`unclassified`, `residential`, `living_street`, and `service`; in z13 and deeper tiles
it also supplies `track`, `footway`, `path`, `cycleway`, `pedestrian`, and `steps`.
Bridleway styling still comes from OpenMapTiles because Shortbread v1 has no such
distinction. The overview-to-detail switch follows each tile's zoom, not the map zoom: a
pitched 3D view mixes z12 and z13 tiles at one map zoom, and a layer zoom range would
leave the z13 tiles below map zoom 13 without paths.

OSM Foundation tiles are best-effort public infrastructure for normal attributed
interactive use: keep the browser's Referer and User-Agent, allow ordinary caching, add
no cache-busting or synthetic headers, and never bulk-download, prefetch, archive, or
prepare offline data. The application requests tiles only for the current view or a
user-triggered bounded route and has no proxy, retry, or fallback provider.

### Attribution and licensing

Desktop MapLibre attribution is collapsed into its standard information control. Opening
the control shows the complete credits, including:

> OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors

The OpenFreeMap source credits OpenFreeMap and OpenMapTiles; the Shortbread source
credits OSM contributors once. The smartphone map omits the control to keep the
map-first surface (`MapWorkspace.tsx`). OpenFreeMap's
[attribution section](https://openfreemap.org/#attribution) requires OpenMapTiles and
OpenStreetMap credit. The OpenMapTiles schema is CC-BY, its implementation BSD; OSM data
is ODbL.

## Springs, waterfalls, and caves: Overture Maps base theme

The [Overture Maps](https://docs.overturemaps.org/guides/base) base theme is read as a
PMTiles archive at
`https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/{release}/base.pmtiles`
(z0–13, overzoomed above): anonymous HTTPS with byte ranges and
`access-control-allow-origin: *`. Its layers are OSM-derived and carry points that both
basemaps drop. Under Natural features, the style draws, from z12 with their own icons
and from z13 with their names:

- `water`: `class` `spring`, `hot_spring`, and `waterfall`;
- `land`: `class` `cave_entrance`.

Overture stores names as a JSON string (`names`) that style expressions cannot parse, so
the label cuts the English common name out of that text and otherwise romanizes the
primary name (`@name`) like other map labels. Other classes are ignored.

Overture publishes a release roughly monthly and keeps only the latest few archives
online, so a fixed URL would break within weeks. On the first tile request the `pmtiles`
protocol (`src/presentation/map/PmtilesProtocol.ts`) reads `latest` from the release
catalog `https://stac.overturemaps.org/catalog.json` (also CORS `*`) and keeps that
archive for the session. A failed catalog request leaves the source without tiles for
the session, and a failed or stalled archive read (the configured request timeout
applies) fails only its tiles; both show the recoverable basemap-tile notice, with no
retry or fallback. The points follow their Layers tab choice and the OSM overlay
opacity; like other Natural features, springs, waterfalls, and caves are off in imagery
comparison panes.

The bucket publishes no SLA or usage policy, and the 192 GB planet archive sits in
us-west-2, so each new area costs a few transatlantic range requests. Overture's ODbL
credit is "© OpenStreetMap contributors, Overture Maps Foundation"; the OSM half is the
Shortbread credit, and this source adds the Overture link.

## Downhill pistes: OpenSkiData

The standalone ski tile build converts the worldwide
[OpenSkiData](https://www.openskidata.org/#downloads) runs and lifts GeoJSON exports
into one PMTiles v3 archive. It is not part of the application build. The `ski_runs`
vector layer contains lines and areas at z10–13. It includes only runs mapped as
operating and with a `downhill` activity; this is not live slope or lift status.

| Field      | Meaning                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| `color`    | `green`, `blue`, `red`, `black`, `orange`, or `grey` (unknown), by local convention                     |
| `label`    | Optional original run reference and name, with duplicates removed                                       |
| `directed` | Present as `true` only on one-way lines with an endpoint drop of at least 5 m, encoded from high to low |

The `ski_lift_stations` vector layer contains points at z12–13. OpenSkiData embeds
mapped station points (including mid-stations) in each lift's `stations` array. The
builder assigns their type using the explicit `liftId`, not a nearby lift line. It adds
a point at each lift-line endpoint that has no linked station within 50 m. It skips
unlinked points and zip lines, and collapses coincident points with the same type. An
inferred endpoint does not confirm a mapped boarding point.

| Field       | Meaning                                                                                 |
| ----------- | --------------------------------------------------------------------------------------- |
| `lift_type` | Raw OpenSkiData `liftType`, such as `gondola`, `chair_lift`, `t-bar`, or `magic_carpet` |
| `name`      | Optional original station name                                                          |

Install Tippecanoe with PMTiles support (Ubuntu 24.04 ships 2.49), then run:

```bash
pnpm ski:build /tmp/ski-runs.pmtiles
# Reuse both .geojson or .geojson.gz inputs without accessing the provider:
pnpm ski:build /tmp/ski-runs.pmtiles \
  --input /tmp/world-runs.geojson.gz \
  --lifts-input /tmp/world-lifts.geojson.gz
pnpm ski:verify /tmp/ski-runs.pmtiles
```

Do not automate downloads more than once per UTC day. The builder downloads only the
exports without local inputs. It validates the upstream feature streams, requires at
least 50,000 retained runs and a nonempty station layer, and replaces the destination
only after a successful build no larger than 45,000,000 bytes. It does not download or
hotlink OpenSkiMap's own map tiles. Verification decodes both layers at z13 around
Gudauri, Whistler, and Niseko before any release can go live.

When running `pnpm dev`, Vite automatically serves
`~/.cache/trail-planner/ski/world-ski.pmtiles` if it exists. No configuration or
environment variable is required. If it has not been built, the tile endpoints return
404 without affecting the app or starting a download. For a local build from a
previously downloaded dumps:

```bash
pnpm ski:build "$HOME/.cache/trail-planner/ski/world-ski.pmtiles" \
  --input "$HOME/.cache/trail-planner/ski/world-runs.geojson.gz" \
  --lifts-input "$HOME/.cache/trail-planner/ski/world-lifts.geojson.gz"
```

The next tile request can discover the first build without a Vite restart.

Use the relative manifest URL `__ski-map/latest.json` under the dev server's base path
and the archive template `__ski-map/runs/{release}.pmtiles`. They use the same origin
and port as Vite, with no Supabase credentials or downloads. For example, with the
default base path and port, read `http://localhost:5173/__ski-map/latest.json` and
request `Range: bytes=0-126` from the archive listed in it. Use `ski:build` to replace
the archive atomically, or stop Vite before overwriting it in place. Restart Vite to
expose the new release. The endpoints accept `localhost`, `127.0.0.1`, and `[::1]` on
any dev port, and are absent in preview and app builds.

The app selects the archive automatically. A Vite development build points the `skiRuns`
provider at the two `__ski-map/` paths above under its own base path, unless
`VITE_MAP_PROVIDER_CONFIGURATION` configures `skiRuns` itself. Production and
`vite preview` read the public release manifest below. A missing local archive or a
missing hosted manifest leaves pistes and lift stations blank: it shows the recoverable
basemap-tile notice for the `ski-runs` source, with no fallback to the other location
and no retry before the page is reloaded. Lift lines and names, toilets, and the rest of
the map keep working.

The same `pmtiles` protocol that reads Overture serves this archive under its own ID.
The style references it with inline `pmtiles://ski-runs/{z}/{x}/{y}` tiles instead of a
TileJSON URL, and every piste layer starts hidden, so nothing is requested from the
manifest or archive until ski mode is on. Ski mode draws area fills, white-cased lines
in the `color` of each run, downhill arrows on `directed` lines from z14, and the
`label` of runs and areas from z14. Unlike other map labels, piste references and names
are drawn exactly as mapped, without romanization or translation. Lift stations come
from the archive's `ski_lift_stations` layer and take their icon from the `lift_type` of
the lift they belong to; OpenFreeMap's untyped station points are not drawn, so an
archive built before that layer existed shows no stations. Lift lines and names and
toilets (`toilets`) come from the OpenFreeMap tiles; none of them reflects whether a
run, lift, or facility is open. Ski mode also redraws OpenFreeMap `landcover`
`class=wood` with its own colder fill and the tree sign, while the other vegetation
classes stay unfilled. The OpenMapTiles `subclass` of a lift line is its OSM `aerialway`
value, so the style draws enclosed cabins (`gondola`, `cable_car`, `mixed_lift`, and for
stations also `funicular` and `railway`), surface lifts (`drag_lift`, `t-bar`, `j-bar`,
`platter`, `rope_tow`, `magic_carpet`), and every other lift type (`chair_lift` and less
common values) differently, for lines and stations alike. Zip lines (`zip_line`) are a
separate layer that ski mode hides.

The ski map workflow runs on Fridays at 03:43 UTC and is independent of Pages and
pull-request checks. To publish outside the schedule, select **Run workflow** in GitHub
Actions or use `gh workflow run ski-map.yml --ref main`. Only the default branch
publishes. Manual runs also download the OpenSkiData exports, so do not dispatch on the
same UTC day as a scheduled or manual download. Use the
[public release manifest](https://pnyhktwpwxjydihrqrok.supabase.co/storage/v1/object/public/ski-map-data/latest.json)
to discover the downloadable archive: replace `latest.json` in that URL with
`runs/<latest>.pmtiles`, taking `latest` from the JSON. The publisher changes the
manifest only after an anonymous Range/CORS check and keeps three previous published
archives. The manifest's Storage metadata records the retained release IDs; failed
uploads never occupy a retention slot. No manifest is available until the first
successful publication.

Before the first run, configure a project secret API key named `ski_map_publisher`,
confirm the existing GitHub `SUPABASE_ACCESS_TOKEN` can read API Key metadata and API
Key Secrets, and ensure the hosted Storage global limit allows 45,000,000-byte objects.
The publisher key is project-wide, not bucket-scoped. Failed builds, missing
credentials, and Storage upload errors do not advance the manifest; a missed schedule
does not require another download.

Derivative data is distributed under the
[ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Credits:
[OpenSkiData / OpenSkiMap.org](https://www.openskidata.org/),
[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
[Skimap.org](https://skimap.org/),
[Who's On First](https://whosonfirst.org/docs/licenses/), and
[© Mapterhorn](https://mapterhorn.com/attribution). The map credits them while ski mode
shows pistes, including in the satellite comparison grid.

## Routing tiles

In-browser routing (`src/infrastructure/routing`) reads the configured `detailVector`
`streets` layer at z14, the same geometry drawn from z13, so routes do not diverge from
the visible detail map. Limits:

- Each leg's endpoint bounds expand by 25% of the geodesic distance, clamped to 2–5 km;
  coverage above 512 tiles is rejected. In Georgia that admits legs of about 40 km
  diagonally and 120 km along a parallel or meridian. A disconnected search that reaches
  the boundary retries once with doubled padding; a retry area above 512 tiles reports
  the segment as too large.
- Tile fetches run at most eight at a time into a worker-owned 512-entry LRU, so the
  retry reuses the first area; MapLibre's viewport and tile cache do not participate. A
  calculation times out after 60 s; a maximal mountain area needs roughly 15–25 s, while
  a dense city area of that size can exceed the limit.
- Every street kind participates except construction/proposed, rail, and non-road
  aeroway kinds. Explicit `foot=no` or `foot=private` is rejected when a replacement
  provider supplies it; Shortbread publishes no foot/access values or feature IDs, and
  the router infers no access or one-way rules absent from the data.
- Topology uses one 4,096-unit MVT grid: exact shared vertices connect, and a 512-unit
  spatial index splits crossings, T junctions, overlaps, and gaps of at most two units.
  Inferred junctions require matching layer and bridge/tunnel metadata.
- Edge costs sample the configured `terrain` DEM at its maximum zoom, at every graph
  node and every 30 m along longer edges, inside the worker; these requests bypass
  MapLibre but share the browser HTTP cache. A failed or incomplete DEM sample routes
  the leg by distance instead of failing it.

`pnpm diagnostics:routing-inspect` inspects the configured TileJSON and layer outside
MapLibre to detect provider drift (`tools/diagnostics/inspectRoutingTiles.ts`).
Shortbread can still omit, misclassify, or grade-separate a physical connection.

## Place search and names: Nominatim, basemap tiles, and Overpass

The defaults are the public OpenStreetMap Nominatim search and reverse endpoints under
`https://nominatim.openstreetmap.org/` plus the Overpass interpreter at
`https://overpass-api.de/api/interpreter`
(`src/infrastructure/geocoding/NominatimPlaceSearchGateway.ts`). Imported-track
landmarks come primarily from the hiking basemap's z14 vector tiles
(`src/infrastructure/geocoding/BasemapLandmarkGateway.ts`). Operating limits:

- Search is submit-only because the Nominatim usage policy forbids client autocomplete.
- Each search sends a bounded `viewbox`, starting at the visible viewport and doubling
  up to a 500 km radius, and selects the `address`, `natural`, and `manmade` layers.
- All three geocoding endpoints share a minimum one-second request interval, a
  five-minute cache, the configured timeout and result cap (default 12 s and 10), Zod
  validation, and typed timeout, rate-limit, invalid-response, provider, and network
  failures.
- JSONv2 `category`/`type` is an open-ended OSM tag, so the adapter allowlists reviewed
  settlement, administrative, mountain, and water tags and classifies everything else as
  `other`.
- Imported-track naming requests reverse lookups (zoom 14, `addressdetails=1`,
  `Accept-Language: en`) that return only the largest enclosing city, town, village,
  hamlet, or isolated dwelling, so a town quarter resolves to its town and an
  administrative-only match names nothing.
- Landmark lookups read the configured `vector` TileJSON once, then the z14 tiles
  covering two kilometres around the anchor (9–16 tiles in Georgia), with the map's
  request timeout and the browser HTTP cache shared with MapLibre. Only the kinds that
  may name a track are read: named `mountain_peak` peaks, volcanoes, and saddles; `poi`
  castles (fortresses included) and monuments; `place` cities, towns, villages, and
  hamlets; and `water_name` lakes, each mapped to its OSM tag. A failed tile lookup is
  skipped and explained in the preview; it never blocks import.
- In parallel, one Overpass query per anchor supplements what OpenMapTiles drops:
  `mountain_pass=yes` on saddles, waterfalls, and glaciers. It is a single `around:2000`
  scan of named objects into a set with in-memory tag filters, at most 50 centres, and a
  declared 32 MiB `maxsize`; a key-regex filter took up to 20 s and per-tag `around`
  unions timed out. The public endpoint often answers HTTP 502 "at capacity" for
  minutes, so the supplement makes one attempt, treats a `runtime error` remark as a
  failure, and after its first failure is skipped for the rest of that track. Its
  failures are logged (`local-track.nearby-supplement.failed`) but never shown. A
  basemap saddle within 50 m of a supplement pass is treated as that pass.

Queries, coordinates, and returned names are not written to diagnostics. UI attribution
links to the OpenStreetMap copyright page.

## Terrain: Mapterhorn

The DEM is `https://tiles.mapterhorn.com/{z}/{x}/{y}.webp` from
[Mapterhorn](https://mapterhorn.com/): Terrarium encoding, 512-pixel WebP tiles,
anonymous HTTPS behind Cloudflare with `access-control-allow-origin: *` and
`cache-control: max-age=604800`. The planet layer covers z0–12; higher zooms exist only
for regions with finer sources and Georgia is not one of them, so the configuration caps
the source at z12 and MapLibre overzooms above it. Georgia is built from Copernicus
GLO-30 (about 30 m source spacing); one z12 pixel is about 14 m there.

MapLibre loads this URL directly as the `terrain-dem` raster-dem source for hillshade
relief and 3D terrain (exaggeration 1.15) and decodes it on its own workers. In 3D,
MapLibre loads a terrain source one zoom level coarser, so the relief shares that
coarser DEM and MapLibre warns once that hillshade and terrain use the same source. The
sharing is deliberate: a separate relief source made no visible difference in a
before/after comparison but decoded and uploaded every DEM tile twice. By default the
source declares the images' real 512-pixel size. MapLibre sizes every 3D
render-to-texture tile at four times the declared tile size, so this means 2048-pixel
draped textures over fewer terrain tiles; it measured well on the maintainer's devices.
The Layers tab's **Elevation tiles** choice can declare 256 pixels instead: 1024-pixel
textures, more terrain tiles, and one zoom level finer DEM tiles below z12. The choice
is saved with the layer preferences and rebuilds the source in place, keeping 3D on. DEM
elevation sampling for tracks, point inspection, and forecast downscaling uses the same
tiles at their real size (`src/infrastructure/elevation/RasterDemElevationProvider.ts`).

Mapterhorn was checked over Georgia before it replaced the AWS Open Data Mapzen
Terrarium tiles: no out-of-range or isolated spike pixels were found, including the
Stepantsminda and Lisi Lake areas where Mapzen published corrupted pixels. The
application therefore applies no client-side DEM repair.

### Contours and compute worker

`maplibre-contour` 0.0.5 (BSD-3-Clause) generates contour vector tiles for visible DEM
tiles only, with a user-selected minor interval (default 50 m), 200 m index lines, and a
32-tile cache. Contour vector tiles are generated for z11–12 and overzoomed by MapLibre
above that, matching the DEM's native resolution. One application-owned module worker
fetches the provider tiles, decodes them with `createImageBitmap`, and generates
contours; contour requests wait until the camera settles. Each generated tile is then
simplified with Douglas-Peucker at half a screen pixel of its own zoom and rounded with
two Chaikin passes capped at 2 px per cut: raw marching-squares lines zigzag at
DEM-pixel scale, which makes MapLibre reject line labels against `text-max-angle`, and
bare simplification would leave visible facets on overzoomed close views. A broken
worker is restarted once, then the identical inline engine takes over for the session.
Relief and 3D rendering stay on MapLibre's own workers and the GPU.

### Sun-shadow worker

Sun shadows are rendered from the same DEM URLs by the `terrain-shadow` worker, with
MapLibre's default request mode, so tiles already loaded for relief or 3D come from the
HTTP cache. Each z7–12 shadow tile needs 3×3 DEM tiles at its own zoom, two zooms
coarser, and four zooms coarser (27 requests, clamped to the configured DEM zoom range),
heavily shared between neighbouring shadow tiles; the worker keeps 128 decoded DEM
tiles, about one mountain view. Flat-ground shading below z7 requests no DEM tiles. A
404 is treated as sea level; other failures fail only that shadow tile. Shadows need the
512-pixel Terrarium configuration and are unavailable for other DEM encodings or tile
sizes. Attribution is unchanged.

### Attribution, limits, and failure policy

Attribution reads `© Mapterhorn` linking to the
[Mapterhorn attribution page](https://mapterhorn.com/attribution), followed by the
Copernicus GLO-30 producer credit: “DLR e.V. 2010-2014, Airbus Defence and Space GmbH
2014-2018, provided under COPERNICUS by the European Union and ESA”.

Mapterhorn publishes no SLA, so the endpoint is a production risk; the week-long cache
lifetime keeps repeat views off the network. A missing tile or network failure may omit
an overlay or return 3D to flat mode but never blocks the vector basemap. There is no
terrain failover because a replacement could differ in licensing and elevation
semantics; it needs HTTPS/CORS tiles, Terrarium or Mapbox encoding, updated attribution,
and a contour density review.

## Imagery basemaps

Google, Bing, Esri, NAPR orthophotos, and NAPR/NSDI Soviet topographic scans are
optional raster basemaps, disabled by default and persisted only after an explicit
choice. They are mutually exclusive with each other and with applied Sentinel-2 imagery.
The vector map stays opaque until the selected raster reports content, then uses the
separately persisted OpenStreetMap overlay opacity. Failures have no retry or fallback;
the vector map remains usable. Endpoint evidence below is point-in-time, not an
availability guarantee.

### Google satellite

Tiles come from `https://mt{0-3}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}` (JPEG, CORS `*`
observed 2026-08-06) with attribution `© Google`. `mt*.google.com/vt` is undocumented,
is not the official Map Tiles API, and has no SLA. The application sends no key, session
token, or viewport-attribution request and must not claim Google Maps Platform
compliance.

### Bing aerial

Tiles come from `https://ecn.t{0-3}.tiles.virtualearth.net/tiles/a{quadkey}.jpeg` using
MapLibre's `{quadkey}` token (JPEG, CORS `*` observed 2026-09-21); attribution links to
the Microsoft Maps terms. Microsoft's
[direct tile guidance](https://learn.microsoft.com/en-us/bingmaps/rest-services/directly-accessing-the-bing-maps-tiles)
forbids hard-coded tile URLs, requires the keyed Imagery Metadata service, and restricts
mixing with competing platforms; that API is enterprise-only until June 30, 2028. This
source is experimental and must be removed or migrated if enforcement, availability, or
distribution requirements change.

### Esri World Imagery

Tiles come from the anonymous ArcGIS Online template
`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`
(JPEG, CORS `*` observed 2026-09-21) with attribution
`Esri, Maxar, Earthstar Geographics, and the GIS User Community`. Esri's documented
MapLibre path uses the credentialed `ibasemaps-api.arcgis.com`; migrating would need a
reviewed public-client credential strategy, never a bundled secret.

### NAPR orthophoto mosaic

The National Agency of Public Registry mosaic stacks four fixed Web Mercator sources
bottom-to-top (tile URLs and bounds in the configuration):

| Source key           | Service                | Zoom | Role                                                |
| -------------------- | ---------------------- | ---- | --------------------------------------------------- |
| `national2016To2017` | `ORTHO_GEORGIA_4`      | 0–19 | Opaque nationwide JPEG fallback (`nt0.napr.gov.ge`) |
| `westernGeorgia2020` | `ORTHO_2020_DASAVLETI` | 0–19 | Western Georgia                                     |
| `kutaisi2020`        | `ORTHO_2020_KUTAISI`   | 0–20 | Higher-resolution same-year tie-breaker             |
| `racha2025`          | `ORTHO_2025_BLK4`      | 0–19 | Racha                                               |

The 2020 and 2025 WMTS services return fully transparent PNGs outside their footprints,
so ordinary alpha composition exposes the next older source without clipping. All four
returned imagery with CORS `*` on 2026-08-09. Capabilities follow
`https://mp.napr.gov.ge/<SERVICE>/wmts/1.0.0/WMTSCapabilities.xml`. Older services
(`ORTHO_2015_*`, `ORTHO_2014_*`, `ORTHO_2000_10_SATEL`, `ORTHO_2006_07_SATKEO`,
`ORTHO_2005_JICA`, `ORTHO_2000_KFW`) are not loaded because the nationwide fallback
already covers them without extra requests; `ORTHO_net` is a Bing mirror. The
attribution credits the National Agency of Public Registry (NAPR) orthophotos 2016–2017,
2020, and 2025 and links to `https://maps.gov.ge/`.

### NAPR/NSDI Soviet topographic mosaic

The official NSDI catalog identifies the 1:10,000 and 1:25,000 resources as
high-resolution (300 dpi), georeferenced scans of Soviet-period paper maps. The
application stacks two anonymous NAPR WMTS Web Mercator sources:

| Source key      | Resource period | Zoom | Coverage and role                             |
| --------------- | --------------- | ---- | --------------------------------------------- |
| `nationwide25k` | 1953–2004       | 0–16 | Complete-country 1:25,000 fallback            |
| `detailed10k`   | 1952–1999       | 0–17 | 1:10,000 detail over about 50% of the country |

The 1:10,000 source is drawn last. Its transparent gaps expose the nationwide 1:25,000
source, so the selector provides the highest available official Soviet-era scale without
leaving uncovered areas. WMTS capabilities declare `Fees: none` and
`AccessConstraints: none`; the [NSDI terms](https://nsdi.gov.ge/en/terms-of-use) still
make each resource owner's metadata and access conditions authoritative. The application
performs ordinary interactive viewing only: no download service, bulk retrieval, proxy,
retry, or offline archive. Attribution credits NAPR/NSDI and links to the catalog layer.

## Google Street View

The session-only Street View mode (`src/infrastructure/streetView/googleStreetView.ts`)
uses three keyless endpoints of Google's own web clients. They are undocumented, are not
the Maps Platform Street View API, have no SLA, and can change without notice, so they
are code constants rather than configuration entries. The application sends no key and
must not claim Google Maps Platform compliance. Evidence below was observed on
2026-12-07.

| Purpose          | Endpoint                                                                                                                                    | Evidence                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coverage tiles   | `https://www.google.com/maps/vt?pb=…!2ssvv…!5f2…` (full template in the module)                                                             | PNG with CORS `*` and `max-age=3600`; `!5f2` returns 512 px scale-2 tiles. Content at z5–z19 and empty from z20, so the source stops at z19. Shortened `pb` variants return empty tiles; the `mts1…lyrs=svv` variant lacks photospheres. The `cc` and `svl` options select no subset: every tested variant returned the same tile or an empty one. |
| Nearest panorama | `POST https://maps.googleapis.com/$rpc/google.internal.maps.mapsjs.v1.MapsJsInternalService/SingleImageSearch`, `application/json+protobuf` | Works without a key; the preflight allows `content-type` and the response reflects the request origin. Status 5 means no panorama within the radius.                                                                                                                                                                                               |
| Viewer           | `https://www.google.com/maps/embed?pb=!4v0!6m8!1m7!1s<typedId>!2m2!1d<lat>!2d<lng>!3f<heading>!4f<pitch>!5f0.78`                            | No `X-Frame-Options`; renders car panoramas and photospheres. `typedId` is the base64url protobuf `{1: frameType, 2: panoId}`; a bare photosphere id renders black.                                                                                                                                                                                |

Coverage tiles load only while the mode is on and credit `© Google`. MapLibre reads them
through the `street-view-coverage://` protocol: a worker, started with the first tile,
fetches tiles without diagnostics logging and restyles them. From Google zoom 14, street
lines are an opaque teal core inside an opaque pale halo; the worker drops the halo and
keeps the core. Below zoom 14, Google draws translucent bands that merge into blobs over
towns and also cover areas where zooms 14–17 have no line, so a zoom-13 tile takes its
lines from its four zoom-14 tiles at half size (five requests per tile), and lower zooms
show no lines. At every zoom, the worker recognizes photosphere dots by their
translucent teal ring and pale fill and repaints them as solid discs. If Google changes
those colors, the dots and any recolored lines disappear. A coordinate reaches Google
only after a primary map click in the mode: the lookup searches 250 m around it with a
10 s timeout and no retry, and sends no cookies. The embed loads in a credentialless
iframe, so it gets no Google cookies either; Google's embed sends no
`Cross-Origin-Resource-Policy` header, and the cross-origin isolated development and
preview servers block it in an ordinary iframe. The embed posted no messages to the page
on load or while the view was turned, and a cross-origin frame's address cannot be read,
so the application knows only the position and heading the search returned.

## Rejected defaults

- Public `tile.openstreetmap.org` raster tiles: the application uses vector OSM data.
- MapTiler Cloud: suitable, but its public key and account/plan policy add an avoidable
  provider account dependency.
- MapLibre demo vector/terrain endpoints: demo infrastructure without a product SLA.
- AWS Open Data Mapzen Terrarium tiles: published corrupted pixels in Georgia (a −700 m
  scanline near Stepantsminda and −315 m to −1,826 m spikes at Lisi Lake) that required
  client-side repair, and the S3 endpoint has no CDN or SLA.

## Sentinel-2: Earth Search and TiTiler

The catalog is Earth Search v1 (`https://earth-search.aws.element84.com/v1/search`,
collections `sentinel-2-l1c` and `sentinel-2-l2a`), anonymous STAC 1.0 JSON with no SLA
(`src/infrastructure/stac`). Requests send one collection, a UTC interval, descending
sort, allowlisted fields, and at most 100 items per page, up to the configured page cap
(default 10). Scene search sends a center point and a cloud filter; Mosaic sends the
settled-viewport polygon without a cloud filter. The gateway follows only an unambiguous
`POST` next link on the configured origin and path; invalid items, assets, or pagination
fail closed, and raw bodies, tokens, and exact geometry are never logged. The
[AWS dataset record](https://registry.opendata.aws/sentinel-2-l2a-cogs/) documents the
free/open Sentinel terms.

### L2A rendering

MapLibre cannot render a UTM GeoTIFF directly, so the default renderer is Development
Seed's public [TiTiler](https://developmentseed.org/titiler/endpoints/stac/) demo at
`https://titiler.xyz/stac/tiles/WebMercatorQuad/...`. It composes the item's
red/green/blue assets over 0–`{reflectanceMax}` with user-tunable gamma and saturation
and returns 256-pixel WebP tiles for z5–14; MapLibre overzooms beyond z14, near
Sentinel-2's 10 m resolution. The template is validated configuration; the controller
substitutes only bounded numbers and never stores the resulting URL. Because the
CloudFront cache can reuse a tile across origins, renderers declaring the
`application-origin` cache partition receive a sanitized `application_origin` value
(scheme, host, and port only).

The demo is best-effort, suitable for low traffic but not sustained production use. The
persisted Satellite render mode is Auto, Server, or Direct:

- Auto starts on TiTiler and switches to Direct on HTTP 429 or status zero (a renderer
  can omit CORS headers on 429).
- Server stays on TiTiler and reports those failures.
- Direct sends no TiTiler requests: a module worker range-reads the item's 8-bit
  `visual` COG, reprojects from the declared northern UTM CRS, and returns WebP tiles
  without the reflectance controls. The worker keeps only the two most recent GeoTIFF
  readers.

HTTP 5xx, timeouts, and network failures get up to three deduplicated failed-tile
refreshes with exponential delay; 429 and status zero are never retried. Status and
diagnostics name the HTTP code or `no-response` but never URLs or tile coordinates. The
raster reveals only after its first data, above the still-visible vector map, and the
validated WGS84 footprint renders independently.

Mosaic reuses these endpoints for one explicit action: it walks calendar months newest
first and keeps at most 128 scenes that add measurable union coverage of the exact
viewport, each as one bounded raster source. There is no background prefetching or
unbounded traversal.

### L1C

L1C `visual` assets are 10980×10980 JPEG 2000 objects (about 100 MB) on the public
`sentinel-s2-l1c` bucket. Range requests work, but no maintained browser decoder reads
only the visible region with bounded memory, so L1C imagery is labeled unsupported and
the corresponding L2A scene is never substituted.

## Weather: Open-Meteo

### Point forecast

Point, marker, and map-point forecasts use the anonymous generic endpoint
`https://api.open-meteo.com/v1/forecast` with `models=ecmwf_ifs`
(`src/infrastructure/weather/OpenMeteoWeatherForecastGateway.ts`). IFS HRES is ECMWF's 9
km global deterministic model; the run time comes from the model's `meta.json`, and a
metadata failure never substitutes the fetch time. Requests send the coordinate,
`timezone=auto`, `forecast_days=8`, Celsius, m/s and mm units, allowlisted `current` and
`hourly` fields, and, when a local DEM sample exists, `elevation` for downscaling. They
omit `daily` and `precipitation_probability`. The generic endpoint returns null
`precipitation_type`, so the phase is derived from precipitation, rain, showers,
snowfall, and WMO codes. Coordinates and responses are not persisted or logged.

Forecast and `meta.json` requests retry HTTP 429, 500, 502, 503, and 504 up to three
times with jittered exponential backoff from 1 s, or after the provider's `Retry-After`
(capped at 10 s) for 429 and 503. Other 4xx, network failures, timeouts, and aborts are
not retried; each attempt gets the full 15 s timeout.

### Snow history

The point and route snow model uses hourly `temperature_2m` (°C), `precipitation` (mm),
`relative_humidity_2m` (%) and the sum of horizontal `direct_radiation` and
`diffuse_radiation` (W/m²) from
`https://historical-forecast-api.open-meteo.com/v1/forecast`, which joins archived and
current runs into one series. Requests send `elevation=nan` and
`cell_selection=nearest`, so each location returns its grid cell's own height and
unadjusted values; the snow model applies the height difference itself. The temperature
adjustment varies with global horizontal irradiance, without local terrain shadows.
Precipitation increases by 5% per 100 m above the cell and stays unchanged below it.
Neither IFS nor ICON-EU history requests include `snow_depth`. Opening a seasonal report
requests `snow_depth` (m) separately for its IFS cell. A missing value breaks only the
dashed comparison line; an unavailable comparison never suppresses the local estimate. A
cell without a confirmed melt-out in a full year also requests one day of IFS
`snow_depth` nine months back to start its season, for ICON-EU cells too.

Each location keeps its latest run of consecutive hours with all five weather inputs: a
missing input restarts the run, so archived hours before a gap are dropped while the
forecast after it is kept, and missing trailing hours end the run. Zero sunlight is
valid. No covered hours means no estimate. Precipitation belongs to the hour ending at
the local timestamp. The report counts midnight toward the previous day's totals and
shows the state after that hour, or after the last covered hour for a partial day. Fresh
layers group snowfall by timestamp date. Each deposition's share of layer thickness is
diluted when mixed with other snow and follows that layer through settling and melt. The
fresh snow figures are estimates, not a measurement of distinct recent strata.

The initial history window depends on elevation, latitude and time since local summer
solstice. A shorter window is a request optimization, not a claim that the ground was
bare. At a local midnight before the forecast, both a bare start and a start with 1 m of
old snow (350 kg/m³, −2 °C) must have melted out, with mean height-adjusted temperature
over the preceding 720 hours at least +6 °C. Where necessary, requests add earlier
weather only for unresolved cells, up to 365 days of history. This is a heuristic:
deeper snow can persist. After a full year without confirmed melt-out, with weather
reaching the first forecast date, a sample whose warmest 720-hour mean stays at or below
0 °C counts as permanent snow and reports only recent snow. Any other sample starts 270
days before the first forecast date from the IFS cell depth at that local midnight,
changed by 50% per km of height difference to that IFS cell, whose elevation comes with
the depth even when the weather comes from an ICON-EU cell, and never below zero, as one
layer at 350 kg/m³ and −2 °C. Without a melt-out, missing history, a gap or an
unavailable IFS depth leave only recent snow.

Glacier detection reads the configured basemap's `landcover` polygons with `class=ice`
at z14 for the actual sample points, even offscreen and with the layer hidden. Missing
tiles leave the weather-based test in control. Glacier-only cells need just 30 days of
history. The model does not estimate the thickness of glacier ice or firn.

The Weather panel and map popup use the forecast's local dates and point elevation.
Track cards share the route chart's IFS weather. The chart uses up to six coordinates
about 5 km apart per model (`ecmwf_ifs`, `icon_eu`) through the day after the last
forecast date. The highest non-glacier sample per cell guides history loading; each
sample uses its own height and surface. ICON-EU values end with its five-day forecast.
Markers request no snow history. Each optional weather history request makes one attempt
with an 8 s timeout. Open-Meteo counts each coordinate and every two weeks as one call,
so longer histories and additional models cost more even when batched.

Against [SLF measured snow depth](https://measurement-data.slf.ch/), mean absolute error
was 25.96 cm over 14,480 daily comparisons at 40 held-out Swiss stations (November–April
2024/25 and 2025/26), including 30.18 cm for 1,084 measured depths of 90–110 cm. At 13
German stations (4–131 m) in the same winters, error against
[DWD daily snow depth](https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/daily/kl/)
(`SHK_TAG`, 06 UTC) was 0.56 cm over 4,647 valid readings, but 3.97 cm on the 426 days
with measured snow. The second German winter uses provisional data. These IFS averages
are not uncertainty intervals and do not establish accuracy in Georgia, on glaciers, for
retained fresh snow or with ICON-EU.

Reanalysis was compared on one Borjomi hike and rejected: ERA5 arrives about six days
late, after the snowfall that mattered, and moved depths by up to 17 cm without matching
the observed snow better; ERA5-Land returns no precipitation through Open-Meteo.
Satellite-observed precipitation (GPM IMERG) needs a NASA Earthdata account and
therefore a server-side proxy.

### Weather map layer

The Layers weather overlay uses `@openmeteo/weather-map-layer` through an `om://`
MapLibre protocol. It reads ECMWF IFS 0.25° spatial data from Open-Meteo's public
bucket, starting with
`https://openmeteo.s3.amazonaws.com/data_spatial/ecmwf_ifs025/latest.json`, which must
list cloud cover, precipitation, and 10 m wind components. It adds cloud and
precipitation rasters (z≤12) and a wind-arrow vector layer below roads and labels, and
hides relief and isolines while enabled (`MapLibreLayerController.ts`).

### Limits and attribution

Anonymous access is limited to Open-Meteo's non-commercial terms: 600 calls per minute,
5,000 per hour, and 10,000 per day. Commercial use requires a separate customer endpoint
and licence, not a secret in this client. Forecast panels keep
[Open-Meteo attribution](https://open-meteo.com/) adjacent, map sources credit
`Weather data © Open-Meteo · ECMWF`, and About links the
[CC BY 4.0 licence](https://creativecommons.org/licenses/by/4.0/).

Map-point and forecast menus also link out to meteoblue and Windy for the same
coordinate (`src/presentation/weather/weatherForecastLinks.ts`); these are plain
navigation links, not data providers.

## Manual revalidation checklist

The Chromium end-to-end suite uses local vector, glyph, and DEM fixtures and rejects
unexpected public requests, so live providers are outside that gate. Before a public
release:

1. Open the GitHub Pages and local origins in current stable desktop Chrome.
2. Confirm vector TileJSON, a Georgia PBF, glyphs, and a DEM tile load over HTTPS with
   CORS and no credential.
3. Confirm desktop attribution stays visible and keyboard reachable in 2D and 3D.
4. Simulate vector and DEM failure separately and confirm the documented behavior.
5. Recheck provider policy, schema version, source-layer list, and attribution text.
6. Turn on Street View and confirm coverage lines and solid photosphere discs appear and
   a click on a line opens its panorama.
