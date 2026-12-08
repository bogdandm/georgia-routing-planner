import { useLingui } from '@lingui/react/macro';
import CloseIcon from '@mui/icons-material/Close';
import { Box, Dialog, IconButton } from '@mui/material';
import type { StyleSpecification } from 'maplibre-gl';
import Map, { Marker, type MapRef } from 'react-map-gl/maplibre';

import type { StreetViewPanorama } from '@/infrastructure/streetView/googleStreetView';
import { photosphereMarkerRgba } from '@/infrastructure/streetView/googleStreetViewCoverage';
import { createBasemapImage } from '@/presentation/map/basemapSymbols';
import { synchronizeMapAttributionDisclosure } from '@/presentation/map/mapAttributionControl';

// Chrome's credentialless iframes are not in React's DOM typings yet.
declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Merging must repeat React's type parameter.
  interface IframeHTMLAttributes<T> {
    credentialless?: '';
  }
}

/** The photosphere disc color of the coverage layer. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- CSS color.
const markerColor = `rgb(${photosphereMarkerRgba.slice(0, 3).join(' ')})`;

/**
 * Prepares a mini map once MapLibre created it. Basemap icons and fill and line
 * patterns are generated on first use, as on the main map. Compact attribution starts
 * collapsed: MapLibre collapses it only after a drag, which a non-interactive map never
 * gets. Module-level, so React attaches it once per map instead of on every render.
 */
function attachMiniMap(mapRef: MapRef | null): (() => void) | undefined {
  if (mapRef === null) return undefined;
  const map = mapRef.getMap();
  let attached = true;
  map.setMissingStyleImageResolver(async (imageId) => {
    const resolved = await createBasemapImage(imageId);
    if (resolved === null || !attached || map.hasImage(imageId)) return;
    map.addImage(imageId, resolved.image, { pixelRatio: resolved.pixelRatio });
  });
  const stopAttributionSync = synchronizeMapAttributionDisclosure(map);
  return () => {
    attached = false;
    stopAttributionSync();
  };
}

/**
 * Google's keyless Street View embed for one panorama, without a title bar: the close
 * button floats over the panorama, and a north-up mini map in the bottom-left corner
 * shows where the panorama is and the direction it opened in. Google's embed reports
 * neither later turns nor moves to other panoramas, so the mini map stays on the opening
 * view and says so. The panorama outlives `open` until `onExited`, so it stays visible
 * during the closing transition.
 */
export function StreetViewDialog({
  panorama,
  mapStyle,
  mapLocale,
  open,
  fullScreen,
  onClose,
  onExited,
}: {
  readonly panorama: StreetViewPanorama | null;
  /** The basemap style of the main map; null leaves out the mini map. */
  readonly mapStyle: StyleSpecification | null;
  readonly mapLocale: Record<string, string>;
  readonly open: boolean;
  readonly fullScreen: boolean;
  readonly onClose: () => void;
  readonly onExited: () => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open && panorama !== null}
      onClose={onClose}
      maxWidth={false}
      fullScreen={fullScreen}
      slotProps={{
        paper: {
          'aria-label': t`Street View`,
          // On desktop the panorama keeps the floating sidebar's 6 px inset from the
          // viewport edges.
          sx: fullScreen
            ? { overflow: 'hidden' }
            : {
                m: '6px',
                width: 'calc(100% - 12px)',
                height: 'calc(100% - 12px)',
                maxWidth: 'none',
                maxHeight: 'none',
                overflow: 'hidden',
              },
        },
        transition: { onExited },
      }}
    >
      {panorama === null ? null : (
        <Box
          component="iframe"
          src={panorama.embedUrl}
          title={t`Google Street View panorama`}
          allowFullScreen
          // Google's embed sends no CORP header, so the cross-origin isolated dev and
          // preview servers block it unless the frame loads without Google cookies.
          credentialless=""
          // The browser default the keyless embed was verified with, pinned against a
          // future document-wide policy.
          // eslint-disable-next-line lingui/no-unlocalized-strings -- Referrer policy token.
          referrerPolicy="strict-origin-when-cross-origin"
          sx={{ display: 'block', border: 0, width: '100%', height: '100%' }}
        />
      )}
      {panorama === null || mapStyle === null ? null : (
        // The embed leaves its bottom-left corner free; the offset clears its credit bar.
        <Box
          component="figure"
          sx={{
            position: 'absolute',
            left: 10,
            bottom: 28,
            m: 0,
            width: fullScreen ? 160 : 240,
            height: fullScreen ? 110 : 150,
            border: '2px solid #fff',
            borderRadius: '2px',
            overflow: 'hidden',
            boxShadow: 3,
          }}
        >
          <Map
            // A new panorama starts a new map rather than moving the old one.
            key={panorama.embedUrl}
            ref={attachMiniMap}
            initialViewState={{
              longitude: panorama.longitude,
              latitude: panorama.latitude,
              zoom: 16,
            }}
            mapStyle={mapStyle}
            locale={mapLocale}
            interactive={false}
            attributionControl={{ compact: true }}
            reuseMaps={false}
            style={{ width: '100%', height: '100%' }}
          >
            <Marker
              longitude={panorama.longitude}
              latitude={panorama.latitude}
              anchor="center"
              rotation={panorama.heading}
              rotationAlignment="map"
            >
              {/*
                A 60° view cone pointing up (north) before the marker rotation; a block,
                so no text line box shifts its centre off the dot.
              */}
              <svg
                width="96"
                height="96"
                viewBox="0 0 96 96"
                aria-hidden="true"
                style={{ display: 'block' }}
              >
                <path
                  d="M48 48 L26 9.9 A44 44 0 0 1 70 9.9 Z"
                  fill={markerColor}
                  fillOpacity={0.3}
                  stroke={markerColor}
                  strokeOpacity={0.8}
                />
                <circle
                  cx="48"
                  cy="48"
                  r="6"
                  fill={markerColor}
                  stroke="#fff"
                  strokeWidth="2"
                />
              </svg>
            </Marker>
          </Map>
          <Box
            component="figcaption"
            sx={{
              position: 'absolute',
              top: 0,
              left: 0,
              px: 0.75,
              typography: 'caption',
              color: 'text.primary',
              bgcolor: 'rgba(255, 255, 255, 0.85)',
              borderBottomRightRadius: '2px',
            }}
          >
            {t`Initial view direction`}
          </Box>
        </Box>
      )}
      {/*
        Matches the embed's own full-screen button beside it (opaque #444, #b3b3b3
        glyph); hover only brightens the glyph.
      */}
      <IconButton
        aria-label={t`Close`}
        onClick={onClose}
        sx={{
          position: 'absolute',
          top: 10,
          right: 60,
          width: 40,
          height: 40,
          borderRadius: '2px',
          color: '#b3b3b3',
          bgcolor: '#444',
          '&:hover': { color: '#e6e6e6', bgcolor: '#444' },
        }}
      >
        <CloseIcon />
      </IconButton>
    </Dialog>
  );
}
