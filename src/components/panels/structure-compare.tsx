"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { checkFirebirdComparisonAccessAction, compareFirebirdStructureAction } from "@/actions/firebird-compare";
import type { ActionFailure, ActionResult } from "@/lib/action-result";
import { changedColumns, comparisonReport, presenceLabel } from "@/lib/comparison-report";
import { firebirdCategories } from "@/lib/firebird-catalog";
import type { CompareSource, ComparisonItem, FirebirdComparison } from "@/lib/firebird-compare";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { ArrowLeft, ArrowRight, Download, GitCompareArrows, Search } from "@/components/ui/catalog-icons";
import { useTextDownload } from "@/components/ui/text-download";
import { Button, Input, Select, useNotice } from "@/components/ui/controls";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import { CatalogGrid, objectTypeLabel } from "./catalog-presentation";
import { ResultAccess } from "./sql-result-grid";
import "./structure-compare.css";

type Props = {
  ownerId: string;
  records: FirebirdConnection[];
  login: (record: FirebirdConnection) => FirebirdLogin | undefined;
  active: boolean;
  onAuthorizationFailure: (record?: FirebirdConnection) => void;
};

const connectionKey = (record: FirebirdConnection) => record.id + "/" + record.revision;

function invert(item: ComparisonItem): ComparisonItem {
  return {
    ...item, typeFirst: item.typeSecond, typeSecond: item.typeFirst,
    presence: item.presence === "both" ? "both" : item.presence === "first" ? "second" : "first",
  };
}

type Filter = { term: string; differences: boolean };
const initialFilter: Filter = { term: "", differences: false };

function matchingObjects(items: ComparisonItem[], filter: Filter) {
  const needle = filter.term.trim().toLocaleLowerCase("pt-BR");
  return items.filter(item => item.kind !== "column" && (!filter.differences || item.presence !== "both") && (!needle ||
    (objectTypeLabel(item.kind) + " " + item.name).toLocaleLowerCase("pt-BR").includes(needle)));
}

function ObjectList({ filtered, filter, onTerm }: { filtered: ComparisonItem[]; filter: Filter; onTerm: (term: string) => void }) {
  const [limit, setLimit] = useState(200);
  const rows = filtered.slice(0, limit).map(item => [
    item.kind === "column" ? "Coluna" : objectTypeLabel(item.kind), item.name, presenceLabel[item.presence],
  ]);
  return <Box className="structure-compare-list">
    <Input type="search" label="Filtrar por nome ou tipo" autoComplete="off" spellCheck={false}
      startIcon={<Search size={15} />} value={filter.term} onChange={event => { onTerm(event.currentTarget.value); setLimit(200); }} />
    <CatalogGrid label="Objetos comparados" emptyText={filter.term.trim() ? "Nenhum objeto corresponde ao filtro."
      : filter.differences ? "Nenhum objeto exclusivo confirmado na lista." : "Nenhum objeto listado."}
      grid={{ columns: ["Tipo", "Objeto", "Presença"], rows, truncated: filtered.length > limit }} />
    {filtered.length > limit && <Button type="button" size="sm" variant="outline" onClick={() => setLimit(limit + 200)}>
      Mostrar mais objetos ({limit} de {filtered.length})
    </Button>}
  </Box>;
}

type DownloadAccess = {
  firstName: string; secondName: string;
  authorize: () => Promise<ActionResult<null>>;
  fail: (error: ActionFailure) => void;
};

function DownloadComparison({ result, items, filter, access }: {
  result: FirebirdComparison; items: ComparisonItem[]; filter: Filter; access: DownloadAccess;
}) {
  const { anchor, download } = useTextDownload("comparacao-estrutura", "txt");
  const [checking, setChecking] = useState(false);
  const pending = useRef<symbol | null>(null);
  const notice = useNotice();
  // Changing a filter invalidates a pending download even if the pair is unchanged.
  useLayoutEffect(() => {
    setChecking(false);
    return () => { pending.current = null; };
  }, [result, filter, access.firstName, access.secondName]);

  async function save() {
    if (pending.current || document.hidden) return;
    const request = Symbol();
    pending.current = request;
    setChecking(true);
    try {
      const allowed = await access.authorize();
      if (pending.current !== request || document.hidden) return;
      if (!allowed.ok) { access.fail(allowed.error); return; }
      const report = comparisonReport(access.firstName, access.secondName, result, items, filter.differences, !!filter.term.trim());
      download(report);
    } catch {
      if (pending.current === request) notice.error("Não foi possível baixar a comparação. Tente novamente.");
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setChecking(false);
      }
    }
  }
  return <>
    {anchor}
    <Button type="button" size="sm" variant="outline" icon={<Download size={15} aria-hidden="true" />}
      title="Baixar o inventário filtrado e as diferenças de colunas em TXT"
      loading={checking} disabled={checking} onClick={() => void save()}>Baixar comparação</Button>
  </>;
}

function Comparison({ result, onTable, filter, onFilter, access }: {
  result: FirebirdComparison; onTable: (table: string) => void; filter: Filter; onFilter: (next: Filter) => void;
  access: DownloadAccess;
}) {
  const filtered = matchingObjects(result.items, filter);
  const tables = result.items.filter(item => item.kind === "table" && item.presence === "both");
  const exclusive = result.items.filter(item => item.presence !== "both").length;
  const changed = changedColumns(result.columns);
  const rows = (filter.differences ? changed : result.columns)
    .map(item => [item.name, item.typeFirst ?? "—", item.typeSecond ?? "—", presenceLabel[item.presence]]);
  const limited = result.incompleteKinds.map(kind => firebirdCategories[kind]).join(", ");
  return <>
    <Box className="structure-compare-summary">
      <Box role="status" className="structure-compare-status">
        {result.partial && <>Comparação parcial ({limited}). Ausências incertas foram omitidas. </>}
        {result.items.length === 1 ? "1 objeto listado" : result.items.length + " objetos listados"}
        {" · "}{exclusive === 1 ? "1 exclusivo" : exclusive + " exclusivos"}
        {" · "}{tables.length === 1 ? "1 tabela em comum" : tables.length + " tabelas em comum"}
        {result.table && <> · {changed.length === 1 ? "1 coluna com diferença" : changed.length + " colunas com diferenças"}</>}
      </Box>
      <Box className="structure-compare-actions">
        <Button type="button" size="sm" aria-pressed={filter.differences} icon={<GitCompareArrows size={15} />}
          title="Filtrar objetos exclusivos e colunas exclusivas ou com tipos diferentes"
          variant={filter.differences ? undefined : "outline"} onClick={() => onFilter({ ...filter, differences: !filter.differences })}>
          Só diferenças
        </Button>
        <DownloadComparison result={result} filter={filter} items={filtered} access={access} />
      </Box>
    </Box>
    <Box className="structure-compare-grids">
      <ObjectList filtered={filtered} filter={filter} onTerm={term => onFilter({ ...filter, term })} />
      <Box className="structure-compare-list">
        <Select label="Tabela em comum" value={result.table ?? ""} disabled={!tables.length}
          options={tables.map(({ name }) => ({ value: name, label: name }))} onChange={onTable} />
        {result.table
          ? <CatalogGrid label="Colunas comparadas" emptyText="Nenhuma diferença de nome ou tipo nas colunas listadas."
            grid={{ columns: ["Coluna", "Tipo no primeiro", "Tipo no segundo", "Presença"], rows, truncated: false }} />
          : <Text>{tables.length ? "Selecione uma tabela para comparar os nomes e tipos das colunas." : "Nenhuma tabela em comum na lista."}</Text>}
      </Box>
    </Box>
  </>;
}

export function StructureCompare({ records, login, active, ownerId, onAuthorizationFailure }: Props) {
  const [[firstKey, secondKey], setPair] = useState(["", ""]);
  const [result, setResult] = useState<FirebirdComparison>();
  const [filter, setFilter] = useState(initialFilter);
  const [busy, setBusy] = useState(false);
  const pending = useRef<symbol | null>(null);
  const notice = useNotice();
  const first = records.find(record => connectionKey(record) === firstKey);
  const second = records.find(record => connectionKey(record) === secondKey);
  const valid = first && second && first.id !== second.id;
  const options = records.map((record, index) => ({
    value: connectionKey(record),
    label: records.some(other => other.id !== record.id && other.name === record.name)
      ? record.name + " · " + (record.environment || record.host) + " (" + (index + 1) + ")" : record.name,
  }));

  // A closed or revised connection must not recover a cached comparison on reconnect.
  const currentFirst = first ? firstKey : "";
  const currentSecond = second ? secondKey : "";
  useLayoutEffect(() => {
    if (currentFirst !== firstKey || currentSecond !== secondKey) {
      setPair([currentFirst, currentSecond]);
      setResult(undefined);
      setFilter(initialFilter);
    }
    setBusy(false);
    return () => { pending.current = null; };
  }, [active, firstKey, secondKey, currentFirst, currentSecond]);

  function fail(failure: ActionFailure, denied?: FirebirdConnection) {
    setResult(undefined);
    setFilter(initialFilter);
    notice.error(failure.message);
    if (["UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "CONFLICT", "NOT_FOUND"].includes(failure.code)) {
      onAuthorizationFailure(denied);
    }
  }

  function select(left: string, right: string) {
    setPair([left, right]);
    setFilter(initialFilter);
    setResult(undefined);
  }

  function swap() {
    if (!valid || busy) return;
    setPair([secondKey, firstKey]);
    if (result) setResult({ ...result, items: result.items.map(invert), columns: result.columns.map(invert) });
  }

  function source(record: FirebirdConnection): CompareSource {
    return { id: record.id, revision: record.revision, temporary: login(record) };
  }

  async function compare(table?: string) {
    if (!active || !valid || pending.current) return;
    const request = Symbol();
    pending.current = request;
    setBusy(true);
    setResult(undefined);
    try {
      const reply = await compareFirebirdStructureAction(source(first), source(second), table);
      if (pending.current !== request) return;
      if (reply.ok) setResult(reply.data);
      else fail(reply.error);
    } catch {
      if (pending.current === request) fail({ code: "INTERNAL", message: "Não foi possível comparar os bancos. Tente novamente." });
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  if (!active) return null;
  return <Section className="structure-compare" aria-label="Comparar estrutura">
    <Heading level={2}>Comparar estrutura</Heading>
    <Text>{records.length < 2 ? "Conecte dois bancos no Explorador para comparar suas estruturas."
      : "A comparação considera o nome e o tipo de cada objeto. A presença nos dois bancos não garante definições iguais."}</Text>
    <Box className="structure-compare-controls">
      <Select label="Primeiro banco" value={currentFirst} options={options.filter(option => option.value !== currentSecond)}
        disabled={records.length < 2} onChange={value => select(value, currentSecond)} />
      <Button type="button" size="sm" variant="outline" shape="square" iconOnly aria-label="Inverter bancos"
        title="Inverter bancos" disabled={!valid || busy} onClick={swap}
        icon={<Box as="span" className="structure-compare-swap" aria-hidden="true"><ArrowRight size={16} /><ArrowLeft size={16} /></Box>} />
      <Select label="Segundo banco" value={currentSecond} options={options.filter(option => option.value !== currentFirst)}
        disabled={records.length < 2} onChange={value => select(currentFirst, value)} />
      <Button type="button" size="sm" tone="primary" icon={<Search size={15} />} disabled={!valid || busy}
        loading={busy} loadingLabel="Comparando…" onClick={() => compare(result?.table)}>Comparar</Button>
    </Box>
    {busy && <Box role="status" className="structure-compare-status">Comparando estruturas…</Box>}
    {valid && result && <ResultAccess id={first.id} revision={first.revision} ownerId={ownerId} result={result} onFailure={error => fail(error, first)}>
      <ResultAccess id={second.id} revision={second.revision} ownerId={ownerId} result={result} onFailure={error => fail(error, second)}>
        <Comparison result={result} onTable={compare} filter={filter} onFilter={setFilter}
          access={{ firstName: first.name, secondName: second.name, fail,
            authorize: () => checkFirebirdComparisonAccessAction(
              { id: first.id, revision: first.revision }, { id: second.id, revision: second.revision }, ownerId),
          }} />
      </ResultAccess>
    </ResultAccess>}
  </Section>;
}
