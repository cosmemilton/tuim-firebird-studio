import { ActionButton } from "./controls";
import { Box } from "./primitives";

export function SettingsSave({ label }: { label: string }) {
  return <Box className="settings-save-row">
    <ActionButton type="submit" tone="primary">{label}</ActionButton>
  </Box>;
}
