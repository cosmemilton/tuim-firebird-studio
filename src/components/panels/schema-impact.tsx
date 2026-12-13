"use client";

import { useId, useMemo, useState } from "react";
import type { SchemaImpactItem } from "@/lib/firebird-schema";
import { ArrowLeft, ArrowRight, ChevronsLeft, ChevronsRight, Search } from "@/components/ui/catalog-icons";
import { Button, Input } from "@/components/ui/controls";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import { ConnectionDetailValue } from "./connection-detail-value";
import "./schema-impact.css";

const pageSize = 50;
const number = new Intl.NumberFormat("pt-BR");
const normalize = (value: string) => value.normalize("NFC").toLocaleLowerCase("pt-BR");

// The complete list belongs to the reviewed change. Only the current slice
// mounts controls and overflow observers. Filtering never edits the review.
export function SchemaImpact({ items, title = "Objetos afetados" }: { items: readonly SchemaImpactItem[]; title?: string }) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [hint, setHint] = useState<string | null>(null);
  const term = normalize(search.trim());
  const matches = useMemo(() => term
    ? items.filter(item => normalize(item.object).includes(term) || normalize(item.type).includes(term))
    : items, [term, items]);
  const pages = Math.ceil(matches.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const first = current * pageSize;
  const show = matches.slice(first, first + pageSize);
  function go(next: number) {
    setHint(null);
    setPage(next);
    const list = document.getElementById(id);
    if (list) {
      list.scrollTop = 0;
      list.focus({ preventScroll: true });
    }
  }
  const navigation = [
    { label:"Primeira página", icon:ChevronsLeft, to:0, disabled:current === 0 },
    { label:"Página anterior", icon:ArrowLeft, to:current - 1, disabled:current === 0 },
    { label:"Próxima página", icon:ArrowRight, to:current + 1, disabled:current === pages - 1 },
    { label:"Última página", icon:ChevronsRight, to:pages - 1, disabled:current === pages - 1 },
  ];

  return <Section className="schema-impact" data-testid="schema-impact" aria-label={title} tabIndex={-1}>
    <Box className="schema-impact-heading">
      <Heading level={3}>{title}</Heading>
      <Box as="span" role="status" aria-atomic="true">
        {term ? number.format(matches.length) + " de " : ""}{number.format(items.length)}
      </Box>
    </Box>
    {items.length === 0 ? <Text>Nenhuma referência encontrada no catálogo.</Text> : <>
      <Input type="search" autoComplete="off" aria-label="Filtrar por tipo ou objeto" placeholder="Filtrar por tipo ou objeto"
        value={search} startIcon={<Search size={15} aria-hidden="true" />}
        onChange={event => {
          setSearch(event.currentTarget.value);
          setPage(0);
          setHint(null);
          const list = document.getElementById(id);
          if (list) list.scrollTop = 0;
        }} />
      <Box id={id} className="schema-impact-scroll" data-testid="schema-impact-list" role="region" aria-label={"Lista de " + title.toLocaleLowerCase("pt-BR")} tabIndex={0}>
        <Box as="table" aria-label={title}>
          <Box as="thead"><Box as="tr"><Box as="th" scope="col">Tipo</Box><Box as="th" scope="col">Objeto</Box></Box></Box>
          <Box as="tbody">
            {show.map(item => <Box as="tr" key={JSON.stringify([item.type,item.object])}>
              <Box as="td"><ConnectionDetailValue value={item.type} activeId={hint} setActiveId={setHint} /></Box>
              <Box as="td"><ConnectionDetailValue value={item.object} activeId={hint} setActiveId={setHint} /></Box>
            </Box>)}
            {!show.length && <Box as="tr"><Box as="td" colSpan={2}>Nenhum objeto corresponde ao filtro.</Box></Box>}
          </Box>
        </Box>
      </Box>
      {pages > 1 && <Box className="schema-impact-pager" role="group" aria-label="Paginação de objetos afetados">
        <Box as="span" aria-live="polite">Página {number.format(current + 1)} de {number.format(pages)}</Box>
        {navigation.map(({ label, icon: Icon, to, disabled }) => <Button key={label} type="button" size="sm"
          variant="ghost" shape="square" iconOnly aria-controls={id} aria-label={label} title={label}
          icon={<Icon size={15} aria-hidden="true" />} disabled={disabled} onClick={() => go(to)} />)}
      </Box>}
    </>}
  </Section>;
}
