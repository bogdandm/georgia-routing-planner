import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import {
  Autocomplete,
  Box,
  Button,
  IconButton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';

import {
  builtInBorderZoneSettings,
  maximumBorderZoneKilometers,
} from '@/domain/borders/borderZones';
import { countryCodes, countryName } from '@/domain/borders/countryCodes';
import { useUiStore } from '@/presentation/shell/uiStore';

function parseKilometers(text: string): number | null {
  if (text.trim().length === 0) return null;
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) && value >= 0 && value <= maximumBorderZoneKilometers
    ? value
    : null;
}

interface KilometersFieldProps {
  readonly initialKilometers: number;
  readonly label?: string;
  readonly ariaLabel?: string;
  readonly onChange: (kilometers: number) => void;
}

/**
 * Keeps the typed text locally so intermediate input such as an empty field stays
 * editable; only a valid width reaches the store. The panel remounts its fields when it
 * replaces every width at once.
 */
function KilometersField({
  initialKilometers,
  label,
  ariaLabel,
  onChange,
}: KilometersFieldProps) {
  const { t } = useLingui();
  const [text, setText] = useState(String(initialKilometers));
  const invalid = parseKilometers(text) === null;
  return (
    <TextField
      size="small"
      type="number"
      label={label}
      value={text}
      error={invalid}
      helperText={invalid ? t`Enter 0–100 km.` : undefined}
      sx={{ width: label === undefined ? 112 : 200 }}
      slotProps={{
        htmlInput: {
          min: 0,
          max: maximumBorderZoneKilometers,
          step: 0.5,
          'aria-label': ariaLabel,
        },
      }}
      onChange={(event) => {
        setText(event.target.value);
        const kilometers = parseKilometers(event.target.value);
        if (kilometers !== null) onChange(kilometers);
      }}
    />
  );
}

export function BorderZoneSettingsPanel() {
  const { t, i18n } = useLingui();
  const settings = useUiStore((state) => state.borderZoneSettings);
  const setSettings = useUiStore((state) => state.setBorderZoneSettings);
  const [countryQuery, setCountryQuery] = useState('');
  // Restoring the built-in widths remounts every field, dropping typed text.
  const [restoreCount, setRestoreCount] = useState(0);
  const locale = i18n.locale;
  const byName = (left: string, right: string) =>
    countryName(left, locale).localeCompare(countryName(right, locale), locale);
  const listed = Object.keys(settings.countryKilometers).sort(byName);
  const addable = countryCodes
    .filter((code) => !Object.hasOwn(settings.countryKilometers, code))
    .sort(byName);

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        <Trans>
          Zone width inside each country from its state border. Near a planned, viewed,
          or imported track the map shows the zones, and the track warns when it enters
          one. 0 km means no zone.
        </Trans>
      </Typography>
      <KilometersField
        key={restoreCount}
        initialKilometers={settings.defaultKilometers}
        label={t`Other countries, km`}
        onChange={(defaultKilometers) => {
          setSettings({ ...settings, defaultKilometers });
        }}
      />
      <Stack spacing={1}>
        {listed.map((code) => {
          const name = countryName(code, locale);
          return (
            <Stack
              key={`${code}:${String(restoreCount)}`}
              direction="row"
              spacing={1}
              sx={{ alignItems: 'center' }}
            >
              <Typography variant="body2" sx={{ flex: 1, minWidth: 0 }}>
                {name}
              </Typography>
              <KilometersField
                initialKilometers={
                  settings.countryKilometers[code] ?? settings.defaultKilometers
                }
                ariaLabel={t`${name}, km`}
                onChange={(kilometers) => {
                  setSettings({
                    ...settings,
                    countryKilometers: {
                      ...settings.countryKilometers,
                      [code]: kilometers,
                    },
                  });
                }}
              />
              <IconButton
                size="small"
                aria-label={t`Remove ${name}`}
                onClick={() => {
                  const { [code]: _removed, ...countryKilometers } =
                    settings.countryKilometers;
                  setSettings({ ...settings, countryKilometers });
                }}
              >
                <DeleteOutlineIcon fontSize="small" />
              </IconButton>
            </Stack>
          );
        })}
      </Stack>
      <Autocomplete<string>
        size="small"
        options={addable}
        value={null}
        inputValue={countryQuery}
        getOptionLabel={(code) => countryName(code, locale)}
        onInputChange={(_event, value, reason) => {
          if (reason !== 'reset') setCountryQuery(value);
        }}
        onChange={(_event, code) => {
          setCountryQuery('');
          if (code === null) return;
          setSettings({
            ...settings,
            countryKilometers: {
              ...settings.countryKilometers,
              [code]: settings.defaultKilometers,
            },
          });
        }}
        renderInput={(params) => <TextField {...params} label={t`Add country`} />}
      />
      <Box>
        <Button
          size="small"
          onClick={() => {
            setSettings(builtInBorderZoneSettings);
            setRestoreCount((count) => count + 1);
          }}
        >
          <Trans>Restore built-in values</Trans>
        </Button>
      </Box>
    </Stack>
  );
}
