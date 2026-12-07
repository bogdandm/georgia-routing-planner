import { useLingui } from '@lingui/react/macro';
import CloseIcon from '@mui/icons-material/Close';
import { Box, Dialog, IconButton } from '@mui/material';
import { alpha } from '@mui/material/styles';

// Chrome's credentialless iframes are not in React's DOM typings yet.
declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Merging must repeat React's type parameter.
  interface IframeHTMLAttributes<T> {
    credentialless?: '';
  }
}

/**
 * Google's keyless Street View embed for one panorama, without a title bar: the close
 * button floats over the panorama. The URL outlives `open` until `onExited`, so the
 * panorama stays visible during the closing transition.
 */
export function StreetViewDialog({
  embedUrl,
  open,
  fullScreen,
  onClose,
  onExited,
}: {
  readonly embedUrl: string | null;
  readonly open: boolean;
  readonly fullScreen: boolean;
  readonly onClose: () => void;
  readonly onExited: () => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open && embedUrl !== null}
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
      {embedUrl === null ? null : (
        <Box
          component="iframe"
          src={embedUrl}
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
      {/* Styled like the embed's own controls, left of its full-screen button. */}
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
          color: 'common.white',
          bgcolor: (theme) => alpha(theme.palette.common.black, 0.7),
          '&:hover': { bgcolor: (theme) => alpha(theme.palette.common.black, 0.85) },
        }}
      >
        <CloseIcon />
      </IconButton>
    </Dialog>
  );
}
