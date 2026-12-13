"use client";

import { useEffect, useRef, useState } from "react";
import {
  extractFirebirdMetadataAction, getFirebirdNamesAction,
  getFirebirdObjectAction, getFirebirdRowsAction,
} from "@/actions/firebird-catalog";
import { AppError, type ActionFailure, type ActionResult } from "@/lib/action-result";
import type { FirebirdCatalog, FirebirdObjectRef } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { exportRows } from "@/lib/firebird-export";
import { collectMetadata, metadataKey, metadataScript, type MetadataOptions, type MetadataOutput, type MetadataSample } from "@/lib/metadata-script";
import { CatalogIcon, FileCode2, ListChecks, Settings2 } from "@/components/ui/catalog-icons";
import { Button, Input, useNotice } from "@/components/ui/controls";
import { Checkbox } from "@/components/ui/explorer-controls";
import { FolderTabs } from "@/components/ui/folder-tabs";
import { Box, Form, Heading, Inline, Text } from "@/components/ui/primitives";
import { MetadataDownloadPayload } from "@/components/ui/metadata-download-payload";
import { MetadataPicker } from "./metadata-picker";
import { SqlScriptPreview } from "./sql-script-preview";
import "./metadata-panel.css";

type Props = {
  record: FirebirdConnection;
  ownerId: string;
  catalog: FirebirdCatalog;
  temporary?: FirebirdLogin;
  request: { seed?: FirebirdObjectRef };
  active: boolean;
  onAuthorizationFailure: () => void;
};
const flags: { name: keyof MetadataOptions; label: string; help: string }[] = [
  { name: "dependencies", label: "Incluir dependências", help: "Busca os objetos necessários e organiza o DDL na ordem de criação." },
  { name: "related", label: "Incluir objetos relacionados", help: "Inclui índices e triggers associados às tabelas e views." },
  { name: "headings", label: "Identificar cada objeto", help: "Adiciona um comentário com o tipo e o nome antes de cada definição." },
  { name: "commit", label: "Adicionar COMMIT ao final", help: "A instrução aparece apenas no arquivo gerado." },
];

function counted(count: number, singular: string, plural = singular + "s") {
  return count + " " + (count === 1 ? singular : plural);
}

function unwrap<T>(result: ActionResult<T>) {
  if (!result.ok) throw new AppError(result.error.code, result.error.message);
  return result.data;
}

export function MetadataPanel({ record, ownerId, catalog, temporary, request, active, onAuthorizationFailure }: Props) {
  const { id, revision } = record;
  const notice = useNotice();
  const [tab, setTab] = useState("objects");
  const [selected, setSelected] = useState(new Set<string>());
  const [withRows, setWithRows] = useState(new Set<string>());
  const [limit, setLimit] = useState("50");
  const [commitEvery, setCommitEvery] = useState("0");
  const [settings, setSettings] = useState<MetadataOptions>({ dependencies: true, related: true, headings: true, commit: false });
  const [list, setList] = useState<FirebirdObjectRef[]>();
  const [progress, setProgress] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [output, setOutput] = useState<MetadataOutput>();
  const job = useRef(0);
  const busy = !!progress;
  const selection = list?.filter(ref => selected.has(metadataKey(ref))) ?? [];
  const tables = selection.filter(ref => ref.kind === "table");
  const samples = tables.filter(item => withRows.has(item.name));
  const integer = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
  const validOptions = !samples.length || integer(limit) && integer(commitEvery);
  const streamOnly = samples.length > 0 && (Number(limit) === 0 || Number(limit) > 50 || Number(commitEvery) > 0);
  const payload = samples.length && validOptions ? JSON.stringify({ id, revision, ownerId, temporary, selection,
    tables:samples.map(table => table.name), first:Number(limit), commitEvery:Number(commitEvery), settings }) : "";

  function setBatch(mode: "all" | "none" | "invert") {
    setWithRows(new Set(tables.filter(table => mode === "all" || mode === "invert" && !withRows.has(table.name)).map(table => table.name)));
    setOutput(undefined);
  }

  function fail(error: ActionFailure) {
    setOutput(undefined);
    notice.error(error.message);
    if (["UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "CONFLICT", "NOT_FOUND"].includes(error.code)) onAuthorizationFailure();
  }

  useEffect(() => {
    if (request.seed) {
      const key = metadataKey(request.seed);
      setSelected(current => new Set(current).add(key));
      setOutput(undefined);
      setTab("objects");
      job.current++;
      setProgress("");
    }
  }, [request]);

  // Finish paginated groups before offering "Extrair todos". Never treat a first page as a full catalog.
  useEffect(() => {
    let current = true;
    setList(undefined);
    setLoadFailed(false);
    setProgress("");
    setOutput(undefined);
    async function load() {
      const items: FirebirdObjectRef[] = [];
      for (const group of catalog.groups) {
        const names = new Set(group.names);
        let more = names.size < group.count;
        let last = group.names.at(-1);
        while (more && current) {
          if (!last) throw new AppError("VALIDATION", "Atualize o catálogo antes de extrair.");
          const page = unwrap(await getFirebirdNamesAction(id, revision, group.kind, last, temporary));
          const before = names.size;
          for (const name of page.names) names.add(name);
          if (page.more && names.size === before) throw new AppError("VALIDATION", "Não foi possível completar a lista. Atualize o catálogo.");
          last = page.names.at(-1);
          more = page.more;
        }
        for (const name of names) items.push({ kind: group.kind, name });
      }
      if (current) setList(items);
    }
    void load().catch(error => {
      if (!current) return;
      setLoadFailed(true);
      fail(error instanceof AppError ? error : { code: "INTERNAL", message: "Não foi possível carregar a lista de objetos." });
    });
    return () => { current = false; job.current++; };
  }, [id, revision, temporary, catalog, retry]);

  function changeSelection(keys: Set<string>) {
    setSelected(keys);
    setWithRows(new Set([...withRows].filter(name => keys.has(metadataKey({ kind: "table", name })))));
    setOutput(undefined);
  }

  async function extract() {
    if (busy || !selection.length) return;
    const first = Number(limit);
    if (samples.length && (!Number.isInteger(first) || first < 1 || first > 50)) {
      setTab("data");
      notice.error("Informe de 1 a 50 registros por tabela.");
      return;
    }
    const token = ++job.current;
    const check = () => { if (job.current !== token) throw new Error("Cancelado"); };
    const data: MetadataSample[] = [];
    setOutput(undefined);
    try {
      const items = await collectMetadata(selection, settings, async batch => {
        check();
        const result = await extractFirebirdMetadataAction(id, revision, batch, temporary);
        check();
        return unwrap(result);
      }, (done, total) => setProgress("Definições · " + done + " de " + total));
      let size = 0;
      for (const table of samples) {
        check();
        setProgress("Dados · " + table.name);
        const detail = unwrap(await getFirebirdObjectAction(id, revision, table, temporary));
        const fields = detail.sections.find(s => s.key === "columns")?.grid;
        check();
        const grid = unwrap(await getFirebirdRowsAction(id, revision, table, temporary, { first }));
        check();
        const result = grid.rows.length ? exportRows({ name: table.name, grid, fields, tableFields: detail.tableFields }) : { ok: true as const, text: "" };
        if (!result.ok) throw new AppError("VALIDATION", table.name + " · " + result.message);
        size += result.text.length;
        if (size > 4 * 1024 * 1024) throw new AppError("VALIDATION", "Reduza a quantidade de tabelas ou linhas na amostra.");
        data.push({ table: table.name, text: result.text, count: grid.rows.length, truncated: grid.truncated });
      }
      check();
      setOutput(metadataScript(items, selection.length, settings, data));
      setTab("output");
    } catch (error) {
      if (token !== job.current) return;
      fail(error instanceof AppError ? error : { code: "INTERNAL", message: "Não foi possível concluir a extração. Tente um grupo menor." });
    } finally {
      if (token === job.current) setProgress("");
    }
  }

  return <Box className="metadata-panel">
    <Box className="meta-toolbar">
      <Heading level={2}>Extrair metadados</Heading>
      <Box role="status">{progress || counted(selection.length, "selecionado")}</Box>
      {busy ? <Button type="button" size="sm" variant="outline" onClick={() => { job.current++; setProgress(""); }}>Cancelar</Button>
        : <Box className="meta-batch-actions">
            {!streamOnly && <Button type="button" size="sm" tone="primary" className="meta-generate" icon={<FileCode2 />}
              disabled={!selection.length || !validOptions} onClick={() => void extract()}>Gerar script</Button>}
            {samples.length > 0 && <Form action="/firebird/metadata-download" method="post" target="_blank"
              onSubmit={() => notice.success("Solicitação enviada. A exportação será baixada pelo navegador quando começar.")}>
              <MetadataDownloadPayload value={payload} />
              <Button type="submit" size="sm" tone="primary" className="meta-generate" icon={<FileCode2 />}
                disabled={!validOptions}>Baixar script</Button>
            </Form>}
          </Box>}
    </Box>
    <FolderTabs label="Extração de metadados" value={tab} onValueChange={setTab} items={[
      { value: "objects", label: "Metadados", icon: <ListChecks />, content: list
        ? <MetadataPicker objects={list} selected={selected} onChange={changeSelection} disabled={busy} />
        : loadFailed ? <Button onClick={() => setRetry(n => n+1)}>Carregar novamente</Button>
          : <Box role="status">Carregando objetos…</Box> },
      { value: "data", label: "Dados das tabelas", icon: <CatalogIcon kind="table" />, content: <Box className="meta-options">
        <Text>O script inclui apenas a estrutura por padrão. Marque tabelas para acrescentar INSERTs com os registros visíveis.</Text>
        {tables.length ? <>
          <Box className="meta-data-options">
            <Input type="number" min={0} step={1} label="Registros por tabela" value={limit}
              disabled={busy} onChange={event => { setLimit(event.currentTarget.value); setOutput(undefined); }} />
            <Box className="meta-batch-actions" role="group" aria-label="Selecionar tabelas para exportar dados">
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setBatch("all")}>Marcar todas</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setBatch("none")}>Desmarcar todas</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setBatch("invert")}>Inverter seleção</Button>
            </Box>
          </Box>
          <Text>0 = exportar todos os registros. Um número maior que zero limita cada tabela marcada.</Text>
          {!validOptions && <Text>Informe um número inteiro não negativo para o limite e o intervalo de COMMIT.</Text>}
          {streamOnly && <Text>O script completo é salvo direto no navegador. Para interromper, cancele o download no navegador.</Text>}
          <Box className="meta-samples">{tables.map(({name}) => <Checkbox key={name} label={name} disabled={busy}
            checked={withRows.has(name)} onChange={event => {
              const next = new Set(withRows);
              if (event.currentTarget.checked) next.add(name); else next.delete(name);
              setWithRows(next); setOutput(undefined);
            }} />)}</Box>
        </> : <Text>Selecione uma tabela em Metadados para incluir registros.</Text>}
      </Box> },
      { value: "options", label: "Opções", icon: <Settings2 />, content: <Box className="meta-options">
        <Input type="number" min={0} step={1} label="Inserir COMMIT WORK a cada N registros" value={commitEvery}
          disabled={busy} onChange={event => { setCommitEvery(event.currentTarget.value); setOutput(undefined); }} />
        <Text>0 desativa os commits por lote. Com lotes, uma falha na importação não desfaz registros já confirmados.</Text>
        {flags.map(flag => <Checkbox key={flag.name} label={flag.label} description={flag.help} checked={settings[flag.name]}
          disabled={busy} onChange={event => { setSettings({ ...settings, [flag.name]: event.currentTarget.checked }); setOutput(undefined); }} />)}
      </Box> },
      { value: "output", label: "Saída", icon: <FileCode2 />, content: output && active && tab === "output"
        ? <SqlScriptPreview record={record} output={output} fail={fail} fileName={"metadados-" + record.name}>
            {counted(output.count, "objeto")} com DDL · {counted(output.added, "adicional", "adicionais")} · {counted(output.rows, "registro")} · {counted(output.warnings.length, "aviso")}
          </SqlScriptPreview>
        : <Text className="meta-empty">{progress || "Selecione os objetos e gere o script para revisar, copiar ou baixar o SQL."}</Text> },
    ]} />
    <Inline className="meta-foot">O console não executa o script. Confira os avisos e a ordem das dependências antes de usá-lo.</Inline>
  </Box>;
}
