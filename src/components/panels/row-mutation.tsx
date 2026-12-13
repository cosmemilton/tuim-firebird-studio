"use client";

import { useRef, useState } from "react";
import { mutateFirebirdTableAction } from "@/actions/firebird-mutation";
import type { FirebirdGrid, FirebirdObjectDetail } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import type { FirebirdMutation } from "@/lib/firebird-mutation";
import { Button, Input, Select, Textarea, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { Pencil, Trash2 } from "@/components/ui/explorer-controls";
import { Plus } from "@/components/ui/icons";
import { Box, Heading, Inline, Text } from "@/components/ui/primitives";
import "./row-mutation.css";

export type TableEditTarget = {
  record: FirebirdConnection;
  temporary?: FirebirdLogin;
  fields: NonNullable<FirebirdObjectDetail["tableFields"]>;
  onChanged: () => void;
  onAuthorizationFailure?: () => void;
};
type Props = { table: TableEditTarget; name: string; grid: FirebirdGrid; position: number; fields?: FirebirdGrid };
type Operation = "insert" | "update" | "delete";
type Field = TableEditTarget["fields"][number];
const labels = { insert: "Inserir registro", update: "Editar registro", delete: "Excluir registro" };
const success = { insert: "Registro inserido.", update: "Registro atualizado.", delete: "Registro excluído." };

function writable(field: Field) {
  return field.editable && !field.computed && !field.identity;
}

function display(value: string | null | undefined) {
  if (value === undefined) return "Definido pelo banco";
  if (value === null) return "NULL";
  return value === "" ? '"" (texto vazio)' : JSON.stringify(value);
}

function EditableField({ field, type, initial, value, change }: {
  field: Field; type?: string; initial?: string | null; value?: string | null;
  change: (value: string | null | undefined) => void;
}) {
  const mode = value === undefined ? "omit" : value === null ? "null" : "value";
  const text = value === undefined ? initial : value;
  const options = [
    { value: "omit", label: initial !== undefined ? "Manter" : field.hasDefault ? "Padrão do banco" : "Omitir" },
    { value: "value", label: "Valor" },
    ...(!field.required ? [{ value: "null", label: "NULL" }] : []),
  ];
  return <Box className="fb-row-field">
    <Box className="fb-row-label">
      <Inline>{field.name}</Inline>
      <Inline>{[type, field.primary && "Chave", field.required && "Não nulo"].filter(Boolean).join(" · ")}</Inline>
    </Box>
    <Textarea rows={1} label={"Valor de " + field.name} value={text ?? ""} spellCheck={false} autoComplete="off" maxLength={8191}
      disabled={mode === "null"} placeholder={text === null ? "NULL" : undefined}
      onChange={event => change(event.currentTarget.value)} />
    <Select label={"Ação em " + field.name} value={mode} options={options}
      onChange={next => change(next === "omit" ? undefined : next === "null" ? null : initial ?? "")} />
  </Box>;
}

function ChangeDialog({ table, name, grid, position, fields, operation, close }: Props & { operation: Operation; close: () => void }) {
  const notice = useNotice();
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(operation === "delete");
  const [confirmation, setConfirmation] = useState("");
  const [draft, setDraft] = useState(new Map<string, string | null>());
  const { record, temporary } = table;
  const inserting = operation === "insert";
  const original = inserting ? {} : Object.fromEntries(grid.columns.map((column, i) => [column, grid.rows[position][i]]));
  const types = new Map(fields?.rows.map(row => [row[0], row[1]]));
  const editable = table.fields.filter(field => writable(field) && (inserting || !field.primary));
  const keys = table.fields.filter(field => field.primary);
  const changes = operation === "delete" ? table.fields : editable.filter(({ name }) =>
    draft.has(name) && (inserting || original[name] !== draft.get(name)));
  const values = Object.fromEntries(changes.map(({ name }) => [name, draft.get(name)!]));

  function update(column: string, value: string | null | undefined) {
    setDraft(previous => {
      const next = new Map(previous);
      if (value === undefined) next.delete(column);
      else next.set(column, value);
      return next;
    });
  }
  function preview() {
    if (!inserting && !changes.length) { notice.error("Altere pelo menos um campo para continuar."); return; }
    const missing = editable.find(field => inserting && field.required && !field.primary && !field.hasDefault && !draft.has(field.name));
    if (missing) { notice.error("Informe um valor para " + missing.name + "."); return; }
    setConfirmation("");
    setReview(true);
  }
  async function commit() {
    if (!review || submitting.current || confirmation !== name) return;
    const mutation: FirebirdMutation = inserting ? { op: "insert", values }
      : operation === "delete" ? { op: "delete", original } : { op: "update", original, values };
    submitting.current = true;
    setBusy(true);
    try {
      const result = await mutateFirebirdTableAction(record.id, record.revision, name, mutation, confirmation, temporary);
      if (!result.ok) {
        const { code, message, reference } = result.error;
        notice.error(message + (reference ? " Referência " + reference + "." : ""));
        setConfirmation("");
        if (["UNAUTHENTICATED", "MFA_REQUIRED", "FORBIDDEN", "NOT_FOUND", "CONFLICT"].includes(code)) {
          close();
          table.onAuthorizationFailure?.();
        } else if (["STALE_ROW", "CONNECTION_FAILED", "INTERNAL"].includes(code)) {
          close();
          table.onChanged();
        }
        return;
      }
      close();
      notice.success(success[operation]);
      table.onChanged();
    } catch {
      close();
      notice.error("Não foi possível confirmar o resultado da transação. Confira os dados antes de repetir a operação.");
      table.onChanged();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <Dialog open portal presentation="compact" size="lg" title={labels[operation]} onClose={close}
    dismissible={!busy} showClose={!busy} footer={<Box className="fb-row-actions">
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
      {review && operation !== "delete" && <Button type="button" size="sm" variant="outline" disabled={busy}
        onClick={() => setReview(false)}>Voltar</Button>}
      {review ? <Button type="button" size="sm" tone={operation === "delete" ? "danger" : "primary"}
        disabled={busy || confirmation !== name} loading={busy} onClick={() => void commit()}>Confirmar</Button>
        : <Button type="button" size="sm" tone="primary" onClick={preview}>Revisar alterações</Button>}
    </Box>}>
    <Box className="fb-row-dialog">
      <Box as="dl" className="fb-row-context">
        <Box><Box as="dt">Banco</Box><Box as="dd">{record.name}</Box></Box>
        <Box><Box as="dt">Tabela</Box><Box as="dd">{name}</Box></Box>
        {keys.map(key => <Box key={key.name}><Box as="dt">Chave · {key.name}</Box>
          <Box as="dd">{display(inserting ? draft.get(key.name) : original[key.name])}</Box></Box>)}
      </Box>
      {review ? <>
        <Heading level={3}>{operation === "delete" ? "Registro a excluir" : inserting ? "Registro a inserir" : "Valores a alterar"}</Heading>
        {changes.length ? <Box as="dl" className="fb-row-diff" tabIndex={0}>
          {changes.map(({ name }) => <Box key={name}>
            <Box as="dt">{name}</Box>
            <Box as="dd">
              {!inserting && <Box as="span">{display(original[name])}</Box>}
              {operation === "update" && <Box as="span"> → </Box>}
              {operation !== "delete" && <Box as="strong">{display(draft.get(name))}</Box>}
            </Box>
          </Box>)}
        </Box> : <Text>Todos os valores serão definidos pelo banco.</Text>}
        <Text>Ao confirmar, o Firebird grava a alteração em uma transação. Cancelar descarta a solicitação.</Text>
        <Input label="Digite o nome exato da tabela" autoComplete="off" spellCheck={false}
          value={confirmation} disabled={busy} onChange={event => setConfirmation(event.currentTarget.value)} />
      </> : <>
        <Text>{inserting ? "Campos omitidos ficam a cargo do banco." : "Edite os valores desejados. A chave é fixa."}
          {" "}Use Valor com o campo em branco para gravar texto vazio ou escolha NULL para remover o valor.</Text>
        <Box className="fb-row-fields">
          {editable.length ? editable.map(field => <EditableField key={field.name} field={field}
            type={types.get(field.name) ?? undefined} initial={inserting ? undefined : original[field.name]}
            value={draft.get(field.name)} change={value => update(field.name, value)} />)
            : <Text>O Firebird preencherá os campos gerados.</Text>}
        </Box>
      </>}
    </Box>
  </Dialog>;
}

export function TableRowActions(props: Props) {
  const { table, grid, position } = props;
  const [operation, setOperation] = useState<Operation | null>(null);
  const keyed = table.fields.some(field => field.primary);
  const editable = grid.rowEditable?.[position] === true && keyed;
  const reason = !keyed ? "A tabela não tem chave primária." : position < 0 ? "Selecione um registro." :
    "A amostra não contém todos os valores necessários para verificar o registro.";
  const operations = [
    { op: "insert", icon: Plus, disabled: false, title: "Inserir" },
    { op: "update", icon: Pencil, disabled: !editable || !table.fields.some(field => writable(field) && !field.primary), title: "Editar" },
    { op: "delete", icon: Trash2, disabled: !editable, title: "Excluir" },
  ] as const;
  return <Box className="fb-row-actions" role="group" aria-label="Operações da tabela">
    {operations.map(({op, icon: Icon, disabled, title}) =>
      <Button key={op} type="button" size="sm" variant="outline" tone={op === "delete" ? "danger" : "default"}
        icon={<Icon size={15} />} disabled={disabled} aria-label={labels[op]} aria-haspopup="dialog"
        title={disabled ? editable ? "Não há campos editáveis." : reason : labels[op]}
        onClick={() => setOperation(op)}>{title}</Button>)}
    {operation && <ChangeDialog {...props} operation={operation} close={() => setOperation(null)} />}
  </Box>;
}
