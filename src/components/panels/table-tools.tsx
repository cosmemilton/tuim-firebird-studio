"use client";

import { useRef, useState, type FormEvent } from "react";
import { mutateFirebirdTableAction } from "@/actions/firebird-mutation";
import { readTableSchemaAction, reviewSchemaAction, applySchemaAction } from "@/actions/firebird-schema";
import { checkFirebirdResultAccessAction } from "@/actions/firebird-catalog";
import type { SchemaReview, TableDraft } from "@/lib/firebird-schema";
import { PlanSummary, reviewText } from "./schema-workspace";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import type { FirebirdObjectSection } from "@/lib/firebird-catalog";
import type { FirebirdMutation } from "@/lib/firebird-mutation";
import { auditScript } from "@/lib/firebird-audit";
import { AppError } from "@/lib/action-result";
import { SqlScriptPreview } from "./sql-script-preview";
import { Button, Input, Select, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Pencil } from "@/components/ui/explorer-controls";
import { Box, Form, Heading, Text } from "@/components/ui/primitives";
import "./table-tools.css";

type ToolsProps = {
  ownerId: string;
  record: FirebirdConnection;
  temporary?: FirebirdLogin;
  table: string;
  primaryKey: string[];
  sections: FirebirdObjectSection[];
  open: boolean;
  setOpen: (value: boolean) => void;
  onChanged: (dropped: boolean) => void;
  onAuthorizationFailure?: () => void;
};
const labels = {
  addColumn: "Adicionar coluna", renameColumn: "Renomear coluna", resizeColumn: "Ampliar VARCHAR",
  dropColumn: "Remover coluna", trigger: "Alterar trigger", triggers: "Alterar todos os triggers",
  index: "Alterar índice", indexes: "Alterar todos os índices", createView: "Criar view",
  createProcedure: "Criar procedure de consulta", audit: "Preparar log da tabela",
  clear: "Esvaziar tabela", dropTable: "Excluir tabela",
};
type Tool = keyof typeof labels;
const types = ["INTEGER", "BIGINT", "VARCHAR", "DATE", "TIMESTAMP", "BOOLEAN"] as const;
const choices = (values: readonly string[]) => values.map(value => ({ label:value, value }));
const actions = Object.entries(labels).map(([value,label]) => ({ value, label }));
const activity = [{ value:"enable", label:"Ativar" }, { value:"disable", label:"Desativar" }];

function asDraft(change: FirebirdMutation): TableDraft | undefined {
  switch (change.op) {
    case "addColumn": return {kind:"table",changes:[{name:change.name,type:{type:change.type,length:change.length}}]};
    case "renameColumn": return {kind:"table",changes:[{original:change.name,name:change.to}]};
    case "dropColumn": return {kind:"table",changes:[{original:change.name,name:change.name,drop:true}]};
    case "resizeColumn": return {kind:"table",changes:[{original:change.name,name:change.name,type:{type:"VARCHAR",length:change.length}}]};
  }
}

function TableDialog({ ownerId, record, temporary, table, primaryKey, sections, setOpen, onChanged, onAuthorizationFailure }: ToolsProps) {
  const ctx={id:record.id,revision:record.revision,ownerId,temporary};
  const notice = useNotice();
  const [tool, setTool] = useState<Tool>("addColumn");
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [kind, setKind] = useState<typeof types[number]>("INTEGER");
  const [length, setLength] = useState("100");
  const [active, setActive] = useState(true);
  const [confirmation, setConfirmation] = useState("");
  const [review, setReview] = useState<{ change: FirebirdMutation; summary: string; structure?:{draft:TableDraft;base:string;plan:SchemaReview} }>();
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState<{ script: string }>();
  const pending = useRef(false);
  const rows = (key: string) => sections.find(s => s.key === key)?.grid?.rows ?? [];
  const names = (key: string) => Array.from(new Set(rows(key).map(row => row[0]).filter((item): item is string => !!item)));
  const columns = names("columns");
  const [selected, setSelected] = useState(columns);
  const changing = tool === "renameColumn" || tool === "dropColumn" || tool === "resizeColumn";
  const generating = tool === "createProcedure" || tool === "createView";
  const choosing = changing || tool === "trigger" || tool === "index";
  const toggle = tool === "trigger" || tool === "triggers" || tool === "index" || tool === "indexes";
  const destructive = tool === "dropColumn" || tool === "dropTable" || tool === "clear";
  const withLength = tool === "resizeColumn" || (tool === "addColumn" && kind === "VARCHAR");
  const candidates = tool === "resizeColumn" ? columns.filter(column => rows("columns").some(row => row[0] === column && /^VARCHAR\b/i.test(row[1] ?? "")))
    : changing ? columns : names(tool === "trigger" ? "triggers" : "indexes");
  const target = candidates.includes(source) ? source : candidates[0];
  const operation = active ? "Ativar" : "Desativar";
  function plan(tool: Exclude<Tool, "audit">) {
    const newName = name.trim();
    switch (tool) {
      case "addColumn": return {
        change: { op:tool, name:newName, type:kind, ...(withLength ? { length:Number(length) } : {}) },
        summary:"Adicionar a coluna “" + newName + "” do tipo " + kind + (withLength ? "(" + length + ")" : "") + ".",
      };
      case "renameColumn": return { change:{ op:tool, name:target, to:newName }, summary:"Renomear “" + target + "” para “" + newName + "”." };
      case "resizeColumn": return { change:{ op:tool, name:target, length:Number(length) }, summary:"Ampliar “" + target + "” para " + length + " caracteres." };
      case "dropColumn": return { change:{ op:tool, name:target }, summary:"Excluir a coluna “" + target + "” e todos os seus valores." };
      case "trigger":
      case "index": return { change:{ op:tool, name:target, active }, summary:operation + (tool === "trigger" ? " o trigger " : " o índice ") + "“" + target + "”." };
      case "triggers":
      case "indexes": return { change:{ op:tool, active }, summary:operation + (tool === "triggers" ? " todos os triggers de usuário." : " todos os índices que não pertencem a restrições.") };
      case "createProcedure":
      case "createView": {
        const picked = columns.filter(column => selected.includes(column));
        return { change:{ op:tool, name:newName, columns:picked }, summary:labels[tool] + " “" + newName + "” com as colunas " + picked.join(", ") + "." };
      }
      case "clear": return { change:{ op:tool }, summary:"Excluir todas as linhas da tabela. Triggers e regras de exclusão em cascata poderão afetar outras tabelas." };
      case "dropTable": return { change:{ op:tool }, summary:"Excluir a tabela inteira, incluindo sua estrutura e seus dados." };
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    if (tool === "audit") {
      try { setAudit({ script: auditScript(table, primaryKey) }); }
      catch (error) { notice.error(error instanceof AppError ? error.message : "Não foi possível preparar o log."); }
      return;
    }
    if (!review) {
      const proposal=plan(tool);
      const draft=asDraft(proposal.change);
      if (!draft) { setReview(proposal);return; }
      pending.current=true; setBusy(true);
      try {
        const current=await readTableSchemaAction(ctx,table);
        if (!current.ok) { notice.error(current.error.message);return; }
        const base=current.data.hash;
        const checked=await reviewSchemaAction(ctx,table,base,draft);
        if (!checked.ok) { notice.error(checked.error.message);return; }
        setReview({...proposal,structure:{draft,base,plan:checked.data}});
      } catch {notice.error("Não foi possível revisar a alteração.");}
      finally {pending.current=false;setBusy(false);}
      return;
    }
    if (confirmation !== table) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = review.structure
        ? await applySchemaAction(ctx,table,review.structure.base,review.structure.draft,review.structure.plan.hash,confirmation)
        : await mutateFirebirdTableAction(record.id, record.revision, table, review.change, confirmation, temporary);
      if (!result.ok) {
        notice.error(result.error.message);
        if (["UNAUTHENTICATED","FORBIDDEN","MFA_REQUIRED","NOT_FOUND","CONFLICT"].includes(result.error.code)) onAuthorizationFailure?.();
        setConfirmation("");
        return;
      }
      notice.success(tool === "clear" ? result.data.affected + " registro(s) excluído(s)." : "Alteração confirmada em " + record.name + ".");
      setOpen(false);
      onChanged(tool === "dropTable");
    } catch {
      setConfirmation("");
      notice.error("Sem confirmação do servidor. Atualize o catálogo e verifique o resultado antes de tentar novamente.");
    } finally { pending.current = false; setBusy(false); }
  }
  if (audit) return <Dialog open portal title="Preparar log da tabela" description={record.name + " · " + table}
    className="connection-dialog table-tools table-audit" presentation="compact" size="xl" onClose={() => setOpen(false)}>
    <SqlScriptPreview record={record} output={audit} fileName={"log-" + table} fail={error => {
      setOpen(false);
      notice.error(error.message);
      if (["UNAUTHENTICATED","FORBIDDEN","MFA_REQUIRED","NOT_FOUND","CONFLICT"].includes(error.code)) onAuthorizationFailure?.();
    }}>Revise o SQL antes de instalar a auditoria. Nenhuma alteração foi aplicada.</SqlScriptPreview>
    <Button type="button" size="sm" variant="outline" onClick={() => setAudit(undefined)}>Voltar</Button>
  </Dialog>;
  return <Dialog open portal title={review ? "Confirmar alteração" : "Estrutura e ações da tabela"}
    description={record.name + " · " + table} className="connection-dialog table-tools" presentation="compact"
    dismissible={!busy} size={review?.structure?"xl":undefined} showClose={false} onClose={() => setOpen(false)}>
    <Form onSubmit={submit} actions={<>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancelar</Button>
      {review && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setReview(undefined); setConfirmation(""); }}>Voltar</Button>}
      <Button type="submit" size="sm" tone={destructive ? "danger" : "primary"} loading={busy}
        disabled={review ? confirmation !== table : (choosing && !target) || (generating && !selected.length)}>
        {review ? "Confirmar alteração" : tool === "audit" ? "Gerar script" : "Revisar alteração"}
      </Button>
    </>}>
      {review ? <Box className="table-review">
        <Heading level={3}>{labels[tool]}</Heading>
        <Text>{review.summary}</Text>
        {review.structure && <Box className="schema-workspace obj-surface"><PlanSummary plan={review.structure.plan} copy={async()=>{
          try {
            const access=await checkFirebirdResultAccessAction(ctx.id,ctx.revision,ctx.ownerId);
            if(!access.ok){notice.error(access.error.message);return;}
            await navigator.clipboard.writeText(reviewText(review.structure!.plan.statements));notice.success("SQL copiado.");
          } catch {notice.error("Não foi possível copiar o SQL.");}
        }}/></Box>}
        <Text>Banco {record.name} em {record.host}/{record.port} · {record.database}</Text>
        <Text>O Firebird aplicará a operação em uma transação com as permissões do seu usuário.</Text>
        <Input autoComplete="off" spellCheck={false} required disabled={busy} label={"Digite " + table + " para confirmar"}
          value={confirmation} onChange={event => setConfirmation(event.currentTarget.value)} />
      </Box> : <>
        <Select label="Operação" value={tool} options={actions} onChange={value => {
          setTool(value as Tool); setName(""); setSource(""); setActive(true);
        }} />
        {choosing && (target ? <Select label={changing ? "Coluna" : tool === "trigger" ? "Trigger" : "Índice"} options={choices(candidates)}
          value={target} onChange={setSource} /> : <Text>Nenhum item disponível para esta operação.</Text>)}
        {(tool === "addColumn" || tool === "renameColumn" || generating) && <Input label={generating ? "Nome do objeto" : "Nome da nova coluna"}
          required maxLength={63} autoComplete="off" value={name} spellCheck={false} onChange={event => setName(event.currentTarget.value)}
          helperText="Use o nome sem aspas. Maiúsculas e minúsculas serão preservadas." />}
        {tool === "addColumn" && <Select label="Tipo de dado" options={choices(types)} value={kind} onChange={value => setKind(value as typeof kind)} />}
        {withLength && <Input label="Comprimento" type="number" min={1} max={8191} value={length} required onChange={event => setLength(event.currentTarget.value)} />}
        {toggle && <Select label="Ação" options={activity} value={active ? "enable" : "disable"} onChange={value => setActive(value === "enable")} />}
        {generating && <Box className="table-field-picker" role="group" aria-label="Colunas">
          {columns.map(column => <Checkbox key={column} label={column} checked={selected.includes(column)}
            onChange={event => setSelected(event.currentTarget.checked ? [...selected,column] : selected.filter(c => c !== column))} />)}
        </Box>}
        {tool === "audit" && <Text>Gera um script de auditoria com data, usuário e operação.
          {primaryKey.length ? " Inclui as chaves anteriores e novas de cada registro." : " Esta tabela não possui chave primária para identificar o registro."}</Text>}
        {destructive && <Text>{plan(tool).summary}</Text>}
      </>}
    </Form>
  </Dialog>;
}

export function TableTools(props: ToolsProps) {
  return <>
    <Button type="button" size="sm" variant="outline" icon={<Pencil size={16} />}
      title="Editar estrutura e administrar tabela (F2)" aria-haspopup="dialog" aria-keyshortcuts="F2"
      disabled={!props.sections.length} onClick={() => props.setOpen(true)}>Estrutura</Button>
    {props.open && <TableDialog {...props} />}
  </>;
}
