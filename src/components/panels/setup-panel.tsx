import { Box, Inline, Text } from "@/components/ui/primitives";
import { Terminal } from "@/components/ui/icons";
import { PublicShell } from "./public-shell";

export function SetupPanel() {
  return <PublicShell title="Preparar instalação" description="No servidor do Tuim, execute o comando e defina a senha de Administrator.">
    <Box className="setup-command"><Terminal size={18} aria-hidden="true" /><Inline>npm run setup</Inline></Box>
    <Text className="field-help">Depois, atualize esta página para entrar.</Text>
  </PublicShell>;
}

