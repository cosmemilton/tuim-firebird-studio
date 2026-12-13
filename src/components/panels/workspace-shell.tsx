"use client";

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { Viewer } from "@/lib/action-result";
import { productName } from "@/lib/product";
import { Brand } from "./public-shell";
import { AppLink, Box, Header, Inline, Main } from "@/components/ui/primitives";
import { Database } from "@/components/ui/icons";
import { UserMenu } from "./user-menu";
import "./workspace-chrome.css";

type WorkspaceRestriction = "recovery" | "enrollment" | null;
const WorkspaceLock = createContext<((value: WorkspaceRestriction) => void) | null>(null);

/** Reflect MFA enrollment in the shared header before the next server render. */
export function useWorkspaceLock(restriction: WorkspaceRestriction) {
  const setRestriction = useContext(WorkspaceLock);
  useLayoutEffect(() => {
    setRestriction?.(restriction);
    return () => setRestriction?.(null);
  }, [restriction, setRestriction]);
}

function ConsoleBrand({ locked }: { locked: boolean }) {
  const brand = <Brand workspace />;
  return locked
    ? <Box className="console-wordmark">{brand}</Box>
    : <AppLink className="console-wordmark" href="/" aria-label={`${productName} — Início`}>{brand}</AppLink>;
}

export function WorkspaceShell({ viewer, desktop, restriction, mfaEnabled, mailHistoryAvailable, children }: {
  viewer: Viewer; desktop?: boolean; restriction: WorkspaceRestriction; mfaEnabled: boolean; mailHistoryAvailable: boolean; children: ReactNode;
}) {
  const pathname = usePathname().replace(/\/+$/, "") || "/";
  const explorer = pathname === "/" || pathname === "/explorador";
  const management = ["/convites", "/seguranca", "/configuracoes", "/historico-email"].includes(pathname);
  const [localRestriction, setLocalRestriction] = useState<WorkspaceRestriction>(null);
  const locked = Boolean(restriction || localRestriction);
  const savingCodes = restriction === "recovery" || localRestriction === "recovery";
  return <WorkspaceLock.Provider value={setLocalRestriction}>
    <Box className={locked ? "workspace workspace-restricted" : "workspace"} data-explorer={explorer}
      data-management={management ? pathname : undefined}>
      <Header className="workspace-header">
        <Box className="header-art" aria-hidden="true" />
        <Box className="header-inner">
          <ConsoleBrand locked={locked} />
          <Box as={locked ? "div" : "nav"} aria-label={locked ? undefined : "Menu principal"} className="workspace-nav">
            {!locked && !explorer && <AppLink href="/" className="workspace-link" aria-label="Explorador de bancos" title="Explorador de bancos">
              <Database size={16} aria-hidden="true" /><Inline>Explorador</Inline>
            </AppLink>}
            <UserMenu key={pathname} viewer={viewer} desktop={desktop} pathname={pathname} locked={locked}
              savingCodes={savingCodes} mfaEnabled={mfaEnabled} mailHistoryAvailable={mailHistoryAvailable} />
          </Box>
        </Box>
      </Header>
      <Main className="workspace-main">
        {management && <Box className="management-art" aria-hidden="true">
          <Box className="management-wave management-wave-top" />
          <Box className="management-wave management-wave-bottom" />
        </Box>}
        {children}
      </Main>
    </Box>
  </WorkspaceLock.Provider>;
}
