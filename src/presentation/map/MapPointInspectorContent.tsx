import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import AddLocationAltOutlinedIcon from '@mui/icons-material/AddLocationAltOutlined';
import AltRouteOutlinedIcon from '@mui/icons-material/AltRouteOutlined';
import CloseOutlinedIcon from '@mui/icons-material/CloseOutlined';
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import LinkOutlinedIcon from '@mui/icons-material/LinkOutlined';
import OpenInNewOutlinedIcon from '@mui/icons-material/OpenInNewOutlined';
import SatelliteAltOutlinedIcon from '@mui/icons-material/SatelliteAltOutlined';
import ShareOutlinedIcon from '@mui/icons-material/ShareOutlined';
import WbCloudyOutlinedIcon from '@mui/icons-material/WbCloudyOutlined';
import {
  Box,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Link,
  ListItemIcon,
  ListItemText,
  MenuItem,
  MenuList,
  Stack,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';

import { KeyboardShortcutKeys } from '@/presentation/KeyboardShortcutKeys';
import type { KeyboardShortcut } from '@/presentation/keyboardShortcuts';
import {
  externalMapViewUrl,
  wikilocMapUrl,
} from '@/presentation/map/externalMapViewUrl';
import type {
  MapCamera,
  MapCoordinate,
  MapPointInspection,
  NearbyPoi,
} from '@/presentation/map/mapTypes';
import { MapPointWeather } from '@/presentation/weather/WeatherPanel';
import {
  meteoblueForecastUrl,
  windyForecastUrl,
} from '@/presentation/weather/weatherForecastLinks';

type OpenMapPointInspection = Exclude<MapPointInspection, { status: 'closed' }>;

/** Point commands shared by the mouse context menu and the touch point popup. */
export type MapPointAction =
  | 'copy-coordinates'
  | 'copy-point-link'
  | 'share-point'
  | 'create-marker'
  | 'plan-route'
  | 'search-satellite'
  | 'show-weather'
  | 'copy-weather-link'
  | 'open-meteoblue'
  | 'open-windy'
  | 'open-google-maps'
  | 'open-yandex-maps'
  | 'open-wikiloc';

// Decimal-degree coordinates keep the same machine-readable form as copied values.
// eslint-disable-next-line lingui/no-unlocalized-strings -- BCP 47 locale token.
const coordinateFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 5,
  maximumFractionDigits: 5,
});

/**
 * Only the touch sheet uses the wide layout; the mouse popup and context menu
 * sit outside this container.
 */
// eslint-disable-next-line lingui/no-unlocalized-strings -- CSS container name.
export const mapPointSheetContainer = 'map-point-sheet';
// eslint-disable-next-line lingui/no-unlocalized-strings -- CSS container query.
const wideSheetQuery = `@container ${mapPointSheetContainer} (min-width: 480px)`;

/** Names a point after a nearby feature only when it is close enough to label it. */
// eslint-disable-next-line react-refresh/only-export-components -- Shared with MapWorkspace.
export function nearbyPlaceLabel(poi: NearbyPoi | null): string | null {
  return poi !== null && poi.name !== null && poi.distanceMeters <= 500
    ? poi.name
    : null;
}

function elevationText(
  inspection: OpenMapPointInspection,
  measurementFormatter: Intl.NumberFormat,
  i18n: I18n,
): string {
  switch (inspection.elevation.status) {
    case 'loading':
      return i18n._(msg`Loading elevation…`);
    case 'available': {
      const elevation = measurementFormatter.format(inspection.elevation.meters);
      return i18n._(msg`${elevation} m`);
    }
    case 'unavailable':
      return i18n._(msg`Elevation is unavailable here.`);
    case 'error':
      return i18n._(msg`Elevation could not be loaded.`);
  }
}

function nearbyFeatureText(
  inspection: OpenMapPointInspection,
  measurementFormatter: Intl.NumberFormat,
  i18n: I18n,
): string {
  switch (inspection.nearbyPoi.status) {
    case 'loading':
      return i18n._(msg`Checking nearby map data…`);
    case 'none':
      return i18n._(msg`No named map feature found.`);
    case 'error':
      return i18n._(msg`Nearby map data could not be inspected.`);
    case 'found': {
      const poi = inspection.nearbyPoi.poi;
      const name = poi.name ?? i18n._(msg`Unnamed map feature`);
      const distance = measurementFormatter.format(poi.distanceMeters);
      if (poi.category === null) return i18n._(msg`${name}, ${distance} m away`);
      const category = poi.category.replaceAll('_', ' ');
      return i18n._(msg`${name} (${category}), ${distance} m away`);
    }
  }
}

function LabelValue({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReactNode;
}) {
  return (
    <div>
      <Typography variant="caption" component="div" sx={{ color: 'text.secondary' }}>
        {label}
      </Typography>
      <Typography variant="body2" component="div" sx={{ overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
    </div>
  );
}

interface MapPointActionEntry {
  readonly action: MapPointAction;
  readonly icon: ReactNode;
  readonly label: string;
  /** Built again from the live camera at activation; the map can move under the menu. */
  readonly href?: (camera: MapCamera) => string;
  /**
   * A global shortcut for the same kind of action, shown as a hint only: it acts at the map
   * center or by the next click, not at this point.
   */
  readonly shortcut?: KeyboardShortcut;
}

/**
 * Renders every map-point action as one menu list. The mouse variant is a standalone
 * context menu that takes focus; the touch variant has taller rows inside the point
 * bottom sheet, whose close button owns focus.
 */
export function MapPointActionList({
  coordinate,
  getCamera,
  touch,
  canPlanRoute,
  onSelect,
}: {
  readonly coordinate: MapCoordinate;
  readonly getCamera: () => MapCamera;
  readonly touch: boolean;
  /** False without routing data or outside the tracks workspace; hides Plan route. */
  readonly canPlanRoute: boolean;
  readonly onSelect: (action: MapPointAction) => void;
}) {
  const { i18n, t } = useLingui();
  const camera = getCamera();
  const pointActions: readonly MapPointActionEntry[] = [
    {
      action: 'copy-coordinates',
      icon: <ContentCopyOutlinedIcon />,
      label: t`Copy coordinates`,
    },
    {
      action: 'copy-point-link',
      icon: <LinkOutlinedIcon />,
      label: t`Copy link`,
      shortcut: { action: 'copy-map-link' },
    },
    {
      action: 'share-point',
      icon: <ShareOutlinedIcon />,
      label: t`Share…`,
    },
    {
      action: 'create-marker',
      icon: <AddLocationAltOutlinedIcon />,
      label: t`Create marker`,
      shortcut: { action: 'place-marker' },
    },
    ...(canPlanRoute
      ? [
          {
            action: 'plan-route' as const,
            icon: <AltRouteOutlinedIcon />,
            label: t`Plan route`,
            shortcut: { action: 'new-track' as const },
          },
        ]
      : []),
    {
      action: 'search-satellite',
      icon: <SatelliteAltOutlinedIcon />,
      label: t`Search satellite scenes`,
      shortcut: { action: 'search-satellite' },
    },
  ];
  /* eslint-disable lingui/no-unlocalized-strings -- External product names and URLs stay invariant. */
  const externalMapActions: readonly MapPointActionEntry[] = [
    {
      action: 'open-google-maps',
      icon: <OpenInNewOutlinedIcon />,
      label: 'Google Maps',
      href: (camera) => externalMapViewUrl('open-google-maps', camera, coordinate),
      shortcut: { action: 'open-google-maps' },
    },
    {
      action: 'open-yandex-maps',
      icon: <OpenInNewOutlinedIcon />,
      label: 'Yandex Maps',
      href: (camera) => externalMapViewUrl('open-yandex-maps', camera, coordinate),
      shortcut: { action: 'open-yandex-maps' },
    },
    {
      action: 'open-wikiloc',
      icon: <OpenInNewOutlinedIcon />,
      label: 'Wikiloc',
      href: (camera) => wikilocMapUrl(camera.zoom, coordinate, i18n.locale),
    },
  ];
  /* eslint-enable lingui/no-unlocalized-strings */
  const weatherActions: readonly MapPointActionEntry[] = [
    {
      action: 'show-weather',
      icon: <WbCloudyOutlinedIcon />,
      label: t`Show weather forecast`,
      shortcut: { action: 'select-forecast-point' },
    },
    {
      action: 'copy-weather-link',
      icon: <LinkOutlinedIcon />,
      label: t`Copy weather map link`,
    },
    {
      action: 'open-meteoblue',
      icon: <OpenInNewOutlinedIcon />,
      label: t`Open meteoblue.com`,
      href: () => meteoblueForecastUrl(coordinate),
    },
    {
      action: 'open-windy',
      icon: <OpenInNewOutlinedIcon />,
      label: t`Open windy.com`,
      href: () => windyForecastUrl(coordinate),
    },
  ];
  // Dense rows keep the tap popup short; 40 px still leaves a comfortable touch target.
  // eslint-disable-next-line lingui/no-unlocalized-strings -- CSS value.
  const itemSx = touch ? { minHeight: 40, whiteSpace: 'normal' } : undefined;
  const dividerSx = touch ? { mx: 2, '&&': { my: 0.25 } } : undefined;
  const renderItem = ({ action, icon, label, href, shortcut }: MapPointActionEntry) => {
    const select = () => {
      onSelect(action);
    };
    const refreshHref = (event: MouseEvent<HTMLAnchorElement>) => {
      // Movement need not publish a React snapshot before native link navigation.
      if (href !== undefined) event.currentTarget.href = href(getCamera());
    };
    const content = (
      <>
        <ListItemIcon sx={{ '& > svg': { fontSize: 20 } }}>{icon}</ListItemIcon>
        {/* With the keycap's own 8 px margin, the label keeps the 16 px row padding from it. */}
        <ListItemText
          slotProps={{ primary: { variant: 'body2' } }}
          sx={shortcut === undefined ? undefined : { mr: 1 }}
        >
          {label}
        </ListItemText>
        {shortcut === undefined ? null : <KeyboardShortcutKeys shortcut={shortcut} />}
      </>
    );
    return href === undefined ? (
      <MenuItem key={action} sx={itemSx} onClick={select}>
        {content}
      </MenuItem>
    ) : (
      <MenuItem
        key={action}
        component="a"
        href={href(camera)}
        target="_blank"
        rel="noopener noreferrer"
        sx={itemSx}
        onClick={(event) => {
          refreshHref(event);
          select();
        }}
        onAuxClick={refreshHref}
      >
        {content}
      </MenuItem>
    );
  };
  return (
    <MenuList
      aria-label={t`Map point actions`}
      autoFocus={!touch}
      dense
      sx={
        touch
          ? {
              py: 0,
              // Let the scrollbar reach the sheet edge beyond the content inset.
              mr: -2,
              // Only the fixed details determine the sheet's intrinsic height.
              contain: 'size',
              minHeight: 40,
              overflowY: 'auto',
              overscrollBehaviorY: 'contain',
              borderStyle: 'solid',
              borderColor: 'divider',
              borderWidth: '1px 0 0',
              [wideSheetQuery]: {
                // The close button sits above the list, not beside every row.
                mt: 3,
                borderWidth: '0 0 0 1px',
              },
            }
          : undefined
      }
    >
      {pointActions.map(renderItem)}
      {/* `&&` outranks MenuItem's `+ .MuiDivider-root` 8 px margin rule. */}
      <Divider sx={dividerSx} />
      {externalMapActions.map(renderItem)}
      <Divider sx={dividerSx} />
      {weatherActions.map(renderItem)}
    </MenuList>
  );
}

/** Point details stay in view while the touch action list scrolls independently. */
export function MapPointInspectorContent({
  inspection,
  actions,
  onClose,
}: {
  readonly inspection: OpenMapPointInspection;
  /** The sheet's action list; null in the mouse popup. */
  readonly actions: ReactNode;
  readonly onClose: () => void;
}) {
  const { i18n, t } = useLingui();
  const shortViewport = useMediaQuery('(max-height: 360px)');
  const touch = actions !== null;
  const [crowdedPoint, setCrowdedPoint] = useState<MapCoordinate | null>(null);
  const compact = touch && (shortViewport || crowdedPoint === inspection.coordinate);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const title = t`Map point`;
  const closeLabel = t`Close map point details`;
  const closeButton = useRef<HTMLButtonElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const measurementFormatter = new Intl.NumberFormat(i18n.locale, {
    maximumFractionDigits: 0,
  });
  const nearbyPoi =
    inspection.nearbyPoi.status === 'found' ? inspection.nearbyPoi.poi : null;
  const originalName = nearbyPoi?.originalName ?? null;
  const searchName = originalName ?? nearbyPoi?.name ?? null;
  /* eslint-disable lingui/no-unlocalized-strings -- Product names, language codes and URLs stay invariant. */
  const featureLinks =
    searchName === null
      ? []
      : [
          {
            label: 'Google Search',
            href: `https://www.google.com/search?q=${encodeURIComponent(searchName)}`,
          },
          {
            label: 'Google Search (En)',
            href: `https://www.google.com/search?q=${encodeURIComponent(nearbyPoi?.name ?? searchName)}`,
          },
        ];
  /* eslint-enable lingui/no-unlocalized-strings */

  // The native popup opens before React fills it, so focus moves here once per opening.
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const layout = layoutRef.current;
    const details = detailsRef.current;
    if (!touch || compact || layout === null || details === null) return undefined;
    if (typeof ResizeObserver === 'undefined') return undefined;
    // Keep the disclosure stable for this point once its data outgrows the sheet.
    const resize = new ResizeObserver(() => {
      if (layout.scrollHeight > layout.clientHeight + 1) {
        setCrowdedPoint(inspection.coordinate);
      }
    });
    resize.observe(layout);
    resize.observe(details);
    return () => {
      resize.disconnect();
    };
  }, [compact, inspection.coordinate, touch]);

  const details = (
    <Stack
      ref={detailsRef}
      spacing={touch ? 1 : 1.5}
      useFlexGap
      sx={{ minWidth: 0, alignSelf: 'start' }}
    >
      <MapPointWeather
        coordinate={inspection.coordinate}
        elevation={inspection.elevation}
        placeName={nearbyPlaceLabel(nearbyPoi)}
      />
      {/* Short values share one grid: labels in the first column, values after them. */}
      <Typography
        variant="body2"
        component="dl"
        sx={{
          m: 0,
          display: 'grid',
          gridTemplateColumns: 'max-content minmax(0, 1fr)',
          columnGap: 1,
          '& dt': { color: 'text.secondary' },
          '& dd': { m: 0, overflowWrap: 'anywhere' },
        }}
      >
        <dt>{t`Coordinates`}:</dt>
        <dd>
          {`${coordinateFormatter.format(inspection.coordinate.latitude)}, ${coordinateFormatter.format(inspection.coordinate.longitude)}`}
        </dd>
        <dt>{t`Terrain elevation`}:</dt>
        <dd>{elevationText(inspection, measurementFormatter, i18n)}</dd>
      </Typography>
      <LabelValue
        label={t`Nearby map feature`}
        value={
          <>
            {nearbyFeatureText(inspection, measurementFormatter, i18n)}
            {originalName === null || originalName === nearbyPoi?.name ? null : (
              <Box component="span" sx={{ display: 'block' }}>
                {originalName}
              </Box>
            )}
          </>
        }
      />
      {featureLinks.length === 0 ? null : (
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap' }}>
          {featureLinks.map(({ label, href }) => (
            <Link
              key={label}
              variant="body2"
              // eslint-disable-next-line lingui/no-unlocalized-strings -- MUI prop token.
              underline="hover"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
            >
              {label}
              <OpenInNewOutlinedIcon sx={{ fontSize: 14 }} />
            </Link>
          ))}
        </Stack>
      )}
    </Stack>
  );
  const closeDetails = () => {
    setDetailsOpen(false);
  };

  // Keep at least one action row reachable below the details on narrow screens.
  return (
    <Box
      ref={layoutRef}
      sx={{
        position: 'relative',
        display: 'grid',
        flexGrow: 1,
        minWidth: 220,
        minHeight: 0,
        gap: 1.5,
        gridTemplateColumns: 'minmax(0, 1fr)',
        gridTemplateRows: 'auto',
        gridAutoRows: 'minmax(40px, 1fr)',
        [wideSheetQuery]: {
          gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
        },
      }}
    >
      <Box
        id="map-point-inspector-title"
        component="span"
        sx={{
          position: 'absolute',
          width: '1px',
          height: '1px',
          overflow: 'hidden',
          clip: 'rect(0 0 0 0)',
          whiteSpace: 'nowrap',
        }}
      >
        {title}
      </Box>
      <IconButton
        ref={closeButton}
        size="small"
        aria-label={closeLabel}
        onClick={onClose}
        sx={{ position: 'absolute', top: -8, right: -6, zIndex: 1 }}
      >
        <CloseOutlinedIcon fontSize="small" />
      </IconButton>
      {compact ? (
        <>
          <Button
            sx={{ justifySelf: 'start', alignSelf: 'start' }}
            onClick={() => {
              setDetailsOpen(true);
            }}
          >
            {title}
          </Button>
          <Dialog
            aria-labelledby="compact-map-point-title"
            open={detailsOpen}
            onClose={closeDetails}
          >
            <DialogTitle id="compact-map-point-title" sx={{ pr: 7 }}>
              {title}
              <IconButton
                aria-label={closeLabel}
                onClick={closeDetails}
                sx={{ position: 'absolute', top: 8, right: 8 }}
              >
                <CloseOutlinedIcon />
              </IconButton>
            </DialogTitle>
            <DialogContent>{details}</DialogContent>
          </Dialog>
        </>
      ) : (
        details
      )}
      {actions}
    </Box>
  );
}
