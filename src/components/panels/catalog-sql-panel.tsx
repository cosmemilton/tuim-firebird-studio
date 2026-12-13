"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { getFirebirdRowsAction, prepareFirebirdPlanAction } from "@/actions/firebird-catalog";
import type { ActionFailure } from "@/lib/action-result";
import type { FirebirdCatalog, FirebirdDiagnostics, FirebirdGrid } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { readSelect } from "@/lib/read-select";
import { Button, Textarea, useNotice } from "@/components/ui/controls";
import { Terminal } from "@/components/ui/icons";
import { Box } from "@/components/ui/primitives";
import { CatalogIcon } from "@/components/ui/catalog-icons";
import { ResultAccess, SqlResultGrid, useResultAccess } from "./sql-result-grid";
import { SqlPlan, SqlPerformance } from "./sql-diagnostics";
import { SavedQueries } from "./saved-queries";
import "./catalog-sql-panel.css";

const diagnosticsTabs = [{ value: "plan", label: "Plano" }, { value: "performance", label: "Desempenho" }] as const;
const tabs = [{ value: "query", label: "Consulta" }, { value: "result", label: "Resultado" }, ...diagnosticsTabs] as const;
type View = (typeof tabs)[number]["value"];
type Execution = { status: "idle" } | { status: "loading"; preparing: boolean } | { status: "failed"; message: string }
  | { status: "prepared"; diagnostics: FirebirdDiagnostics } | { status: "ready"; grid: FirebirdGrid };

export function CatalogSqlPanel({ record, temporary, catalog, initialObject, active, ownerId, onAuthorizationFailure }: {
  record: FirebirdConnection; temporary?: FirebirdLogin; catalog: FirebirdCatalog; initialObject?: string;
  active: boolean; ownerId: string; onAuthorizationFailure: () => void;
}) {
  const id = useId();
  const [source, setSource] = useState(() => {
    const relation = initialObject || catalog.groups.find(group => group.kind === "table" && group.names.length)?.names[0];
    return relation ? 'SELECT FIRST 50 * FROM "' + relation.replaceAll('"','""') + '";' : "";
  });
  const [baseline, setBaseline] = useState(source);
  const [openVersion, setOpenVersion] = useState(0);
  const restored = openVersion > 0;
  const [view, setView] = useState<View>("query");
  const [result, setResult] = useState<Execution>({status: "idle"});
  const [syntaxError, setSyntaxError] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const focusAfterOpen = useRef(false);
  const pending = useRef<symbol | null>(null);
  const selected = useRef(active);
  const notice = useNotice();
  useLayoutEffect(() => {
    selected.current = active;
    if (!active && pending.current) {
      pending.current = null;
      setResult({ status: "idle" });
    }
  }, [active]);
  useLayoutEffect(() => () => { pending.current = null; }, []);
  const editing = active && view === "query";
  const authorized = useResultAccess({
    id: record.id, revision: record.revision, result: record, ownerId,
    onFailure: error => {
      if (selected.current) notice.error(error.message);
      onAuthorizationFailure();
    },
  }, editing && restored);
  const locked = restored && !authorized;

  useLayoutEffect(() => {
    if (!editing || locked || !focusAfterOpen.current) return;
    const frame = requestAnimationFrame(() => {
      focusAfterOpen.current = false;
      editor.current?.focus();
      editor.current?.setSelectionRange(0, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, locked, openVersion]);

  function restore(sql: string) {
    focusAfterOpen.current = true;
    setSource(sql);
    setBaseline(sql);
    setOpenVersion(previous => previous + 1);
    setSyntaxError("");
    setResult({ status: "idle" });
  }

  function selectTab(next: View) {
    setView(next);
    document.getElementById(id + "-tab-" + next)?.focus({preventScroll: true});
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const index = tabs.findIndex(tab => tab.value === view);
    switch (event.key) {
      case "Home": selectTab("query"); break;
      case "End": selectTab("performance"); break;
      case "ArrowLeft": selectTab(tabs[(index + tabs.length - 1) % tabs.length].value); break;
      case "ArrowRight": selectTab(tabs[(index + 1) % tabs.length].value); break;
      default: return;
    }
    event.preventDefault();
  }
  function fail(failure: ActionFailure) {
    setResult({status: "failed", message: failure.message});
    if (selected.current) notice.error(failure.message);
    if (["UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "NOT_FOUND", "CONFLICT"].includes(failure.code)) onAuthorizationFailure?.();
  }
  async function execute(preparing = false) {
    if (!editing || locked || pending.current || !source.trim()) return;
    let statement: ReturnType<typeof readSelect>;
    try { statement = readSelect(source, catalog); }
    catch (error) {
      const message = error instanceof Error ? error.message : "Confira a sintaxe da consulta.";
      setSyntaxError(message);
      setResult({status: "idle"});
      editor.current?.focus();
      notice.error(message);
      return;
    }
    const request = Symbol();
    pending.current = request;
    setSyntaxError("");
    setResult({status: "loading", preparing});
    selectTab(preparing ? "plan" : "result");
    try {
      const { object, options } = statement;
      if (preparing) {
        const reply = await prepareFirebirdPlanAction(record.id, record.revision, ownerId, object, options, temporary);
        if (pending.current !== request) return;
        if (reply.ok) setResult({status: "prepared", diagnostics: reply.data});
        else fail(reply.error);
        return;
      }
      const reply = await getFirebirdRowsAction(record.id, record.revision, object, temporary, options, ownerId);
      if (pending.current !== request) return;
      if (reply.ok) setResult({status: "ready", grid: reply.data});
      else fail(reply.error);
    } catch {
      if (pending.current === request) fail({code: "INTERNAL", message: "O console não respondeu. Tente executar a consulta novamente."});
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }
  const diagnostics = result.status === "prepared" ? result.diagnostics : result.status === "ready" ? result.grid.diagnostics : undefined;
  const busy = result.status === "loading";
  const progress = result.status === "loading" && result.preparing ? "Preparando plano…" : "Executando consulta…";
  const blocked = locked || busy || !source.trim();
  return <Box as="section" className="catalog-sql-panel obj-surface" aria-label={"Editor SQL de " + record.name}>
    <Box className="sql-view-tabs" role="tablist" aria-label="Consulta e resultado">
      {tabs.map(tab => <Button key={tab.value} type="button" variant="ghost" className="sql-view-tab" role="tab"
        id={id + "-tab-" + tab.value} aria-controls={id + "-" + tab.value} aria-selected={view === tab.value}
        tabIndex={view === tab.value ? 0 : -1} onClick={() => selectTab(tab.value)} onKeyDown={navigate}>{tab.label}</Button>)}
    </Box>
    <Box className="sql-query-view" role="tabpanel" id={id + "-query"} aria-labelledby={id + "-tab-query"} hidden={view !== "query"}>
      <Textarea ref={editor} className="catalog-sql-source" label="Consulta SQL" spellCheck={false} maxLength={4096}
        disabled={locked || busy} autoComplete="off"
        aria-invalid={Boolean(syntaxError)} aria-describedby={syntaxError ? id + "-syntax" : id + "-help"}
        value={locked ? "" : source} onChange={event => {
          setSource(event.currentTarget.value);
          setSyntaxError("");
          setResult({status:"idle"});
        }}
        onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void execute(); }
        }} />
      {syntaxError && <Box as="span" id={id + "-syntax"} className="cm-sr-only">{syntaxError}</Box>}
      <Box className="sql-editor-toolbar">
        <Box className="sql-editor-help" id={id + "-help"}>Consulte até 50 registros de uma tabela ou view. Use SELECT com FIRST, WHERE por igualdade ou IS NULL, e ORDER BY.</Box>
        <Box className="sql-editor-actions">
          <SavedQueries ownerId={ownerId} connectionId={record.id} revision={record.revision} source={locked ? "" : source}
            active={editing} disabled={locked || result.status === "loading"} dirty={source !== baseline}
            onSaved={() => setBaseline(source)} onRestore={restore} onAuthorizationFailure={onAuthorizationFailure} />
          <Button type="button" size="sm" variant="outline" icon={<CatalogIcon kind="index" size={16} />}
            title="Preparar o plano sem executar a consulta" disabled={blocked}
            loading={result.status === "loading" && result.preparing} onClick={() => void execute(true)}>Preparar plano</Button>
          <Button type="button" size="sm" tone="primary" className="sql-run-button" icon={<Terminal size={16} aria-hidden="true" />}
            aria-keyshortcuts="Control+Enter Meta+Enter" title="Executar consulta (Ctrl+Enter)"
            loading={result.status === "loading" && !result.preparing} disabled={blocked} onClick={() => void execute()}>Executar consulta</Button>
        </Box>
      </Box>
    </Box>
    <Box className="sql-result-view" role="tabpanel" id={id + "-result"} aria-labelledby={id + "-tab-result"}
      tabIndex={0} hidden={view !== "result"}>
      {result.status === "idle" && <Box className="sql-results-status">Execute uma consulta para ver o resultado.</Box>}
      {result.status === "prepared" && <Box className="sql-results-status">Consulta apenas preparada. Execute uma consulta para ver o resultado.</Box>}
      {busy && <Box className="sql-results-status" role="status">{progress}</Box>}
      {result.status === "failed" && <Box className="sql-results-status" role="status">Falha na consulta. {result.message}</Box>}
      {active && view === "result" && result.status === "ready" &&
        <SqlResultGrid id={record.id} revision={record.revision} ownerId={ownerId} temporary={temporary}
          active={active} catalog={catalog} grid={result.grid} onFailure={fail} />}
    </Box>
    {diagnosticsTabs.map(({ value }) => <Box key={value} className="sql-diagnostic-view" role="tabpanel"
      id={id + "-" + value} aria-labelledby={id + "-tab-" + value} tabIndex={0} hidden={view !== value}>
      {view === value && active && (diagnostics
        ? <ResultAccess id={record.id} revision={record.revision} ownerId={ownerId} result={diagnostics} onFailure={fail}>
            {value === "plan" ? <SqlPlan diagnostics={diagnostics} /> : <SqlPerformance diagnostics={diagnostics} />}
          </ResultAccess>
        : <Box className="sql-results-status" role="status">{busy ? progress
          : result.status === "failed" ? result.message
          : result.status === "ready" ? "Diagnóstico indisponível para este resultado."
          : value === "plan" ? "Use Preparar plano ou execute a consulta para ver o plano do Firebird."
          : "Execute a consulta para ver o desempenho."}</Box>)}
    </Box>)}
  </Box>;
}
