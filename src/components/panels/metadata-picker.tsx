import { useState } from "react";
import { ArrowLeft, ArrowRight, CatalogIcon, ChevronRight, ChevronsLeft, ChevronsRight, Search } from "@/components/ui/catalog-icons";
import { ChevronDown } from "@/components/ui/explorer-controls";
import { Box, Heading, Inline, Text } from "@/components/ui/primitives";
import { Button, Input } from "@/components/ui/controls";
import { firebirdCategories, type FirebirdObjectKind, type FirebirdObjectRef } from "@/lib/firebird-catalog";
import { metadataKey } from "@/lib/metadata-script";

type PaneProps = {
  objects: FirebirdObjectRef[];
  add: boolean;
  move: (objects: FirebirdObjectRef[]) => void;
  disabled: boolean;
};

function Group({ kind, objects, add, move, disabled, searching }: PaneProps & { kind: FirebirdObjectKind; searching: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(80);
  const open = expanded || searching;
  const name = firebirdCategories[kind];
  const verb = add ? "Adicionar" : "Remover";
  const Arrow = add ? ArrowRight : ArrowLeft;
  return <Box className="meta-category">
    <Box className="meta-category-bar">
      <Button type="button" size="sm" variant="ghost" aria-expanded={open} aria-label={name + " (" + objects.length + ")"}
        icon={open ? <ChevronDown /> : <ChevronRight />} onClick={() => setExpanded(!expanded)} disabled={searching}>
        <CatalogIcon kind={kind} size={16} />{name}<Inline className="meta-count">{objects.length}</Inline>
      </Button>
      <Button type="button" size="sm" variant="ghost" iconOnly icon={<Arrow />} disabled={disabled}
        title={verb + " grupo"} aria-label={verb + " grupo " + name} onClick={() => move(objects)} />
    </Box>
    {open && <Box className="meta-entries">
      {objects.slice(0, limit).map(item => <Button key={item.name} type="button" size="sm" variant="ghost"
        disabled={disabled} aria-label={verb + " " + name + " · " + item.name}
        onClick={() => move([item])} icon={<Arrow size={15} />}>{item.name}</Button>)}
      {objects.length > limit && <Button type="button" size="sm" variant="outline" onClick={() => setLimit(n => n + 80)}>Mostrar mais</Button>}
    </Box>}
  </Box>;
}

function Pane({ objects, add, move, disabled }: PaneProps) {
  const [term, setTerm] = useState("");
  const label = add ? "Disponíveis" : "Selecionados";
  const lower = term.trim().toLocaleLowerCase("pt-BR");
  const groups = new Map<FirebirdObjectKind, FirebirdObjectRef[]>();
  const visible = objects.filter(item => !lower || item.name.toLocaleLowerCase("pt-BR").includes(lower)
    || firebirdCategories[item.kind].toLocaleLowerCase("pt-BR").includes(lower));
  for (const item of visible) {
    if (!groups.has(item.kind)) groups.set(item.kind, []);
    groups.get(item.kind)!.push(item);
  }
  return <Box className="meta-pane" role="group" aria-label={label}>
    <Box className="meta-pane-header">
      <Heading level={3}>{label}</Heading>
      <Inline className="meta-count">{objects.length}</Inline>
      <Button variant="ghost" size="sm" type="button" icon={add ? <ChevronsRight /> : <ChevronsLeft />}
        disabled={disabled || !visible.length} onClick={() => move(visible)}>
        {add ? (lower ? "Adicionar filtrados" : "Extrair todos") : (lower ? "Remover filtrados" : "Limpar")}
      </Button>
    </Box>
    <Input type="search" startIcon={<Search size={15} />} aria-label={"Filtrar " + label.toLowerCase()}
      placeholder="Filtrar por nome ou tipo" value={term} onChange={event => setTerm(event.currentTarget.value)} />
    <Box className="meta-groups" tabIndex={0} role="region" aria-label={"Objetos " + label.toLowerCase()}>
      {Array.from(groups, ([kind, list]) => <Group key={kind} kind={kind} objects={list} add={add} move={move} disabled={disabled} searching={!!lower} />)}
      {!visible.length && <Text className="meta-empty">{lower ? "Nenhum objeto corresponde ao filtro."
        : add ? "Não há outros objetos disponíveis." : "Use a seta de um grupo ou escolha os objetos pelo nome."}</Text>}
    </Box>
  </Box>;
}

export function MetadataPicker({ objects, selected, onChange, disabled }: {
  objects: FirebirdObjectRef[]; selected: Set<string>; onChange: (keys: Set<string>) => void; disabled: boolean;
}) {
  function move(refs: FirebirdObjectRef[], add: boolean) {
    const next = new Set(selected);
    for (const ref of refs) {
      if (add) next.add(metadataKey(ref));
      else next.delete(metadataKey(ref));
    }
    onChange(next);
  }
  return <Box className="meta-panes">
    <Pane objects={objects.filter(item => !selected.has(metadataKey(item)))} add move={items => move(items, true)} disabled={disabled} />
    <Pane objects={objects.filter(item => selected.has(metadataKey(item)))} add={false} move={items => move(items, false)} disabled={disabled} />
  </Box>;
}
