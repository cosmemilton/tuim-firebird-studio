"use client";

import { useId, useState } from "react";
import type { ProcedureParam } from "@/lib/firebird-procedure";
import { formatType, parseType, typeOptions, type TypeFields } from "@/lib/procedure-types";
import { Button, Input, Select, useNotice } from "@/components/ui/controls";
import { Checkbox, ChevronDown, Pencil, Trash2 } from "@/components/ui/explorer-controls";
import { Check, LockKeyhole, Plus } from "@/components/ui/icons";
import { Box, Inline, List, ListItem, Text } from "@/components/ui/primitives";
import "./procedure-fields.css";

type Props = {
  section: "inputs" | "outputs" | "locals";
  rows: ProcedureParam[];
  change: (next: ProcedureParam[]) => void;
  domains: string[];
  tables: string[];
  protegidas?: boolean[];
  busy: boolean;
};

type Editing = { index: number; fields: TypeFields };
const options = typeOptions.map(value => ({ value, label: value }));
const sizes = ["CHAR", "VARCHAR"];
const numbers = ["NUMERIC", "DECIMAL"];
const domainTypes = ["Domínio", "TYPE OF"];
const blobs = ["BLOB", "BLOB SUB_TYPE TEXT"];
const textTypes = [...sizes, "BLOB SUB_TYPE TEXT"];
const collatable = [...textTypes, ...domainTypes, "TYPE OF COLUMN"];

function missing(row: ProcedureParam, t: TypeFields) {
  if (!row.name.trim()) return "Informe o nome.";
  if (!t.kind) return "Selecione o tipo.";
  if (sizes.includes(t.kind) && !(+t.length >= 1 && +t.length <= 32767))
    return "Informe um tamanho entre 1 e 32767.";
  if (numbers.includes(t.kind)) {
    if (!(+t.precision >= 1 && +t.precision <= 18)) return "Informe uma precisão entre 1 e 18.";
    if (!(+t.scale >= 0 && +t.scale <= +t.precision)) return "A escala deve ficar entre zero e a precisão.";
  }
  if (domainTypes.includes(t.kind) && !t.domain.trim()) return "Escolha ou informe o domínio.";
  if (t.kind === "TYPE OF COLUMN" && (!t.table.trim() || !t.column.trim()))
    return "Informe a tabela e a coluna de origem.";
}

function TypeControls({ label, fields, onChange, busy, prefix, domains: names, tables }: {
  label: string; fields: TypeFields; onChange: (next: TypeFields) => void;
  busy: boolean; prefix: string; domains: string[]; tables: string[];
}) {
  function field(key: keyof TypeFields, text: string, suggestions?: string[]) {
    const list = suggestions?.length ? prefix + "-" + key : undefined;
    const numeric = ["length", "precision", "scale", "segment"].includes(key);
    return <>
      <Input density="compact" label={text} value={fields[key]} disabled={busy}
        spellCheck={false} autoComplete="off" inputMode={numeric ? "numeric" : undefined} list={list}
        onChange={e => onChange({ ...fields, [key]: e.currentTarget.value })} />
      {list && <Box as="datalist" id={list}>
        {suggestions?.map(name => <Box as="option" key={name} value={name} />)}
      </Box>}
    </>;
  }
  const { kind } = fields;
  return <>
    <Select density="compact" label={label} value={kind} options={options} disabled={busy}
      onChange={next => {
        if (kind === next) return;
        const type = parseType(next);
        if (numbers.includes(next)) type.scale = "0";
        onChange(type);
      }} />
    {sizes.includes(kind) && field("length", "Tamanho")}
    {numbers.includes(kind) && <>{field("precision", "Precisão")}{field("scale", "Escala")}</>}
    {blobs.includes(kind) && field("segment", "Segmento")}
    {textTypes.includes(kind) && field("charset", "Charset")}
    {domainTypes.includes(kind) && field("domain", "Domínio", names)}
    {kind === "TYPE OF COLUMN" && <>{field("table", "Tabela", tables)}{field("column", "Coluna")}</>}
    {collatable.includes(kind) && field("collation", "Collation")}
  </>;
}

export function ProcedureFields({ section, rows, change, busy, domains, tables, protegidas }: Props) {
  const id = useId();
  const notice = useNotice();
  const [editing, setEditing] = useState<Editing | null>(null);
  const local = section === "locals";
  const item = local ? "variável" : "parâmetro";
  const article = local ? "da variável" : "do parâmetro";
  const count = rows.length;
  const total = count === 1 ? item : local ? "variáveis" : "parâmetros";
  const allowsDefault = section !== "outputs";

  // Preserve the other row identities. Untouched locals retain their exact stored declaration.
  function patch(index: number, partial: Partial<ProcedureParam>) {
    change(rows.map((row, i) => i === index ? { ...row, ...partial } : row));
  }

  function focus(target: string) {
    requestAnimationFrame(() => document.getElementById(id + "-" + target)?.focus());
  }

  function canLeave() {
    if (!editing || !rows[editing.index]) return true;
    const message = missing(rows[editing.index], editing.fields);
    if (!message) return true;
    notice.error(message);
    return false;
  }

  function toggle(index: number) {
    if (busy || protegidas?.[index] || !canLeave()) return;
    if (editing?.index === index) {
      setEditing(null);
      focus("row-" + index);
      return;
    }
    setEditing({ index, fields: parseType(rows[index].type) });
    focus("name");
  }

  function add() {
    if (busy || !canLeave()) return;
    const next = { name: "", type: "INTEGER", notNull: false, defaultValue: null };
    change([...rows, next]);
    setEditing({ index: count, fields: parseType(next.type) });
    focus("name");
  }

  function remove(index: number) {
    if (busy || protegidas?.[index]) return;
    change(rows.filter((_, i) => i !== index));
    if (editing?.index === index) setEditing(null);
    else if (editing && editing.index > index) setEditing({ ...editing, index: editing.index - 1 });
    const next = rows.findIndex((_, i) => i > index && !protegidas?.[i]);
    if (next >= 0) focus("row-" + (next - 1));
    else focus("add");
  }

  return <Box className="proc-fields">
    <Box className="proc-fields-header">
      <Text>{count} {total}</Text>
      <Button id={id + "-add"} type="button" size="sm" variant="outline"
        icon={<Plus size={15} aria-hidden="true" />} disabled={busy || (!local && count >= 255)}
        onClick={add}>Adicionar {item}</Button>
    </Box>
    {!count && <Text className="proc-fields-empty">{local ? "Nenhuma variável local." :
      section === "inputs" ? "Nenhum parâmetro de entrada." : "Nenhum parâmetro de saída."}</Text>}
    {count > 0 && <List className="proc-fields-list">
      {rows.map((row, i) => {
        const n = i + 1;
        const protectedRow = Boolean(protegidas?.[i]);
        const active = editing?.index === i && !protectedRow ? editing : null;
        const summary = [row.name, row.type, row.notNull ? "NOT NULL" : "",
          row.defaultValue === null ? "" : "= " + row.defaultValue].filter(Boolean).join(" ");
        return <ListItem key={i} className="proc-field" data-open={Boolean(active)}>
          <Box className="proc-field-line">
            <Button unstyled type="button" className="proc-field-summary" id={id + "-row-" + i}
              title={summary} aria-label={`Editar ${item} ${n}`} aria-describedby={id + "-data-" + i}
              disabled={busy || protectedRow} onClick={() => toggle(i)}
              aria-expanded={Boolean(active)} aria-controls={active ? id + "-details" : undefined}>
              <Inline className="proc-field-index">{n}</Inline>
              <Box as="span" id={id + "-data-" + i} className="proc-field-data">
                <Inline className="proc-field-name">{row.name || (local ? "Nova variável" : "Novo parâmetro")}</Inline>
                <Inline className="proc-field-type">{row.type}{row.notNull ? " NOT NULL" : ""}</Inline>
                {allowsDefault && row.defaultValue !== null &&
                  <Inline className="proc-field-default">= {row.defaultValue}</Inline>}
                {protectedRow && <Inline className="proc-field-protected">Comentário interno preservado</Inline>}
              </Box>
              {protectedRow ? <LockKeyhole size={14} aria-hidden="true" /> : active
                ? <ChevronDown size={15} aria-hidden="true" /> : <Pencil size={15} aria-hidden="true" />}
            </Button>
            <Button type="button" variant="ghost" tone="danger" iconOnly size="sm" className="proc-field-remove"
              icon={<Trash2 size={15} aria-hidden="true" />} disabled={busy || protectedRow}
              aria-label={`Remover ${item} ${n}`} title={"Remover " + item} onClick={() => remove(i)} />
          </Box>
          {active && <Box id={id + "-details"} className="proc-field-details">
            <Box className="proc-field-inputs">
              <Input density="compact" id={id + "-name"} label={`Nome ${article}`} value={row.name}
                spellCheck={false} autoComplete="off" disabled={busy} maxLength={31}
                onChange={e => patch(i, { name: e.currentTarget.value.toUpperCase() })} />
              <TypeControls label={`Tipo ${article}`} fields={active.fields}
                prefix={id} domains={domains} tables={tables} busy={busy}
                onChange={fields => {
                  // Keep partial SQL fields while the user types. Parse only when opening a row.
                  setEditing({ index: i, fields });
                  const type = formatType(fields);
                  if (type !== row.type) patch(i, { type });
                }} />
              {allowsDefault && <Input density="compact" label="Valor padrão" value={row.defaultValue ?? ""}
                autoComplete="off" spellCheck={false} disabled={busy}
                onChange={e => patch(i, { defaultValue: e.currentTarget.value || null })} />}
              <Checkbox label="NOT NULL" checked={row.notNull}
                disabled={busy} onChange={e => patch(i, { notNull: e.currentTarget.checked })} />
            </Box>
            <Box className="proc-field-footer">
              {allowsDefault && <Text>Em branco omite o padrão local. Use '' para texto vazio.</Text>}
              <Button type="button" size="sm" variant="outline" disabled={busy}
                icon={<Check size={15} aria-hidden="true" />} onClick={() => toggle(i)}>Concluir</Button>
            </Box>
          </Box>}
        </ListItem>;
      })}
    </List>}
  </Box>;
}
