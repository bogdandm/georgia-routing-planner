import {
  Box,
  Button,
  Checkbox,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import type { StorageUsageReader } from '@/application/ports/StorageUsageReader';
import type { AppLocale } from '@/domain/localization/appLocale';
import type { KomootElevationPreference } from '@/domain/tracks/localTrack';
import { HikingTimeSettingsPanel } from '@/presentation/shell/HikingTimeSettingsPanel';
import { BorderZoneSettingsPanel } from '@/presentation/shell/BorderZoneSettingsPanel';
import { StorageUsagePanel } from '@/presentation/shell/StorageUsagePanel';

type SettingsTab = 'general' | 'hiking-time' | 'border-zones' | 'storage';
const defaultSettingsTab: SettingsTab = 'general';
const settingsPanelTitleId = 'settings-panel-title';

interface SettingsDialogProps {
  readonly developerMode: boolean;
  readonly komootElevation: KomootElevationPreference;
  readonly locale: AppLocale;
  readonly onClose: () => void;
  readonly onLocaleChange: (locale: AppLocale) => void;
  readonly onDeveloperModeChange: (value: boolean) => void;
  readonly onKomootElevationChange: (value: KomootElevationPreference) => void;
  readonly open: boolean;
  readonly storageUsage: StorageUsageReader;
}

export function SettingsDialog({
  developerMode,
  komootElevation,
  locale,
  onClose,
  onDeveloperModeChange,
  onKomootElevationChange,
  onLocaleChange,
  open,
  storageUsage,
}: SettingsDialogProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(defaultSettingsTab);
  const { t } = useLingui();

  if (!open) return null;

  return (
    <Paper
      role="dialog"
      aria-modal={false}
      aria-labelledby={settingsPanelTitleId}
      elevation={8}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
      sx={{
        position: 'fixed',
        zIndex: (theme) => theme.zIndex.modal,
        top: '50%',
        left: '50%',
        width: 'min(560px, calc(100vw - 24px))',
        maxHeight: 'calc(100dvh - 24px)',
        display: 'flex',
        flexDirection: 'column',
        transform: 'translate(-50%, -50%)',
      }}
    >
      <DialogTitle id={settingsPanelTitleId} sx={{ px: 2, py: 1.5 }}>
        <Trans>Settings</Trans>
      </DialogTitle>
      <Tabs
        value={activeTab}
        onChange={(_event, value: SettingsTab) => {
          setActiveTab(value);
        }}
        aria-label={t`Settings tabs`}
        sx={{
          minHeight: 42,
          px: 1,
          borderTop: 1,
          borderBottom: 1,
          borderColor: 'divider',
          '& .MuiTabs-flexContainer': { gap: 0.5 },
          '& .MuiTab-root': {
            flex: '0 0 auto',
            minWidth: 0,
            minHeight: 42,
            mx: 0,
            mb: 0,
            px: 1.5,
            py: 1,
            borderRadius: 0,
            bgcolor: 'transparent',
            color: 'text.primary',
            fontSize: '0.875rem',
            fontWeight: 600,
            textTransform: 'none',
          },
          '& .MuiTab-root.Mui-selected': {
            bgcolor: 'transparent',
            color: 'primary.main',
          },
          '& .MuiTab-root.Mui-focusVisible': {
            outline: 'none',
            boxShadow: 'inset 0 -4px 0 rgba(33, 158, 188, 0.3)',
          },
          '& .MuiTabs-indicator': {
            height: 2,
            borderRadius: 0,
            bgcolor: 'info.main',
          },
        }}
      >
        <Tab disableRipple value="general" label={t`General`} />
        <Tab disableRipple value="hiking-time" label={t`Hiking time`} />
        <Tab disableRipple value="border-zones" label={t`Border zones`} />
        <Tab disableRipple value="storage" label={t`Storage`} />
      </Tabs>

      <DialogContent sx={{ minHeight: 120, px: 2, py: 1.5 }}>
        {activeTab === 'general' ? (
          <Stack spacing={0} role="tabpanel" aria-label={t`General settings`}>
            <FormControlLabel
              sx={{ m: 0 }}
              slotProps={{ typography: { variant: 'body2' } }}
              control={
                <Checkbox
                  size="small"
                  sx={{ p: 0, mr: 1 }}
                  checked={developerMode}
                  onChange={(event) => {
                    onDeveloperModeChange(event.target.checked);
                  }}
                />
              }
              label={t`Enable developer diagnostics`}
            />
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ pl: 3.5, mt: 0.5 }}
            >
              <Trans>
                Exposes local logs, health checks, and diagnostics export. Nothing is
                uploaded automatically.
              </Trans>
            </Typography>
            <FormControl size="small" sx={{ mt: 2, maxWidth: 240 }}>
              <InputLabel id="settings-language-label">
                <Trans>Language</Trans>
              </InputLabel>
              <Select<AppLocale>
                labelId="settings-language-label"
                value={locale}
                label={t`Language`}
                onChange={(event) => {
                  onLocaleChange(event.target.value);
                }}
              >
                <MenuItem value="en">
                  <Trans>English</Trans>
                </MenuItem>
                <MenuItem value="ru">
                  <Trans>Русский</Trans>
                </MenuItem>
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ mt: 2, maxWidth: 320 }}>
              <InputLabel id="settings-komoot-elevation-label">
                <Trans>Komoot elevation on import</Trans>
              </InputLabel>
              <Select<KomootElevationPreference>
                labelId="settings-komoot-elevation-label"
                value={komootElevation}
                label={t`Komoot elevation on import`}
                onChange={(event) => {
                  onKomootElevationChange(event.target.value);
                }}
              >
                <MenuItem value="ask">
                  <Trans>Ask whether to keep it</Trans>
                </MenuItem>
                <MenuItem value="keep">
                  <Trans>Always keep it</Trans>
                </MenuItem>
                <MenuItem value="terrain">
                  <Trans>Replace with the terrain model</Trans>
                </MenuItem>
              </Select>
            </FormControl>
          </Stack>
        ) : null}

        {activeTab === 'hiking-time' ? (
          <Box role="tabpanel" aria-label={t`Hiking time settings`}>
            <HikingTimeSettingsPanel />
          </Box>
        ) : null}

        {activeTab === 'border-zones' ? (
          <Box role="tabpanel" aria-label={t`Border zone settings`}>
            <BorderZoneSettingsPanel />
          </Box>
        ) : null}

        {activeTab === 'storage' ? (
          <Box role="tabpanel" aria-label={t`Storage usage settings`}>
            <StorageUsagePanel reader={storageUsage} />
          </Box>
        ) : null}
      </DialogContent>

      <DialogActions sx={{ px: 1.5, py: 1 }}>
        <Button size="small" onClick={onClose}>
          <Trans>Done</Trans>
        </Button>
      </DialogActions>
    </Paper>
  );
}
