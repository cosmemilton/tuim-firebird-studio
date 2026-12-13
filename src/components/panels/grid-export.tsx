"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { checkFirebirdResultAccessAction, getFirebirdExportTargetAction } from "@/actions/firebird-catalog";
import type { ActionFailure } from "@/lib/action-result";
import type { FirebirdCatalog, FirebirdGrid } from "@/lib/firebird-catalog";
import type { FirebirdLogin } from "@/lib/firebird-connections";
import { Button, useNotice } from "@/components/ui/controls";
import { Download } from "@/components/ui/object-icons";
import { Inline } from "@/components/ui/primitives";
import { ObjectExport } from "./object-export";

export type ExportContext = {
  id: string; revision: number; ownerId: string; temporary?: FirebirdLogin;
  catalog: FirebirdCatalog; active: boolean; onFailure: (failure: ActionFailure) => void;
};

export function useGridExport(context: ExportContext, grid: FirebirdGrid, name: string, current?: number, initialTarget?: string) {
  const { id, revision, ownerId, catalog, active, temporary } = context;
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const generation = useRef(0);
  const onFailure = useRef(context.onFailure);
  const notice = useNotice();
  const tables = useMemo(() => {
    const names = catalog.groups.find(group => group.kind === "table")?.names ?? [];
    // The active table may be on a later page of the tree.
    return initialTarget && !names.includes(initialTarget) ? [initialTarget, ...names] : names;
  }, [catalog, initialTarget]);

  useLayoutEffect(() => { onFailure.current = context.onFailure; }, [context.onFailure]);
  useLayoutEffect(() => {
    setOpen(false);
    setOpening(false);
    return () => { generation.current++; };
  }, [id, revision, ownerId, grid, active, current, tables]);

  const deny = useCallback((failure: ActionFailure) => {
    setOpen(false);
    onFailure.current(failure);
  }, []);

  async function verify() {
    if (!active || document.hidden) return false;
    const request = generation.current;
    try {
      const result = await checkFirebirdResultAccessAction(id, revision, ownerId);
      if (generation.current !== request || document.hidden) return false;
      if (result.ok) return true;
      deny(result.error);
    } catch {
      if (generation.current === request) notice.error("Não foi possível confirmar o acesso à amostra.");
    }
    return false;
  }

  const loadTarget = useCallback(async (table: string) => {
    if (!active || !tables.includes(table)) return;
    const request = generation.current;
    try {
      const result = await getFirebirdExportTargetAction(id, revision, ownerId, table, temporary);
      if (generation.current !== request) return;
      if (result.ok && result.data.name === table) return result.data;
      if (!result.ok && ["UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "CONFLICT", "NOT_FOUND"].includes(result.error.code)) {
        deny(result.error);
        return;
      }
      notice.error(result.ok ? "Confira a tabela de destino." : result.error.message);
    } catch {
      if (generation.current === request) notice.error("Não foi possível conferir a estrutura da tabela de destino.");
    }
  }, [active, tables, id, revision, ownerId, temporary, deny, notice]);

  async function show() {
    if (open || opening || !grid.rows.length) return;
    const request = generation.current;
    setOpening(true);
    if (await verify() && request === generation.current) setOpen(true);
    if (request === generation.current) setOpening(false);
  }
  function shortcut(event: KeyboardEvent) {
    if (event.target instanceof HTMLElement && event.target.closest('[role="dialog"], [role="alertdialog"]')) return;
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "e" && !open) {
      event.preventDefault();
      void show();
    }
  }
  const control = <>
    <Button type="button" size="sm" variant="outline" disabled={!grid.rows.length || opening} aria-haspopup="dialog"
      aria-label="Exportar dados" aria-keyshortcuts="Control+Shift+E Meta+Shift+E" title="Exportar dados (Ctrl+Shift+E)"
      icon={<Download size={16} />} onClick={() => void show()}>
      <Inline className={current === undefined ? undefined : "fb-action-label"}>Exportar dados</Inline>
    </Button>
    {open && active && <ObjectExport name={name} grid={grid} current={current} initialTarget={initialTarget}
      tables={tables} loadTarget={loadTarget} verify={verify} close={() => setOpen(false)} />}
  </>;
  return { control, shortcut };
}
