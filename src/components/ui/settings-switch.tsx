import { Switch } from "./controls";
import { Box, Inline } from "./primitives";

export function SettingsSwitch({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  return <Box className="settings-switch-row">
    <Inline>{label}</Inline>
    <Switch aria-label={label} checked={checked} onCheckedChange={onChange} disabled={disabled} />
  </Box>;
}
