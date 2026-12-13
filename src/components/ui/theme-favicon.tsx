"use client";

import { Box } from "./primitives";
import { useCmTheme } from "cosmemilton-ui/theme";
import light from "./tuim-claro.png";
import dark from "./tuim-escuro.png";

export function ThemeFavicon() {
  const { theme } = useCmTheme();
  const icon = theme.colorScheme === "dark" ? dark : light;
  return <Box as="link" rel="icon" type="image/png" sizes="256x256" href={icon.src} />;
}
