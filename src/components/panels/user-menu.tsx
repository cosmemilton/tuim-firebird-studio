"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { logoutAction } from "@/actions/auth";
import type { Viewer } from "@/lib/action-result";
import { ActionButton, Button } from "@/components/ui/controls";
import { AppLink, Box, Inline } from "@/components/ui/primitives";
import { ChevronDown } from "@/components/ui/explorer-controls";
import { Inbox, LogOut, Mail, Settings, ShieldCheck } from "@/components/ui/icons";
import { useOperation } from "./use-operation";
import "./user-menu.css";

const links = [
  { href: "/convites", label: "Convites", name: "Convites de acesso", icon: Mail, admin: true },
  { href: "/historico-email", label: "Histórico de e-mail", name: "Histórico de e-mail", icon: Inbox, admin: true },
  { href: "/seguranca", label: "Segurança", name: "Segurança da conta", icon: ShieldCheck },
  { href: "/configuracoes", label: "Configurações", name: "Configurações", icon: Settings },
];

type Props = {
  viewer: Viewer;
  desktop?: boolean;
  pathname: string;
  locked: boolean;
  savingCodes: boolean;
  mfaEnabled: boolean;
  mailHistoryAvailable: boolean;
};

function actions(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLElement>("a[href], button:enabled"));
}

/** A navigation disclosure: links retain native Tab order, including the sign-out button. */
export function UserMenu({ viewer, desktop, pathname, locked, savingCodes, mfaEnabled, mailHistoryAvailable }: Props) {
  const router = useRouter();
  const { busy, run } = useOperation();
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [entry, setEntry] = useState<"first" | "last" | null>(null);
  const open = entry !== null;
  const visibleLinks = links.filter(link =>
    (!desktop || link.href === "/configuracoes") &&
    (!link.admin || viewer.role === "admin") && (link.href !== "/historico-email" || mailHistoryAvailable));
  const initials = viewer.name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase();

  useLayoutEffect(() => {
    if (!entry) return;
    const panel = document.getElementById(panelId);
    if (!panel) return;
    // Let the panel scroll to the focused action in short landscape viewports.
    actions(panel).at(entry === "first" ? 0 : -1)?.focus();
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !panel?.contains(event.target)) {
        setEntry(null);
      }
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [entry, panelId]);

  function close() {
    setEntry(null);
    trigger.current?.focus({ preventScroll: true });
  }

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const last = event.key === "ArrowUp" || event.key === "End";
    if (!open) {
      setEntry(last ? "last" : "first");
      return;
    }
    const panel = document.getElementById(panelId);
    if (!panel) return;
    const items = actions(panel);
    if (!items.length) return;
    const current = items.indexOf(event.target as HTMLElement);
    if (current < 0 || event.key === "Home" || event.key === "End") {
      items.at(last ? -1 : 0)?.focus();
    } else {
      items[(current + (last ? -1 : 1) + items.length) % items.length].focus();
    }
  }

  function logout() {
    close();
    void run(logoutAction, () => {
      router.replace("/login");
      router.refresh();
    });
  }

  return <Box className="user-menu" onKeyDown={navigate} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setEntry(null);
  }}>
    <ActionButton ref={trigger} type="button" variant="ghost" className="user-menu-trigger"
      aria-label={`Menu do usuário ${viewer.name}`} title={viewer.name}
      aria-expanded={open} aria-controls={open ? panelId : undefined}
      onClick={() => setEntry(open ? null : "first")}>
      <Box as="span" className="console-avatar" aria-hidden="true">{initials}</Box>
      <Inline className="user-menu-name">{viewer.name}</Inline>
      <ChevronDown size={16} aria-hidden="true" />
    </ActionButton>
    {open && <Box className="user-menu-panel" id={panelId} role="group" aria-label="Opções da conta">
      <Inline className="user-menu-owner">{viewer.name}</Inline>
      {!locked && visibleLinks.map(({ href, label, name, icon: Icon }) =>
          <AppLink key={href} href={href} className="user-menu-item" aria-label={name}
            aria-current={pathname === href ? "page" : undefined} onClick={close}>
            <Icon size={17} aria-hidden="true" /><Inline>{label}</Inline>
            {href === "/seguranca" && mfaEnabled && <Inline className="user-menu-mfa">MFA ativo</Inline>}
          </AppLink>)}
      <Box className="user-menu-exit">
        <Button type="button" variant="ghost" className="user-menu-item" aria-label="Sair"
          loading={busy} disabled={savingCodes}
          title={savingCodes ? "Confirme que guardou os códigos antes de sair" : "Sair do console"}
          icon={<LogOut size={17} aria-hidden="true" />} onClick={logout}>Sair</Button>
      </Box>
    </Box>}
  </Box>;
}
