"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTextDownload } from "@/components/ui/text-download";
import type { FirebirdExportField, FirebirdExportTarget, FirebirdGrid } from "@/lib/firebird-catalog";
import { exportColumns, exportRows } from "@/lib/firebird-export";
import { generateScript, scriptCompatibility, type ScriptMapping, type ScriptMode } from "@/lib/firebird-script";
import { Button, Select, useNotice } from "@/components/ui/controls";
import { Copy } from "@/components/ui/catalog-icons";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/explorer-controls";
import { Download } from "@/components/ui/object-icons";
import { Box, Inline, Text } from "@/components/ui/primitives";

type Props = {
  name: string; grid: FirebirdGrid; current?: number;
  verify: () => Promise<boolean>; close: () => void;
  tables: string[]; loadTarget: (name: string) => Promise<FirebirdExportTarget | undefined>; initialTarget?: string;
};
type Format = ScriptMode | "csv";
type Roles = Pick<ScriptMapping, "write" | "match">;
type Choice = { target?: string; roles?: Roles };
type MappingRow = ScriptMapping & {
  field?: FirebirdExportField; reason?: string; canWrite: boolean; canMatch: boolean;
};

const formats = [
  { value: "insert", label: "INSERT" }, { value: "update", label: "UPDATE" },
  { value: "upsert", label: "UPDATE OR INSERT" }, { value: "csv", label: "CSV" },
];
const legends = {
  insert: "I · incluir no INSERT",
  update: "U · alterar em SET   /   W · localizar em WHERE",
  upsert: "I · incluir no INSERT   /   M · localizar em MATCHING",
};

function primary(target: FirebirdExportTarget) {
  return target.fields.filter(field => field.primary).map(field => field.name);
}

// A suggestion is only a starting point. Keep manual pairs when changing the
// statement, but recalculate their write and key roles for the new operation.
function suggest(grid: FirebirdGrid, target: FirebirdExportTarget, mode: ScriptMode, choices: Choice[]): MappingRow[] {
  const fields = new Map(target.fields.map(field => [field.name, field]));
  const keys = [primary(target), ...target.uniqueKeys].filter(key => key.length);
  const candidates = new Set(keys.flat());
  const rows = grid.columns.map((label, source) => {
    const suggested = grid.columns.indexOf(label) === grid.columns.lastIndexOf(label) &&
      target.fields.filter(field => field.name === label).length === 1 ? label : "";
    const dest = choices[source]?.target ?? suggested;
    const field = fields.get(dest);
    const reason = field && (scriptCompatibility(grid.sourceFields?.[source], field) ||
      (field.identityAlways && mode !== "update" ? "A identidade ALWAYS é gerada pelo banco." : undefined));
    const enabled = !!field && !reason;
    const canWrite = enabled && !field.identityAlways && !(mode === "update" && field.primary);
    const canMatch = enabled && mode !== "insert" && candidates.has(dest);
    return { source, target: dest, field, reason, canWrite, canMatch };
  });
  const key = keys.find(parts => parts.every(part => rows.filter(row => row.target === part && row.canMatch).length === 1));
  return rows.map(row => {
    const roles = choices[row.source]?.roles;
    const match = row.canMatch && (roles?.match ?? !!key?.includes(row.target));
    const write = row.canWrite && (roles?.write ?? !(mode === "update" && match));
    return { ...row, write, match };
  });
}

function MappingEditor({ grid, target, rows, mode, busy, change, reset }: {
  grid: FirebirdGrid; target: FirebirdExportTarget; rows: MappingRow[]; mode: ScriptMode; busy: boolean;
  change: (index: number, next: Choice) => void; reset: () => void;
}) {
  const options = target.fields.map(field => ({ value: field.name, label: field.name }));
  const pk = primary(target);
  const writable = mode === "update" ? "U" : "I";
  const matching = mode === "update" ? "W" : "M";
  return <>
    <Box className="fb-export-selection">
      <Inline>Origem → Destino</Inline>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={reset}>Restaurar sugestões</Button>
    </Box>
    <Box className="fb-export-list fb-export-map" role="group" aria-label="Mapeamento de colunas">
      <Box className="fb-export-key">
        {pk.length ? "PK · " + pk.join(" + ") : "Sem chave primária"}
        {mode !== "insert" && target.uniqueKeys.map(key => <Box as="span" key={JSON.stringify(key)}>UNIQUE · {key.join(" + ")}</Box>)}
      </Box>
      {rows.map(({ source, target: dest, field, write, match, canWrite, canMatch, reason }) => {
        const name = grid.columns[source];
        const origin = grid.sourceFields?.[source];
        return <Box key={source} className="fb-export-row">
          <Box className="fb-export-column">
            <Box as="span">{name}</Box>
            <Box as="small">{origin?.type}</Box>
          </Box>
          <Box className="fb-export-column">
            <Select label={"Destino de " + name} density="compact" disabled={busy} options={options}
              value={dest} clearable clearLabel={"Limpar destino de " + name}
              onChange={value => change(source, { target: value })} />
            {field && <Box as="small">{field.primary && <Box as="strong">PK · </Box>}{field.type}</Box>}
          </Box>
          <Box className="fb-export-flags">
            <Checkbox presentation="compact" label={writable} aria-label={writable + " · " + name}
              title={mode === "update" ? "Incluir em SET" : "Incluir no INSERT"}
              checked={write} disabled={!canWrite || busy} onChange={event => {
                const checked = event.currentTarget.checked;
                change(source, { target: dest, roles: { write: checked, match: mode === "upsert" && checked && (match || !!field?.primary) } });
              }} />
            {mode !== "insert" && <Checkbox presentation="compact" label={matching} aria-label={matching + " · " + name}
              title={mode === "update" ? "Incluir em WHERE" : "Incluir em MATCHING"}
              checked={match} disabled={!canMatch || busy} onChange={event => {
                const checked = event.currentTarget.checked;
                change(source, { target: dest, roles: { match: checked, write: checked ? mode === "upsert" : write && !field?.primary } });
              }} />}
          </Box>
          {reason && <Box className="fb-export-reason">{reason}</Box>}
        </Box>;
      })}
    </Box>
  </>;
}

export function ObjectExport({ name, grid, current, verify, close, tables, loadTarget, initialTarget }: Props) {
  const notice = useNotice();
  const [format, setFormat] = useState<Format>("insert");
  const [header, setHeader] = useState(true);
  const [delimiter, setDelimiter] = useState<"," | ";">(";");
  const [one, setOne] = useState(false);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [destination, setDestination] = useState(initialTarget ?? "");
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<FirebirdExportTarget | null>();
  const [choices, setChoices] = useState<Choice[]>([]);
  const [busy, setBusy] = useState(false);
  const pending = useRef<symbol | null>(null);
  const csv = format === "csv";
  const { anchor, download } = useTextDownload(csv ? name : destination, csv ? "csv" : "sql");
  const scope = useMemo(() => one && current !== undefined
    ? { ...grid, rows: grid.rows[current] ? [grid.rows[current]] : [] } : grid, [grid, current, one]);
  const columns = useMemo(() => exportColumns(scope, undefined, undefined, "csv"), [scope]);
  const available = useMemo(() => columns.filter(column => !column.reason).map(column => column.name), [columns]);
  const selected = useMemo(() => selection ? available.filter(column => selection.includes(column))
    : available.length === columns.length ? available : [], [available, columns, selection]);
  const options = Array.from(new Set(initialTarget ? [initialTarget, ...tables] : tables));
  const target = loaded?.name === destination ? loaded : undefined;
  const metadata = grid.sourceFields?.length === grid.columns.length && grid.columns.every((_, i) => !!grid.sourceFields?.[i]);
  const readTarget = useEffectEvent((table: string) => loadTarget(table));
  useEffect(() => {
    if (!destination) return;
    let active = true;
    async function load() {
      try {
        const reply = await readTarget(destination);
        if (active) setLoaded(reply?.name === destination ? reply : null);
      } catch {
        if (active) setLoaded(null);
      }
    }
    // Defer the initial request so a discarded mount never starts a second read.
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; };
  }, [destination, retry]);

  const rows = useMemo(() => target && !csv && metadata ? suggest(grid, target, format, choices) : [],
    [target, grid, csv, metadata, format, choices]);
  const result = useMemo(() => {
    if (format === "csv") return exportRows({ name, grid: scope, format, columns: selected, header, delimiter });
    if (!destination) return { ok: false as const, message: "Selecione a tabela de destino." };
    if (!target) return { ok: false as const, message: loaded === null
      ? "Não foi possível carregar a tabela de destino." : "Carregando a tabela de destino…" };
    if (!metadata) return { ok: false as const, message: "Faltam os metadados das colunas de origem. Recarregue os dados para gerar SQL." };
    const invalid = rows.find(row => row.reason && choices[row.source]?.target);
    if (invalid) return { ok: false as const, message: invalid.target + " — " + invalid.reason + " Limpe ou altere o destino desta coluna." };
    const mapping = rows.filter(row => row.write || row.match).map(({ source, target, write, match }) => ({ source, target, write, match }));
    return generateScript({ mode: format, grid: scope, target, mapping });
  }, [name, scope, format, selected, header, delimiter, destination, target, loaded, metadata, rows, choices]);

  const output = result.ok ? result.text : undefined;
  useLayoutEffect(() => {
    setBusy(false);
    function cancelPending() {
      pending.current = null;
      setBusy(false);
    }
    document.addEventListener("visibilitychange", cancelPending);
    return () => {
      pending.current = null;
      document.removeEventListener("visibilitychange", cancelPending);
    };
  }, [name, grid, current, format, destination, target, choices, selection, header, delimiter, one, output]);

  function dismiss(event?: KeyboardEvent) {
    // CM Select and Dialog both listen for Escape on the document.
    if (event?.key === "Escape" && document.querySelector('.fb-export [role="combobox"][aria-expanded="true"]')) return;
    pending.current = null;
    close();
  }

  async function save(action: "copy" | "file") {
    if (pending.current || !result.ok || document.hidden) return;
    const request = Symbol();
    pending.current = request;
    setBusy(true);
    try {
      if (!await verify() || pending.current !== request || document.hidden) return;
      if (action === "copy") {
        await navigator.clipboard.writeText(result.text);
        if (pending.current === request) notice.success("Conteúdo copiado.");
      } else {
        download(result.text);
        notice.success("Download solicitado.");
      }
    } catch {
      if (pending.current === request) notice.error(action === "copy"
        ? "O navegador não permitiu copiar. Selecione o texto da prévia." : "Não foi possível baixar o arquivo.");
    } finally {
      if (pending.current === request) { pending.current = null; setBusy(false); }
    }
  }

  return <Dialog open title="Exportar dados" description={name} size="xl" presentation="compact" portal onClose={dismiss}
    footer={<Box className="fb-export-actions">
      <Button type="button" variant="ghost" size="sm" onClick={() => dismiss()}>Cancelar</Button>
      <Button type="button" variant="outline" size="sm" icon={<Copy size={16} />} disabled={!result.ok || busy}
        onClick={() => void save("copy")}>Copiar</Button>
      <Button type="button" tone="primary" size="sm" icon={<Download size={16} />} disabled={!result.ok || busy}
        onClick={() => void save("file")}>Baixar arquivo</Button>
    </Box>}>
    <Box className="fb-export">
      {anchor}
      <Box className="fb-export-options">
        <Select label="Formato" value={format} disabled={busy} options={formats} onChange={value => {
          setFormat(value as Format);
          setChoices(previous => previous.map(({ target }) => ({ target })));
        }} />
        {csv ? <>
          <Select label="Separador" value={delimiter} disabled={busy} options={[{ value: ";", label: "Ponto e vírgula" }, { value: ",", label: "Vírgula" }]}
            onChange={value => setDelimiter(value === "," ? "," : ";")} />
          <Checkbox label="Incluir cabeçalho" checked={header} disabled={busy} onChange={event => setHeader(event.currentTarget.checked)} />
        </> : <Select label="Tabela de destino" value={destination} disabled={!options.length || busy}
          options={options.map(value => ({ value, label: value }))} onChange={value => {
            if (value === destination) return;
            setLoaded(undefined);
            setChoices([]);
            setDestination(value);
          }} />}
        {current !== undefined && <Checkbox label="Somente o registro atual" checked={one} disabled={busy}
          onChange={event => setOne(event.currentTarget.checked)} />}
      </Box>
      <Text className="fb-export-caption">Amostra da grade · {scope.rows.length} de {grid.rows.length} {grid.rows.length === 1 ? "registro" : "registros"} · Limite de {grid.limit ?? 50}.
        {grid.truncated && " Há mais registros no banco."} {csv
          ? "UTF-8. NULL é representado por \\N sem aspas. Importe as colunas como texto para preservar a precisão."
          : "O console gera o script sem executá-lo."}</Text>
      <Box className="fb-export-body" data-format={format}>
        <Box className="fb-export-fields">
          {csv ? <>
            <Box className="fb-export-selection">
              <Inline>Colunas ({selected.length}/{columns.length})</Inline>
              <Button type="button" variant="ghost" size="sm" disabled={!available.length || busy}
                onClick={() => setSelection(selected.length === available.length ? [] : available)}>
                {selected.length === available.length ? "Desmarcar" : "Selecionar disponíveis"}
              </Button>
            </Box>
            <Box role="group" aria-label="Colunas para exportar" className="fb-export-list">
              {columns.map((column, index) => <Checkbox key={index} label={column.name} presentation="compact"
                description={column.reason ?? scope.sourceFields?.[index]?.type} disabled={!!column.reason || busy} checked={selected.includes(column.name)}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setSelection(checked ? [...selected, column.name] : selected.filter(item => item !== column.name));
                }} />)}
            </Box>
          </> : target && metadata ? <MappingEditor target={target} grid={scope} rows={rows} mode={format} busy={busy}
            reset={() => setChoices([])} change={(index, next) => setChoices(previous => {
              const copy = previous.slice();
              copy[index] = next;
              return copy;
            })} /> : <Box className="fb-export-prompt">
              <Inline>Origem → Destino</Inline>
              <Text>{options.length ? "Escolha uma tabela da conexão para mapear as colunas. Confira os nomes e os tipos antes de exportar."
                : "Nenhuma tabela disponível nesta conexão. Você pode exportar a grade em CSV."}</Text>
              {loaded === null && <Button type="button" size="sm" variant="outline" onClick={() => {
                setLoaded(undefined);
                setRetry(value => value + 1);
              }}>Tentar novamente</Button>}
            </Box>}
        </Box>
        <Box className="fb-export-result">
          <Inline>Prévia {csv ? "CSV" : "SQL"}</Inline>
          <Box as="pre" className="fb-export-preview" aria-label="Prévia da exportação" tabIndex={0}>
            {result.ok ? result.text : result.message}
          </Box>
        </Box>
      </Box>
      {!csv && <Text className="fb-export-caption">{legends[format]}</Text>}
    </Box>
  </Dialog>;
}
