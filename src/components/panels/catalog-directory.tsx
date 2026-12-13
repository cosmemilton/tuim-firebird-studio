"use client";

import { useId, useState } from "react";
import { Button, Select } from "@/components/ui/controls";
import { CatalogIcon, ArrowLeft, ArrowRight } from "@/components/ui/catalog-icons";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import { firebirdCategories, type FirebirdCatalog, type FirebirdObjectKind, type FirebirdObjectRef } from "@/lib/firebird-catalog";

const pageSize = 50;
export function CatalogDirectory({ catalog, kind, onKind, onOpen, loadingNames, onMore }: { catalog: FirebirdCatalog; kind: FirebirdObjectKind | "";
  onKind: (kind: FirebirdObjectKind | "") => void; onOpen: (obj: FirebirdObjectRef) => void;
  loadingNames: FirebirdObjectKind[]; onMore: (kind: FirebirdObjectKind) => void }) {
  const [page, setPage] = useState(0);
  const listId = useId();
  const groups = catalog.groups.filter(group => !kind || group.kind === kind);
  const objects = groups.flatMap(group => group.names.map(name => ({ kind: group.kind, name })));
  const current = Math.min(page, Math.max(0, Math.ceil(objects.length / pageSize) - 1));
  const options = [{ value: "all", label: "Todos os tipos" }, ...catalog.groups.map(group => ({ value: group.kind, label: firebirdCategories[group.kind] }))];
  const moreGroups = (current + 1) * pageSize >= objects.length ? groups.filter(group => group.count > group.names.length) : [];
  const moreButtons = moreGroups.map(group => <Button key={group.kind} type="button" variant="outline" size="sm"
    disabled={loadingNames.includes(group.kind)} onClick={() => onMore(group.kind)}>Carregar mais · {firebirdCategories[group.kind]}</Button>);
  function changePage(next: number) {
    setPage(next);
    const list = document.getElementById(listId);
    if (list) {
      list.scrollTop = 0;
      list.focus({ preventScroll: true });
    }
  }
  return <Section className="catalog-directory" aria-label="Objetos do banco">
    <Box className="directory-heading"><Heading level={2}>Objetos do banco</Heading>
      <Select label="Tipo de objeto" value={kind || "all"} options={options} onChange={value => {setPage(0); onKind(value === "all" ? "" : value as FirebirdObjectKind);}} />
    </Box>
    <Box key={kind} id={listId} className="directory-scroll" role="region" aria-label="Lista de objetos do banco" tabIndex={0}>
      {objects.length ? <Box as="table" className="catalog-directory-table">
        <Box as="thead"><Box as="tr"><Box as="th" scope="col">Nome</Box><Box as="th" scope="col">Categoria</Box></Box></Box>
        <Box as="tbody">{objects.slice(current*pageSize, (current+1)*pageSize).map(object => <Box as="tr" key={JSON.stringify(object)}>
          <Box as="td"><Button type="button" variant="ghost" size="sm" icon={<CatalogIcon kind={object.kind} />} onClick={() => onOpen(object)}>{object.name}</Button></Box>
          <Box as="td">{firebirdCategories[object.kind]}</Box>
        </Box>)}</Box>
        {moreButtons.length > 0 && <Box as="tfoot"><Box as="tr"><Box as="td" colSpan={2}>{moreButtons}</Box></Box></Box>}
      </Box> : <><Text className="catalog-message">Nenhum objeto nesta categoria.</Text>{moreButtons}</>}
    </Box>
    {objects.length > pageSize && <Box className="directory-paging">
      <Button type="button" size="sm" variant="outline" aria-label="Página anterior" aria-controls={listId} iconOnly icon={<ArrowLeft size={15} />} disabled={!current} onClick={() => changePage(current - 1)} />
      <Text>{current + 1} / {Math.ceil(objects.length/pageSize)}</Text>
      <Button type="button" size="sm" variant="outline" aria-label="Próxima página" aria-controls={listId} iconOnly icon={<ArrowRight size={15} />} disabled={(current+1)*pageSize >= objects.length} onClick={() => changePage(current + 1)} />
    </Box>}
  </Section>;
}
