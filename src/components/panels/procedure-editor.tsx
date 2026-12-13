"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { applyProcedureAction, loadProcedureAction, reviewProcedureAction } from "@/actions/firebird-procedure";
import type { ActionFailure } from "@/lib/action-result";
import type { FirebirdLogin } from "@/lib/firebird-connections";
import type {
  ProcedureDependency, ProcedureDraft, ProcedureOperation, ProcedureReview, ProcedureSnapshot,
} from "@/lib/firebird-procedure";
import type { FirebirdCatalog } from "@/lib/firebird-catalog";
import { catalogIdentifier } from "@/lib/procedure-types";
import { type LocalRow, renderLocals, sameParameter, updateLocals } from "@/lib/procedure-locals";
import { ProcedureFields } from "./procedure-fields";
import { Button, Input, Textarea, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/explorer-controls";
import { FolderTabs } from "@/components/ui/folder-tabs";
import { Clipboard } from "@/components/ui/icons";
import { Box, Heading, Text } from "@/components/ui/primitives";
import "./procedure-editor.css";

type Props = {
  catalog: FirebirdCatalog;
  ctx: { id: string; revision: number; ownerId: string; temporary?: FirebirdLogin };
  operation: ProcedureOperation;
  name: string;
  connection: string;
  onChanged: (name: string) => void;
  onAuthorizationFailure?: () => void;
  close: () => void;
};

const sections = {
  inputs: "Parâmetros de entrada", outputs: "Parâmetros de saída",
  declarations: "Variáveis locais", body: "Corpo PSQL",
};
const kinds: Record<number, string> = {
  0: "Tabela", 1: "View", 2: "Trigger", 3: "Campo calculado", 4: "Validação",
  5: "Procedure", 6: "Índice", 7: "Exceção", 9: "Domínio", 14: "Sequência", 15: "Função",
};

// A textarea normalizes CRLF to LF. Preserve untouched source exactly, including trailing whitespace.
function sourceText(value: string, original: string) {
  const normalized = original.replace(/\r\n?/g, "\n");
  if (value === normalized) return original;
  return original === normalized.replaceAll("\n", "\r\n") && original.includes("\r\n")
    ? value.replaceAll("\n", "\r\n") : value;
}

function Sources({ draft, initial, locals, busy, change, changeLocals, catalog, tab, select }: {
  draft: ProcedureDraft; initial: ProcedureDraft; locals: LocalRow[]; busy: boolean;
  change: (value: ProcedureDraft) => void; changeLocals: (value: LocalRow[]) => void;
  catalog: FirebirdCatalog; tab: string; select: (value: string) => void;
}) {
  const choices = useMemo(() => {
    const names = (kind: "table" | "domain") => catalog.groups.find(group => group.kind === kind)
      ?.names.map(catalogIdentifier) ?? [];
    return {domains:names("domain"), tables:names("table")};
  }, [catalog]);
  return <FolderTabs label="Definição da procedure" value={tab} onValueChange={select} items={[
    ...(["inputs", "outputs"] as const).map(key => ({
      value:key, label:sections[key],
      content:<ProcedureFields section={key} rows={draft[key]} {...choices} busy={busy}
        change={rows => change({ ...draft, [key]: rows })} />,
    })),
    {
      value:"declarations", label:sections.declarations,
      content:<ProcedureFields section="locals" rows={locals.map(r => r.param)} {...choices} busy={busy}
        protegidas={locals.map(r => Boolean(r.origin?.hasComments))}
        change={rows => changeLocals(updateLocals(locals,rows))} />,
    },
    {
      value:"body", label:sections.body,
      content:<Box className="proc-source">
        <Text className="proc-hint">Inclua o bloco BEGIN … END. A revisão valida a definição sem chamar a procedure.</Text>
        <Textarea label="Corpo PSQL" value={draft.body.replace(/\r\n?/g,"\n")} spellCheck={false}
          autoComplete="off" rows={11} disabled={busy} onChange={e => change({
            ...draft, body: sourceText(e.currentTarget.value, initial.body),
          })} />
      </Box>,
    },
  ]} />;
}

function signatureChanged(draft: ProcedureDraft, original: ProcedureDraft) {
  return (["inputs", "outputs"] as const).some(key =>
    draft[key].length !== original[key].length ||
      draft[key].some((p,i) => !sameParameter(p, original[key][i])));
}

function reviewedDraft(snapshot: ProcedureSnapshot, draft: ProcedureDraft, locals: LocalRow[]) {
  if (locals.some(({param,origin}) => param.name !== origin?.param.name && !/^[A-Z][A-Z0-9_$]{0,30}$/.test(param.name)))
    throw new Error("Informe um nome simples de até 31 caracteres para cada nova variável.");
  if (locals.some(({param}) => !param.type.trim()) ||
      [...draft.inputs,...draft.outputs].some(p => !p.name.trim() || !p.type.trim()))
    throw new Error("Preencha o nome e o tipo de cada parâmetro e variável.");
  return {...draft, declarations:renderLocals(snapshot,locals)};
}

function Dependencies({ items }: { items: ProcedureDependency[] }) {
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(0);
  const search = term.trim().toLocaleLowerCase("pt-BR");
  const rows = items.filter(row => [row.object, row.column, kinds[row.kind],
    row.direction === "uses" ? "Depende de" : "Usado por"].some(v => v?.toLocaleLowerCase("pt-BR").includes(search)));
  const size = 50;
  const pages = Math.ceil(rows.length / size);
  return <Box className="proc-dependencies">
    <Box className="proc-parameter-header">
      <Heading level={3}>Dependências atuais ({items.length})</Heading>
      {items.length > 0 && <Input label="Filtrar dependências" value={term}
        onChange={e => { setTerm(e.currentTarget.value); setPage(0); }} />}
    </Box>
    {rows.length === 0 ? <Text className="proc-hint">{items.length
      ? "Nenhum resultado para este filtro." : "Nenhuma dependência registrada."}</Text> :
      <Box className="proc-dependency-list" tabIndex={0} role="region" aria-label="Dependências da procedure">
        <Box as="table">
          <Box as="thead"><Box as="tr">
            <Box as="th" scope="col">Relação</Box><Box as="th" scope="col">Tipo</Box><Box as="th" scope="col">Objeto</Box>
          </Box></Box>
          <Box as="tbody">{rows.slice(page * size, (page + 1) * size).map((row, index) =>
            <Box as="tr" key={index}>
              <Box as="td">{row.direction === "uses" ? "Depende de" : "Usado por"}</Box>
              <Box as="td">{kinds[row.kind] ?? "Objeto"}</Box>
              <Box as="td">{row.object}{row.column && "." + row.column}</Box>
            </Box>)}</Box>
        </Box>
      </Box>}
    {pages > 1 && <Box className="proc-row-actions">
      <Button type="button" size="sm" variant="ghost" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</Button>
      <Text>{page + 1} / {pages} · {rows.length} itens</Text>
      <Button type="button" size="sm" variant="ghost" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Próxima</Button>
    </Box>}
  </Box>;
}

function Review({ review, name, connection, creating, busy, confirmName, confirmDestination, typed, checked }: {
  review: ProcedureReview; name: string; connection: string; creating: boolean; busy: boolean;
  confirmName: (name: string) => void; confirmDestination: (checked: boolean) => void; typed: string; checked: boolean;
}) {
  const notice = useNotice();
  const term = ["^", "^^", "!!", "~^~", "^^!^^"].find(s => !review.ddl.includes(s));
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); notice.success("SQL copiado."); }
    catch { notice.error("Selecione o SQL manualmente. O navegador bloqueou a cópia."); }
  }
  return <Box className="proc-review">
    <Box className="proc-parameter-header">
      <Heading level={3}>{review.signatureChanged ? "Mudança de assinatura" : "Assinatura e definição"}</Heading>
      <Box className="proc-copy">
        <Button type="button" size="sm" variant="outline" icon={<Clipboard size={15} aria-hidden="true" />}
          onClick={() => void copy(review.ddl)}>Copiar SQL</Button>
        {term && <Button type="button" size="sm" variant="outline" onClick={() =>
          void copy(`SET TERM ${term} ;\n${review.ddl}\n${term}\nSET TERM ; ${term}\n`)}>Copiar para isql</Button>}
      </Box>
    </Box>
    {review.signatureChanged && <Text className="proc-hint">Confira as chamadas externas antes de aplicar. O catálogo não registra todos os aplicativos que usam esta procedure.</Text>}
    <Box className="proc-compare" data-create={creating}>
      {!creating && <Box>
        <Heading level={3}>Antes</Heading>
        <Box as="pre" tabIndex={0} aria-label="SQL anterior">{review.before}</Box>
      </Box>}
      <Box>
        <Heading level={3}>{creating ? "Nova procedure" : "Depois"}</Heading>
        <Box as="pre" tabIndex={0} aria-label="SQL proposto">{review.after}</Box>
      </Box>
    </Box>
    {creating
      ? <Text className="proc-hint">O catálogo registra as dependências da nova procedure após a criação.</Text>
      : <Dependencies items={review.dependencies} />}
    <Box className="proc-confirm">
      <Checkbox label={"Confirmo o destino " + connection} checked={checked} disabled={busy}
        onChange={e => confirmDestination(e.currentTarget.checked)} />
      <Input label={`Digite ${name} para confirmar`} value={typed} disabled={busy}
        autoComplete="off" spellCheck={false} onChange={e => confirmName(e.currentTarget.value)} />
    </Box>
  </Box>;
}

function report(problem: ActionFailure, notice: ReturnType<typeof useNotice>, props: Props, opening = false) {
  notice.error(problem.message);
  if (["UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "NOT_FOUND", "CONFLICT"].includes(problem.code)) {
    props.close();
    props.onAuthorizationFailure?.();
  } else if (opening) props.close();
}

export function ProcedureEditor(props: Props) {
  const { ownerId, id, revision } = props.ctx;
  return <ProcedureSession key={JSON.stringify([ownerId, id, revision, props.operation, props.name])} {...props} />;
}

function ProcedureSession(props: Props) {
  const { ctx, operation, name, connection, close, onChanged } = props;
  const creating = operation === "create";
  const notice = useNotice();
  const id = useId();
  const [snap, setSnap] = useState<ProcedureSnapshot>();
  const [draft, setDraft] = useState<ProcedureDraft>();
  const [locals, setLocals] = useState<LocalRow[]>([]);
  const [newName, setNewName] = useState("");
  const [tab, setTab] = useState(creating ? "inputs" : "body");
  const [review, setReview] = useState<ProcedureReview>();
  const [typed, setTyped] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const mounted = useRef(false);
  const initial = useRef({ props, notice });
  const target = creating ? newName.trim() : name;

  useEffect(() => {
    let current = true;
    mounted.current = true;
    const { props: start, notice: toast } = initial.current;
    void loadProcedureAction(start.ctx, start.operation, start.name).then(result => {
      if (!current) return;
      if (!result.ok) {
        report(result.error, toast, start, true);
        return;
      }
      setSnap(result.data);
      setDraft(result.data.draft);
      setLocals(result.data.locals.map(origin => ({origin, param:origin.param})));
    }).catch(() => {
      if (!current) return;
      toast.error("Não foi possível abrir a definição da procedure.");
      start.close();
    });
    return () => { current = false; mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!snap) return;
    const root = document.getElementById(id);
    if (!root) return;
    const body = root.closest(".cm-dialog__body");
    if (body) body.scrollTop = 0;
    const selector = review ? "pre" : creating ? "input" : '[role="tab"][aria-selected="true"]';
    root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }, [review, snap, creating, id]);

  const signatureEdited = snap && draft && !creating && signatureChanged(draft,snap.draft);
  const changed = creating || signatureEdited || draft?.body !== snap?.draft.body ||
    locals.length !== snap?.locals.length || locals.some((row,i) =>
      !row.origin || row.origin !== snap?.locals[i] || !sameParameter(row.param,row.origin.param));
  const ready = !busy && snap && !snap.readOnly && draft && (review
    ? checked && typed === target
    : changed && Boolean(target && draft.body.trim()));

  function edit() {
    setReview(undefined);
    setChecked(false);
    setTyped("");
  }

  async function submit() {
    if (!ready || !snap || !draft || inflight.current) return;
    let definition: ProcedureDraft;
    try { definition = reviewedDraft(snap,draft,locals); }
    catch (error) {
      notice.error(error instanceof Error ? error.message : "Confira as variáveis locais.");
      return;
    }
    inflight.current = true;
    setBusy(true);
    try {
      if (!review) {
        const result = await reviewProcedureAction(ctx, operation, target, snap.base, definition);
        if (!mounted.current) return;
        if (!result.ok) report(result.error, notice, props);
        else {
          if (result.data.signatureChanged)
            notice.warning("A assinatura mudou. Aplicações externas podem precisar de ajustes mesmo sem dependências no catálogo.");
          setReview(result.data);
        }
        return;
      }
      const result = await applyProcedureAction(ctx, operation, target, snap.base, definition, review.hash, typed, ctx.id);
      if (!mounted.current) return;
      if (!result.ok) {
        edit();
        report(result.error, notice, props);
        return;
      }
      notice.success(creating ? "Procedure criada." : "Procedure atualizada.");
      onChanged(target);
    } catch {
      if (!mounted.current) return;
      if (review) {
        notice.error("Sem confirmação do servidor. Confira a procedure no catálogo antes de tentar novamente.");
        close();
      } else notice.error("Não foi possível revisar a definição. Tente novamente.");
    } finally {
      inflight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const title = snap?.readOnly ? "Edição indisponível" : review ? "Revisar procedure"
    : creating ? "Criar procedure" : "Editar procedure";
  const destination = [connection, creating && !review ? "" : target, snap && "Firebird " + snap.version].filter(Boolean);
  return <Dialog open portal size="xl" presentation="compact" className="connection-dialog fb-procedure"
    title={title} description={destination.join(" · ")} dismissible={!busy}
    onClose={() => { if (!inflight.current) close(); }}
    footer={<Box className="proc-actions">
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>
        {snap?.readOnly ? "Fechar editor" : "Cancelar"}
      </Button>
      {review && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={edit}>Voltar</Button>}
      {snap && !snap.readOnly && <Button type="button" size="sm" tone="primary"
        disabled={!ready} loading={busy} onClick={() => void submit()}>
        {!review ? "Revisar definição" : creating ? "Confirmar criação" : "Aplicar alteração"}
      </Button>}
    </Box>}>
    <Box id={id} className="proc-content" aria-busy={!snap || busy}>
      {!snap && <Box role="status">Carregando definição…</Box>}
      {snap?.readOnly && <>
        <Text>{snap.readOnly}</Text>
        {snap.dependencies.length > 0 && <Dependencies items={snap.dependencies} />}
      </>}
      {snap && draft && !review && !snap.readOnly && <>
        {creating && <Input label="Nome da procedure" value={newName}
          autoComplete="off" spellCheck={false} maxLength={31} disabled={busy}
          onChange={e => setNewName(e.currentTarget.value.toUpperCase())} />}
        <Sources draft={draft} initial={snap.draft} catalog={props.catalog}
          locals={locals} changeLocals={setLocals} change={setDraft} busy={busy} tab={tab} select={setTab} />
        {signatureEdited && snap.dependencies.some(d => d.direction === "usedBy") &&
          <Dependencies items={snap.dependencies} />}
      </>}
      {review && <Review review={review} name={target} connection={connection} creating={creating} busy={busy}
        typed={typed} checked={checked} confirmName={setTyped} confirmDestination={setChecked} />}
    </Box>
  </Dialog>;
}
