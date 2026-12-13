"use client";

import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import type { FirebirdGrid } from "@/lib/firebird-catalog";
import { Button, Input, useNotice } from "@/components/ui/controls";
import { Search } from "@/components/ui/catalog-icons";
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from "@/components/ui/object-icons";
import { Box, Heading, Inline, Text } from "@/components/ui/primitives";
import { useGridExport, type ExportContext } from "./grid-export";
import { TableRowActions, type TableEditTarget } from "./row-mutation";
import "./object-data.css";

// Print only the requested object. React renders untrusted names and values as text.
export function useObjectPrint() {
  const [sheet, setSheet] = useState<ReactNode>(null);
  const notice = useNotice();
  function print(title: string, body: ReactNode) {
    try {
      flushSync(() => setSheet(<><Heading>{title}</Heading>{body}</>));
      window.print();
    } catch {
      notice.error("Não foi possível abrir a impressão.");
    } finally { setSheet(null); }
  }
  return { print, sheet: sheet && createPortal(<Box className="fb-print-sheet">{sheet}</Box>, document.body) };
}

function Cell({ value }: { value: string | null }) {
  return value === null ? <Inline className="object-null">NULL</Inline> : <>{value}</>;
}

function RowTable({ label, grid, current, select }: {
  label: string; grid: FirebirdGrid; current: number; select: (row: number) => void;
}) {
  const id = useId();
  function navigate(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const last = grid.rows.length - 1;
    const target = event.key === "ArrowDown" ? Math.min(current + 1, last)
      : event.key === "ArrowUp" ? Math.max(current - 1, 0)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (target === null) return;
    event.preventDefault();
    document.getElementById(id + target)?.focus();
  }
  return <Box className="object-result" data-testid="object-grid">
    <Box className="object-grid-scroll" role="region" aria-label={label} onKeyDown={navigate}>
      <Box as="table" className="object-grid" aria-label={label}>
        <Box as="thead"><Box as="tr">{grid.columns.map((column, i) =>
          <Box as="th" scope="col" key={i}>{column}</Box>)}</Box></Box>
        <Box as="tbody">{grid.rows.map((row, i) =>
          <Box as="tr" key={i} id={id + i} tabIndex={i === current ? 0 : -1} aria-current={i === current || undefined}
            onClick={() => select(i)} onFocus={() => select(i)}>
            {row.map((value, j) => <Box as="td" key={j}><Cell value={value} /></Box>)}
          </Box>)}</Box>
      </Box>
    </Box>
  </Box>;
}

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

type ObjectDataProps = {
  name: string; grid: FirebirdGrid; fields?: FirebirdGrid; exportContext: ExportContext;
  table?: TableEditTarget;
};

export function ObjectData({ name, grid, fields, exportContext, table }: ObjectDataProps) {
  const id = useId();
  const [filter, setFilter] = useState("");
  const [index, setIndex] = useState(0);
  const filtered = useMemo(() => {
    const term = normalize(filter.trim());
    return term ? { ...grid, rows: grid.rows.filter(row => row.some(value => normalize(value ?? "NULL").includes(term))) } : grid;
  }, [grid, filter]);
  const count = filtered.rows.length;
  const current = Math.min(index, count - 1);
  const { control, shortcut } = useGridExport(exportContext, filtered, name, current, table ? name : undefined);
  const label = "Dados de " + name;
  const footer = grid.truncated ? "Primeiras " + grid.rows.length + " linhas. Há mais registros no banco."
    : grid.rows.length + (grid.rows.length === 1 ? " linha retornada." : " linhas retornadas.");
  const summary = filter.trim() ? count + (count === 1 ? " correspondência. " : " correspondências. ") + footer : footer;

  function select(next: number) {
    setIndex(next);
    requestAnimationFrame(() => {
      document.getElementById(id)?.querySelector('tr[aria-current="true"]')?.scrollIntoView({ block:"nearest", inline:"nearest" });
    });
  }
  const moves = [
    { title:"Primeiro registro", icon:ChevronFirst, next:0, disabled: current < 1 },
    { title:"Registro anterior", icon:ChevronLeft, next:current - 1, disabled: current < 1 },
    { title:"Próximo registro", icon:ChevronRight, next:current + 1, disabled: current === count - 1 },
    { title:"Último registro", icon:ChevronLast, next:count - 1, disabled: current === count - 1 },
  ];

  return <Box id={id} className="fb-data" onKeyDown={shortcut}>
    <Box className="fb-data-tools">
      <Input label="Filtrar na amostra" value={filter} type="search" autoComplete="off" spellCheck={false}
        startIcon={<Search size={16} />} onChange={event => { setFilter(event.currentTarget.value); setIndex(0); }} />
      {control}
    </Box>
    <Box className="fb-data-navigation">
      <Box className="fb-record-controls" role="group" aria-label="Navegação entre registros">
        {moves.map(({ title, icon: Icon, disabled, next }) =>
          <Button key={title} type="button" size="sm" variant="ghost" shape="square" iconOnly icon={<Icon size={17} />}
            aria-label={title} title={title} disabled={disabled} onClick={() => select(next)} />)}
        <Inline className="fb-position">{current + 1} / {count}</Inline>
      </Box>
      {table && <TableRowActions table={table} name={name} grid={grid}
        position={grid.rows.indexOf(filtered.rows[current])} fields={fields} />}
      <Box role="status" className="fb-data-count">{summary}</Box>
    </Box>
    {!count ? <Text className="object-state">{grid.rows.length ? "Nenhum registro corresponde ao filtro." : "A consulta não retornou linhas."}</Text>
      : <RowTable label={label} grid={filtered} current={current} select={setIndex} />}
  </Box>;
}
