"use client";

import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { searchFirebirdMetadataAction } from "@/actions/firebird-catalog";
import type { ActionFailure } from "@/lib/action-result";
import type { FirebirdMetadataSearch, FirebirdObjectRef } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { CatalogIcon, Search } from "@/components/ui/catalog-icons";
import { Button, Input, useNotice } from "@/components/ui/controls";
import { Box, Form, Heading, Section } from "@/components/ui/primitives";
import { objectTypeLabel } from "./catalog-presentation";
import { ResultAccess } from "./sql-result-grid";
import "./metadata-search.css";

type Props = {
  record: FirebirdConnection; temporary?: FirebirdLogin; active: boolean;
  onOpen: (object: FirebirdObjectRef) => void; onAuthorizationFailure: () => void;
};

function Matches({ result, onOpen }: { result: FirebirdMetadataSearch; onOpen: Props["onOpen"] }) {
  const hits = result.hits.slice(0, 50);
  if (!hits.length) return <Box className="metadata-search-status" role="status">Nenhum objeto ou coluna encontrado.</Box>;
  return <>
    <Box className="metadata-search-status" role="status">
      {result.truncated || result.hits.length > hits.length
        ? "Primeiros " + hits.length + " resultados. Refine a busca para encontrar outros."
        : hits.length === 1 ? "1 resultado" : hits.length + " resultados"}
    </Box>
    <Box className="metadata-search-results" tabIndex={0} role="region" aria-label="Resultados da busca em metadados">
      <Box as="table" aria-label="Objetos e colunas encontrados">
        <Box as="thead"><Box as="tr">
          <Box as="th" scope="col">Tipo</Box>
          <Box as="th" scope="col">Objeto</Box>
          <Box as="th" scope="col">Coluna</Box>
        </Box></Box>
        <Box as="tbody">{hits.map(({ kind, name, column }) =>
          <Box as="tr" key={JSON.stringify([kind, name, column])}
            onClick={() => onOpen({ kind, name })}>
            <Box as="td"><Box className="metadata-search-kind">
              <CatalogIcon kind={kind} size={16} />{objectTypeLabel(kind)}
            </Box></Box>
            <Box as="td"><Button type="button" size="sm" variant="ghost" className="metadata-search-open"
              aria-label={"Abrir " + name + (column ? " · " + column : "")}
              onClick={event => { event.stopPropagation(); onOpen({ kind, name }); }}>{name}</Button></Box>
            <Box as="td">{column ?? "—"}</Box>
          </Box>)}</Box>
      </Box>
    </Box>
  </>;
}

function SearchPanel({ record, temporary, active, onOpen, onAuthorizationFailure }: Props) {
  const [term, setTerm] = useState("");
  const [result, setResult] = useState<FirebirdMetadataSearch>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<symbol | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const visible = useRef(active);
  const notice = useNotice();
  useLayoutEffect(() => {
    visible.current = active;
    if (active && !document.activeElement?.matches('.catalog-tabs [role="tab"]')) {
      input.current?.focus({ preventScroll: true });
    }
  }, [active]);
  useLayoutEffect(() => () => { pending.current = null; }, []);

  function fail(failure: ActionFailure) {
    setResult(undefined);
    if (visible.current) notice.error(failure.message);
    if (["UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "CONFLICT", "NOT_FOUND"].includes(failure.code)) {
      setTerm("");
      onAuthorizationFailure();
    }
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = term.trim();
    if (!active || !query || pending.current) return;
    const job = Symbol();
    pending.current = job;
    setBusy(true);
    setResult(undefined);
    try {
      const reply = await searchFirebirdMetadataAction(record.id, record.revision, query, temporary);
      if (pending.current !== job) return;
      if (reply.ok) setResult(reply.data);
      else fail(reply.error);
    } catch {
      if (pending.current === job) fail({ code: "INTERNAL", message: "Não foi possível buscar os metadados. Tente novamente." });
    } finally {
      if (pending.current === job) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return <Section className="metadata-search" aria-label={"Buscar em metadados de " + record.name}>
    <Heading level={2}>Buscar em metadados</Heading>
    <Form role="search" aria-label="Pesquisar metadados" onSubmit={search}>
      <Input ref={input} label="Nome do objeto ou da coluna" type="search" maxLength={63}
        autoComplete="off" spellCheck={false} value={term} readOnly={busy}
        onChange={event => { setTerm(event.currentTarget.value); setResult(undefined); }} />
      <Button type="submit" size="sm" tone="primary" icon={<Search size={16} />}
        disabled={busy || !term.trim()} loading={busy} loadingLabel="Buscando…">Buscar</Button>
    </Form>
    {busy && <Box className="metadata-search-status" role="status">Buscando objetos e colunas…</Box>}
    {active && result && <ResultAccess id={record.id} revision={record.revision} result={result} onFailure={fail}>
      <Matches result={result} onOpen={onOpen} />
    </ResultAccess>}
  </Section>;
}

export function MetadataSearch(props: Props) {
  return <SearchPanel key={JSON.stringify([props.record.id, props.record.revision, props.temporary?.username])} {...props} />;
}
