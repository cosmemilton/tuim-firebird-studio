"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { checkFirebirdResultAccessAction } from "@/actions/firebird-catalog";
import type { ActionFailure } from "@/lib/action-result";
import type { FirebirdGrid } from "@/lib/firebird-catalog";
import { Box } from "@/components/ui/primitives";
import { CatalogGrid } from "./catalog-presentation";
import { useGridExport, type ExportContext } from "./grid-export";

type AccessProps = {
  id: string; revision: number; result: object; onFailure: (failure: ActionFailure) => void; ownerId?: string;
};

// A cached grid or private draft must be authorized again on return.
export function useResultAccess({ id, revision, result, onFailure, ownerId }: AccessProps, active = true) {
  const [allowed, setAllowed] = useState(false);
  const failureHandler = useRef(onFailure);
  useLayoutEffect(() => { failureHandler.current = onFailure; }, [onFailure]);

  useLayoutEffect(() => {
    if (!active) { setAllowed(false); return; }
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function verify(conceal: boolean) {
      const request = ++generation;
      clearTimeout(timer);
      if (conceal || document.hidden) setAllowed(false);
      if (document.hidden) return;
      try {
        const result = await checkFirebirdResultAccessAction(id, revision, ownerId);
        if (request !== generation) return;
        if (!result.ok) { failureHandler.current(result.error); return; }
        setAllowed(true);
        timer = setTimeout(() => void verify(false), 30_000);
      } catch {
        if (request === generation) failureHandler.current({ code: "INTERNAL", message: "Não foi possível confirmar o acesso. Tente novamente." });
      }
    }
    const resume = () => { void verify(true); };
    resume();
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      ++generation;
      clearTimeout(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [id, revision, result, ownerId, active]);
  return allowed;
}

export function ResultAccess({ children, ...props }: AccessProps & { children: ReactNode }) {
  const allowed = useResultAccess(props);
  if (!allowed) return <Box className="sql-results-status" role="status">Verificando acesso ao resultado…</Box>;
  return children;
}

type SqlGridProps = ExportContext & { grid: FirebirdGrid };

function AuthorizedResult({ grid, ...context }: SqlGridProps) {
  const { control, shortcut } = useGridExport(context, grid, "Resultado SQL");
  const count = grid.rows.length;
  return <>
    <Box className="sql-result-toolbar" onKeyDown={shortcut}>
      <Box role="status" className="sql-result-count">{grid.truncated
        ? `Primeiras ${count} linhas. Há mais registros no banco.`
        : `${count} ${count === 1 ? "linha retornada" : "linhas retornadas"}.`}</Box>
      {control}
    </Box>
    <Box className="sql-result-grid" onKeyDown={shortcut}><CatalogGrid grid={grid} label="Resultado da consulta SQL"
      emptyText="Nenhum registro corresponde à consulta." /></Box>
  </>;
}

export function SqlResultGrid(props: SqlGridProps) {
  return <ResultAccess id={props.id} revision={props.revision} ownerId={props.ownerId} result={props.grid} onFailure={props.onFailure}>
    <AuthorizedResult {...props} />
  </ResultAccess>;
}
