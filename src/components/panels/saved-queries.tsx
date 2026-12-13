"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  deleteSavedQueryAction, listSavedQueriesAction, openSavedQueryAction, renameSavedQueryAction, saveQueryAction,
} from "@/actions/saved-queries";
import type { ActionFailure, ActionResult } from "@/lib/action-result";
import type { SavedQuery } from "@/lib/saved-queries";
import { FileCode2 } from "@/components/ui/catalog-icons";
import { Button, Input, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { FolderOpen, Pencil, Trash2 } from "@/components/ui/explorer-controls";
import { Plus } from "@/components/ui/icons";
import { Box, List, ListItem, Text } from "@/components/ui/primitives";
import { ResultAccess } from "./sql-result-grid";
import "./saved-queries.css";

type Props = {
  ownerId: string; connectionId: string; revision: number; source: string; dirty: boolean;
  active: boolean; disabled: boolean; onSaved: () => void; onRestore: (sql: string) => void;
  onAuthorizationFailure: () => void;
};
type Decision = { op: "restore" | "rename" | "delete"; query: SavedQuery };
type Operation = "list" | "save" | "open" | Decision["op"];
const confirmations = { restore: "Substituir rascunho", rename: "Confirmar renomeação", delete: "Confirmar exclusão" };

function onEnter(event: KeyboardEvent<HTMLInputElement>, submit: () => void) {
  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
    event.preventDefault();
    submit();
  }
}

function QueryLibrary({ ownerId, connectionId, revision, source, dirty, active, disabled,
  onSaved, onRestore, onAuthorizationFailure }: Props) {
  const notice = useNotice();
  const [session, setSession] = useState<{ id: string; revision: number }>();
  const [queries, setQueries] = useState<SavedQuery[]>();
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [decision, setDecision] = useState<Decision>();
  const [busy, setBusy] = useState<Operation>();
  const pending = useRef<symbol | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const writing = busy === "save" || busy === "rename" || busy === "delete";
  const canSave = !!queries && queries.length < 100 && !!name.trim() && !!source.trim() && source.length <= 4096;
  const canConfirm = decision?.op !== "rename" || (!!newName.trim() && newName.trim() !== decision.query.name);
  useLayoutEffect(() => () => { pending.current = null; }, []);

  function close() {
    pending.current = null;
    setBusy(undefined);
    setSession(undefined);
    setQueries(undefined);
    setDecision(undefined);
    setName("");
    setNewName("");
  }

  function fail(failure: ActionFailure) {
    notice.error(failure.message);
    if (["UNAUTHENTICATED", "MFA_REQUIRED", "FORBIDDEN", "NOT_FOUND", "CONFLICT"].includes(failure.code)) {
      close();
      onAuthorizationFailure();
    }
  }

  async function run<T>(op: Operation, action: () => Promise<ActionResult<T>>, accept: (value: T) => void) {
    if (pending.current || !active || disabled) return;
    const request = Symbol();
    pending.current = request;
    setBusy(op);
    try {
      const result = await action();
      if (pending.current !== request) return;
      if (result.ok) accept(result.data);
      else fail(result.error);
    } catch {
      if (pending.current === request) {
        close();
        notice.error("O console não respondeu. Reabra as consultas salvas para conferir a lista.");
      }
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(undefined);
      }
    }
  }

  function load() {
    setSession({ id: connectionId, revision });
    void run("list", () => listSavedQueriesAction(connectionId, revision), setQueries);
  }

  function save() {
    if (!canSave || !queries) return;
    void run("save", () => saveQueryAction(connectionId, revision, name.trim(), source, ownerId), item => {
      setQueries([item, ...queries]);
      setName("");
      onSaved();
      notice.success("Consulta salva.");
    });
  }

  function restore(query: SavedQuery, confirmed = false) {
    // The decision keeps only the name and id. Re-read under the current session on confirmation.
    void run(confirmed ? "restore" : "open", () => openSavedQueryAction(connectionId, revision, query.id), item => {
      if (!confirmed && dirty && item.sql !== source) {
        setDecision({ op: "restore", query: { id: item.id, name: item.name } });
        return;
      }
      close();
      onRestore(item.sql);
      notice.success("Consulta aberta no editor.");
    });
  }

  function back() {
    setDecision(undefined);
    setNewName("");
    requestAnimationFrame(() => nameInput.current?.focus({ preventScroll: true }));
  }

  function confirm() {
    if (!decision || !queries || !canConfirm) return;
    const { query, op } = decision;
    if (op === "restore") return restore(query, true);
    if (op === "rename") {
      void run(op, () => renameSavedQueryAction(connectionId, revision, query.id, newName.trim()), item => {
        setQueries(queries.map(row => row.id === item.id ? item : row));
        back();
        notice.success("Consulta renomeada.");
      });
    } else {
      void run(op, () => deleteSavedQueryAction(connectionId, revision, query.id), () => {
        setQueries(queries.filter(row => row.id !== query.id));
        back();
        notice.success("Consulta excluída.");
      });
    }
  }

  return <>
    <Button type="button" size="sm" variant="outline" className="saved-queries-trigger"
      aria-haspopup="dialog" icon={<FolderOpen size={16} aria-hidden="true" />}
      disabled={!active || disabled} onClick={load}>Consultas salvas</Button>
    {session && <Dialog open portal presentation="compact" size="md" title="Consultas salvas"
      onClose={close} dismissible={!writing} showClose={!writing}
      description="As consultas são privadas e vinculadas a esta conexão. Não inclua senhas ou dados de acesso no SQL.">
      {!queries ? (busy ? <Box role="status">Carregando consultas…</Box>
        : <Button type="button" size="sm" variant="outline" onClick={load}>Tentar novamente</Button>)
        : <ResultAccess id={session.id} revision={session.revision} ownerId={ownerId} result={session}
          onFailure={failure => { close(); fail(failure); }}>
          <Box className="saved-queries" aria-busy={!!busy}>
            {decision ? <>
              <Text>{decision.op === "restore"
                ? "Substituir o rascunho não salvo por “" + decision.query.name + "”? A consulta será aberta sem execução."
                : decision.op === "delete" ? "Excluir permanentemente a consulta “" + decision.query.name + "”?"
                : "Renomear a consulta “" + decision.query.name + "”"}</Text>
              {decision.op === "rename" && <Input label="Novo nome" value={newName} maxLength={80} autoComplete="off"
                autoFocus onFocus={event => event.currentTarget.select()} readOnly={!!busy}
                onChange={event => setNewName(event.currentTarget.value)} onKeyDown={event => onEnter(event, confirm)} />}
              <Box className="saved-queries-actions">
                <Button type="button" size="sm" variant="ghost" autoFocus={decision.op !== "rename"}
                  disabled={!!busy} onClick={back}>Cancelar</Button>
                <Button type="button" size="sm" tone={decision.op === "delete" ? "danger" : "primary"}
                  disabled={!canConfirm || !!busy} loading={!!busy} onClick={confirm}>{confirmations[decision.op]}</Button>
              </Box>
            </> : <>
              <Box className="saved-queries-add">
                <Input ref={nameInput} label="Nome da consulta" maxLength={80} value={name} readOnly={!!busy}
                  autoComplete="off" onChange={event => setName(event.currentTarget.value)} onKeyDown={event => onEnter(event, save)} />
                <Button type="button" size="sm" tone="primary" icon={<Plus size={16} aria-hidden="true" />}
                  disabled={!!busy || !canSave} loading={busy === "save"} onClick={save}>Salvar consulta</Button>
              </Box>
              <Box className="saved-queries-count">
                {queries.length >= 100 ? "Limite de consultas atingido." : !source.trim() ? "Escreva uma consulta no editor para salvar."
                  : "Salve o SQL atual com um nome novo."}
                <Box as="span">{queries.length} / 100</Box>
              </Box>
              {queries.length ? <List className="saved-queries-list" aria-label="Minhas consultas">
                {queries.map(query => <ListItem key={query.id}>
                  <Button type="button" size="sm" variant="ghost" className="saved-query-open" disabled={!!busy}
                    aria-label={"Abrir " + query.name} title="Abrir no editor sem executar" onClick={() => restore(query)}
                    icon={<FileCode2 size={16} aria-hidden="true" />}>{query.name}</Button>
                  <Button type="button" size="sm" variant="ghost" shape="square" iconOnly disabled={!!busy}
                    aria-label={"Renomear " + query.name} title="Renomear" icon={<Pencil size={15} aria-hidden="true" />}
                    onClick={() => { setNewName(query.name); setDecision({ op: "rename", query }); }} />
                  <Button type="button" size="sm" variant="ghost" shape="square" iconOnly tone="danger" disabled={!!busy}
                    aria-label={"Excluir " + query.name} title="Excluir" icon={<Trash2 size={15} aria-hidden="true" />}
                    onClick={() => setDecision({ op: "delete", query })} />
                </ListItem>)}
              </List> : <Text>Nenhuma consulta salva nesta conexão.</Text>}
            </>}
          </Box>
        </ResultAccess>}
    </Dialog>}
  </>;
}

export function SavedQueries(props: Props) {
  // Keep a partially typed name during a focus check. The dialog hides its contents
  // until ResultAccess confirms the account and the grant again.
  return <QueryLibrary key={JSON.stringify([props.ownerId, props.connectionId, props.revision, props.active])} {...props} />;
}
