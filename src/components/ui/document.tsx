import { createElement, type ReactNode } from "react";
import { CmThemeScript } from "cosmemilton-ui/server";
import "cosmemilton-ui/styles.css";
import { ThemeProvider, ToastProvider } from "./controls";
import { Box } from "./primitives";
import { layoutStorageKey } from "./appearance";
import { ThemeFavicon } from "./theme-favicon";

// CM restores the palette first. Use it to migrate the previous layout only once,
// before paint, even if the first thing the user changes is the palette.
const layoutScript = `(() => {
  const root = document.documentElement;
  const key = ${JSON.stringify(layoutStorageKey)};
  const initial = root.dataset.theme === 'cm-dark' ? 'b' : 'a';
  try {
    const stored = localStorage.getItem(key);
    if (stored === 'a' || stored === 'b') {
      root.dataset.layout = stored;
      return;
    }
    localStorage.setItem(key, initial);
  } catch {}
  root.dataset.layout = initial;
})();`;

export function Document({ children }: { children: ReactNode }) {
  return createElement("html", { lang: "pt-BR", "data-console": "firebird", suppressHydrationWarning: true },
    createElement("head", null, <CmThemeScript defaultThemeName="cm-green" />,
      <Box as="script" id="console-layout-script">{layoutScript}</Box>),
    createElement("body", null,
      <ThemeProvider defaultThemeName="cm-green">
        <ThemeFavicon />
        <ToastProvider position="bottom-right">{children}</ToastProvider>
      </ThemeProvider>),
  );
}

