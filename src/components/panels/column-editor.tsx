"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { ColumnEdit, SchemaDraft, SchemaImpactItem, SchemaSnapshot } from "@/lib/firebird-schema";
import { Button, useNotice } from "@/components/ui/controls";
import { ArrowRight } from "@/components/ui/catalog-icons";
import { ArrowUp } from "@/components/ui/explorer-controls";
import { KeyRound, Plus } from "@/components/ui/icons";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import { ColumnProperties, type ColumnView } from "./column-properties";
import { displayType, effectiveDefault, firstProblem, fromField, makeDraft, required, type ColumnRow } from "./column-draft";
import "./column-editor.css";

type Props = {
  snapshot: SchemaSnapshot; busy: boolean; reviewing?: boolean; impact: SchemaImpactItem[] | null;
  onInspect: (column: string) => void;
  onReview: (draft: SchemaDraft) => void;
  onDomain: (name?: string) => void;
};

function columnName(row: ColumnRow) {
  return row.edit.name || row.field?.name || "Nova coluna";
}

function defaultLabel(row: ColumnRow) {
  const value = effectiveDefault(row);
  return value === undefined ? "A verificar" : value === null ? "—" : value === "" ? "''" : value;
}

function positionText(position: number, moved: boolean) {
  return (moved ? "↕ " : "") + String(position).padStart(2,"0");
}

export function ColumnEditor(props: Props) {
  return <Editor key={props.snapshot.hash} {...props} />;
}

function Editor({ snapshot, busy, reviewing, impact, onInspect, onReview, onDomain }: Props) {
  const id = useId();
  const [rows, setRows] = useState<ColumnRow[]>(() => snapshot.fields.map(fromField));
  const next = useRef(rows.length);
  const [selectedKey, setSelectedKey] = useState(0);
  const [view, setView] = useState<ColumnView>("definition");
  const [reordering, setReordering] = useState(false);
  const drag = useRef<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const notice = useNotice();
  const liveRows = rows.filter(row => !row.edit.drop);
  const visibleRows = reordering ? liveRows : rows;
  const selected = visibleRows.find(row => row.key === selectedKey) ?? visibleRows[0];
  const position = visibleRows.indexOf(selected);
  const draft = makeDraft(rows);
  const count = draft.changes.length + Number(!!draft.order);
  const locked = busy || !!reviewing;
  const changed = new Set(draft.changes.map(change => change.original));
  const orderHelp = "Arraste uma linha ou use ↑ e ↓ no nome da coluna para mudar a posição." +
    (liveRows.length < rows.length ? " As colunas marcadas para exclusão ficam ocultas durante a reordenação." : "");

  function openDomain(name?: string) {
    if (name && count) {
      notice.error("Revise ou descarte o rascunho das colunas antes de editar um domínio compartilhado.");
      return;
    }
    onDomain(name);
  }

  function focusRow(key: number) {
    requestAnimationFrame(() => {
      const button = document.getElementById(id + "-row-" + key);
      button?.focus({preventScroll:true});
      button?.scrollIntoView({block:"nearest",inline:"nearest"});
    });
  }
  function focusForm(onlyStacked = false) {
    requestAnimationFrame(() => {
      const panel = document.getElementById(id);
      if (!panel || panel.closest("[hidden]") || (onlyStacked && panel.clientWidth > 700)) return;
      const form = panel.querySelector<HTMLElement>(".fb-column-pane");
      const control = form?.querySelector<HTMLElement>('.fb-column-form input:enabled, [role="tabpanel"]:not([hidden]) button:enabled')
        ?? form?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      control?.focus({preventScroll:true});
      form?.scrollIntoView({block:"nearest"});
    });
  }
  function select(row: ColumnRow, nextView = view) {
    if (locked) return;
    setSelectedKey(row.key);
    setView(nextView);
    if (nextView === "dependencies" && row.field && !row.edit.drop) onInspect(row.field.name);
  }
  function update(changes: Partial<ColumnEdit>) {
    if (locked || !selected) return;
    if (changes.drop) setReordering(false);
    setRows(current => current.map(row => row.key === selected.key
      ? {...row,edit:{ ...row.edit, ...changes }} : row));
  }
  function add() {
    const row: ColumnRow = {key:next.current++, edit:{name:"",type:{type:"INTEGER"}}};
    setRows([...rows,row]);
    setReordering(false);
    select(row,"definition");
    requestAnimationFrame(() => document.getElementById(id+"-row-"+row.key)?.scrollIntoView({block:"nearest"}));
    focusForm();
  }
  function discardNew() {
    const keep = rows.filter(row => row.key !== selected.key);
    const other = keep[Math.min(rows.indexOf(selected),keep.length-1)];
    setReordering(false);
    setRows(keep);
    if (other) {
      select(other,"definition");
      focusRow(other.key);
    }
  }
  function reset() {
    const original = snapshot.fields.map(fromField);
    setRows(original);
    setReordering(false);
    if (original.length) {
      const row = original.find(item => item.key === selectedKey) ?? original[0];
      select(row,"definition");
      focusRow(row.key);
    }
  }
  function move(from: number, to: number) {
    if (locked || !reordering || from === to || !liveRows[from] || !liveRows[to]) return;
    const reordered = liveRows.slice();
    const [row] = reordered.splice(from,1);
    reordered.splice(to,0,row);
    // Keep pending deletions in their slots so undo can restore them.
    let index = 0;
    setRows(rows.map(item => item.edit.drop ? item : reordered[index++]));
    setSelectedKey(row.key);
    focusRow(row.key);
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || locked) return;
    const next = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1
      : event.key === "Home" ? 0 : event.key === "End" ? visibleRows.length - 1 : undefined;
    if (next == null) return;
    event.preventDefault();
    if (!visibleRows[next]) return;
    if (reordering) move(index,next);
    else {
      select(visibleRows[next]);
      focusRow(visibleRows[next].key);
    }
  }
  function review() {
    if (locked || !count) return;
    const problem = firstProblem(rows, snapshot.major);
    if (problem) {
      setReordering(false);
      select(problem.row,problem.row.edit.auto ? "auto" : "definition");
      notice.error(columnName(problem.row) + " · " + problem.error);
      focusForm();
      return;
    }
    onReview(draft);
  }
  function toggleOrder() {
    setReordering(!reordering);
    setView("definition");
    const row = selected?.edit.drop ? liveRows[0] : selected;
    if (row) {
      setSelectedKey(row.key);
      focusRow(row.key);
    }
  }

  let livePosition = 0;
  return <Section className="fb-column-editor" id={id} aria-label="Editor de colunas" aria-busy={busy}>
    <Box className="fb-column-layout">
      <Box className="fb-column-list">
        <Box className="fb-column-heading">
          <Heading level={3}>Colunas da tabela</Heading>
          <Box className="fb-column-actions">
            <Button type="button" size="sm" variant="outline" disabled={locked || liveRows.length < 2}
              aria-pressed={reordering} onClick={toggleOrder}>
              <Box as="span" aria-hidden="true">↕</Box> Reordenar
            </Button>
            <Button type="button" size="sm" variant="outline" icon={<Plus size={14} />} disabled={locked}
              onClick={add}>Nova coluna</Button>
          </Box>
        </Box>
        {reordering && selected && <Box className="fb-column-order">
          <Box as="span" role="status">{columnName(selected)} · Posição {position + 1} de {liveRows.length}</Box>
          <Box className="fb-column-actions">
            <Button type="button" size="sm" variant="ghost" iconOnly title="Subir coluna" aria-label="Subir coluna"
              disabled={locked || position === 0} icon={<ArrowUp size={16} />} onClick={() => move(position,position-1)} />
            <Button type="button" size="sm" variant="ghost" iconOnly title="Descer coluna" aria-label="Descer coluna"
              disabled={locked || position === liveRows.length - 1} icon={<ArrowUp size={16} style={{transform:"rotate(180deg)"}} />}
              onClick={() => move(position,position+1)} />
          </Box>
        </Box>}
        <Box className="fb-column-scroll" role="region" aria-label="Lista de colunas" tabIndex={0}>
          <Box as="table" className="fb-column-grid" aria-label={"Colunas de "+snapshot.table}>
            <Box as="thead"><Box as="tr">
              <Box as="th" scope="col">Pos.</Box><Box as="th" scope="col">Nome</Box>
              <Box as="th" scope="col">Tipo</Box><Box as="th" scope="col">Nulo?</Box>
              <Box as="th" scope="col">Padrão</Box>
            </Box></Box>
            <Box as="tbody">
              {visibleRows.map((row,index) => {
                const active = selected === row;
                const label = columnName(row);
                const sqlType = displayType(row);
                const value = defaultLabel(row);
                const fixed = required(row);
                const removed = row.edit.drop;
                const edited = !row.field || changed.has(row.edit.original);
                const detail = removed ? "Exclusão pendente" : !row.field ? "Coluna nova" : edited ? "Alterada" : "";
                return <Box key={row.key} as="tr" data-current={active} data-target={row.key===target}
                  data-changed={edited} data-removed={removed} draggable={reordering && !locked}
                  onDragStart={e => {
                    if (locked || !reordering) { e.preventDefault(); return; }
                    drag.current = index;
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain",String(index + 1));
                    setSelectedKey(row.key);
                  }}
                  onDragOver={e => {
                    if (!reordering || drag.current == null || locked) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    setTarget(row.key);
                  }}
                  onDrop={e => {
                    if (drag.current == null) return;
                    e.preventDefault();
                    move(drag.current,index);
                    drag.current = null;
                    setTarget(null);
                  }}
                  onDragEnd={() => {drag.current = null;setTarget(null);}}
                  onClick={() => {
                    select(row);
                    if (!reordering) focusForm(true);
                  }}>
                  <Box as="td" title={detail}>{removed ? "−" : positionText(++livePosition,reordering)}</Box>
                  <Box as="td">
                    <Button type="button" unstyled disabled={locked} tabIndex={active ? 0 : -1}
                      id={id+"-row-"+row.key} className="fb-column-pick" aria-pressed={active}
                      aria-label={label} title={label + (detail ? " · "+detail : "")}
                      aria-describedby={id+"-help"} onKeyDown={event => navigate(event,index)}>
                      {row.field?.primary && <KeyRound size={13} aria-hidden="true" />}
                      <Box as="span">{label}</Box>
                      {edited && <Box as="span" aria-hidden="true">{removed ? "×" : "•"}</Box>}
                    </Button>
                  </Box>
                  <Box as="td" title={sqlType}>{sqlType}</Box>
                  <Box as="td">{fixed == null ? "Herdar" : fixed ? "Não" : "Sim"}</Box>
                  <Box as="td" title={value}>{value}</Box>
                </Box>;
              })}
            </Box>
          </Box>
        </Box>
        <Box className="fb-column-help" id={id+"-help"}>{reordering ? orderHelp
          : "Selecione uma coluna para editar. Use ↑ e ↓ para navegar."}</Box>
      </Box>
      {selected && <ColumnProperties busy={locked} row={selected} update={update} onDiscard={discardNew}
        view={view} choose={nextView => select(selected,nextView)} impact={impact} snapshot={snapshot} onDomain={openDomain} />}
    </Box>
    <Box className="fb-column-footer">
      <Box as="span" role="status">{count ? count + (count === 1 ? " alteração" : " alterações") + " no rascunho"
        : snapshot.fields.length + (snapshot.fields.length === 1 ? " coluna" : " colunas")} · Firebird {snapshot.version}</Box>
      <Box className="fb-column-actions">
        {count > 0 && <Button type="button" variant="ghost" size="sm" disabled={locked}
          onClick={reset}>Descartar rascunho</Button>}
        <Button type="button" tone="primary" size="sm" icon={<ArrowRight size={15} />} disabled={locked || !count}
          onClick={review}>Revisar alterações</Button>
      </Box>
    </Box>
  </Section>;
}
