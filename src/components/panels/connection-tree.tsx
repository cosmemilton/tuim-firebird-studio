"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { FirebirdConnection } from "@/lib/firebird-connections";
import { Button } from "@/components/ui/controls";
import { ChevronDown, ChevronRight, Ellipsis, Folder, LoaderCircle, Pencil, PlugZap, Popover, Trash2 } from "@/components/ui/explorer-controls";
import { Database, KeyRound } from "@/components/ui/icons";
import { Box, Heading, List, ListItem, Section, Text } from "@/components/ui/primitives";
import { Activity, CatalogIcon, FileCode2, GitCompareArrows, Layers3, RefreshCw, Search, Share2, TerminalSquare, Unplug } from "@/components/ui/catalog-icons";
import { firebirdCategories, type FirebirdObjectKind, type FirebirdObjectRef } from "@/lib/firebird-catalog";
import { objectKey, type BankWorkspace } from "./use-catalog-workspace";

export type ConnectionOperation = "test" | "edit" | "credentials" | "remove" | "sql" | "search" | "metadata" | "compare" | "monitor" | "refresh" | "details" | "disconnect";
type RowProps = {
  detailsOpen: boolean;
  selectedId?: string; menuId: string | null; testingId: string | null; onMenu: (id: string | null) => void;
  onSelect: (id: string) => void; onAction: (record: FirebirdConnection, operation: ConnectionOperation) => void;
  get: (record: FirebirdConnection) => BankWorkspace;
  onExpand: (record: FirebirdConnection) => void;
  onCategory: (record: FirebirdConnection, kind: FirebirdObjectKind) => void;
  onMore: (record: FirebirdConnection, kind: FirebirdObjectKind) => void;
  onObject: (record: FirebirdConnection, object: FirebirdObjectRef) => void;
  filter: string;
};

function ConnectionMenu({ record, testingId, loaded, detailsOpen, onAction }: {
  detailsOpen: boolean;
  record: FirebirdConnection; testingId: string | null; loaded: boolean; onAction: (operation: ConnectionOperation) => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.closest('[role="menu"]')?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
  }, []);
  function move(event: KeyboardEvent<HTMLElement>) {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const current = buttons.findIndex(button => button === document.activeElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = (current + 1) % buttons.length; break;
      case "ArrowUp": next = (current - 1 + buttons.length) % buttons.length; break;
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    buttons[next]?.focus();
  }
  const testAction = <Button ref={loaded ? undefined : first} role="menuitem" type="button" variant="ghost" size="sm"
    className={loaded ? "catalog-menu-separated" : undefined}
    icon={<PlugZap size={20} />} loading={testingId === record.id} loadingLabel="Testando conexão…"
    disabled={testingId !== null} onClick={() => onAction("test")}>Testar conexão</Button>;
  return <Box className="connection-menu" role="menu" aria-label={`Ações de ${record.name}`} onKeyDown={move}>
    <Box className="catalog-menu-heading">{record.scope === "shared" ? "Banco compartilhado" : "Banco pessoal"}</Box>
    {!loaded && testAction}
    <Button ref={loaded ? first : undefined} role="menuitem" type="button" variant="ghost" size="sm"
      className="catalog-menu-accent" icon={<TerminalSquare size={20} />} onClick={() => onAction("sql")}>Abrir editor SQL</Button>
    <Button role="menuitem" type="button" variant="ghost" size="sm" icon={<Search size={18} />} onClick={() => onAction("search")}
      aria-keyshortcuts="Alt+Shift+F" title="Buscar em metadados (Alt+Shift+F)">Buscar em metadados</Button>
    <Button role="menuitem" type="button" variant="ghost" size="sm" icon={<FileCode2 size={18} />} onClick={() => onAction("metadata")}>Extrair metadados</Button>
    {loaded && <Button role="menuitem" type="button" variant="ghost" size="sm" icon={<GitCompareArrows size={18} />} onClick={() => onAction("compare")}>Comparar estrutura</Button>}
    {loaded && <Button role="menuitem" type="button" variant="ghost" size="sm" icon={<Activity size={18} />} onClick={() => onAction("monitor")}>Monitor do banco</Button>}
    <Button role="menuitem" type="button" variant="ghost" size="sm" icon={<RefreshCw size={15} />} onClick={() => onAction("refresh")}>{loaded ? "Atualizar objetos" : "Carregar objetos"}</Button>
    {!detailsOpen && <Button role="menuitem" type="button" variant="ghost" size="sm" className="catalog-menu-accent"
      icon={<Database size={20} />} onClick={() => onAction("details")}>Ver detalhes da conexão</Button>}
    {loaded && <Button role="menuitem" type="button" variant="ghost" size="sm" className="catalog-menu-separated" icon={<Unplug size={20} />} onClick={() => onAction("disconnect")}>Desconectar</Button>}
    {loaded && testAction}
    {record.canManage && <Button role="menuitem" type="button" variant="ghost" size="sm" icon={<Pencil size={15} />}
      onClick={() => onAction("edit")}>Editar registro</Button>}
    <Button role="menuitem" type="button" variant="ghost" size="sm" icon={<KeyRound size={15} />}
      onClick={() => onAction("credentials")}>Minhas credenciais</Button>
    {record.canManage && <Button role="menuitem" type="button" variant="ghost" size="sm" tone="danger" className="catalog-menu-remove" icon={<Trash2 size={15} />}
      onClick={() => onAction("remove")}>Remover registro</Button>}
  </Box>;
}

function CatalogBranch({ kind, names, count, open, active, onExpand, onObject, more, busy, onMore }: {
  kind: FirebirdObjectKind; names: string[]; count: number; open: boolean; active: string;
  onExpand: () => void; onObject: (object: FirebirdObjectRef) => void;
  more: boolean; busy: boolean; onMore: () => void;
}) {
  const [limit, setLimit] = useState(100);
  return <ListItem className="object-tree-group" data-kind={kind}>
    <Button type="button" className="connection-folder object-folder" variant="ghost" size="sm"
      data-tree-node="" aria-label={firebirdCategories[kind]} aria-expanded={open}
      icon={open ? <ChevronDown size={15} /> : <ChevronRight size={15} />} onClick={onExpand}>
      <CatalogIcon kind={kind} size={17} />{firebirdCategories[kind]}
      <Box as="span" className="object-count" title={count + " objetos"}>{count}</Box>
    </Button>
    {open && <List className="connection-children object-children">
      {names.slice(0, limit).map(name => <ListItem key={name}>
        <Button type="button" data-tree-node="" className="object-node" variant="ghost" size="sm" aria-label={name}
          aria-pressed={active === objectKey({kind,name})} icon={<CatalogIcon kind={kind} size={16} />}
          onClick={() => onObject({kind,name})}>{name}</Button></ListItem>)}
      {!names.length && <ListItem className="tree-message">Nenhum objeto.</ListItem>}
      {names.length > limit && <ListItem><Button type="button" data-tree-node="" size="sm" variant="ghost" onClick={() => setLimit(v=>v+100)}>Mostrar mais</Button></ListItem>}
      {names.length <= limit && more && <ListItem><Button type="button" data-tree-node="" size="sm" variant="ghost"
        disabled={busy} onClick={onMore}>{busy ? "Carregando…" : "Carregar mais objetos"}</Button></ListItem>}
    </List>}
  </ListItem>;
}

export function matchesRecord(record: FirebirdConnection, term: string) {
  return [record.name, record.host, record.environment, record.database].some(value => value.toLocaleLowerCase("pt-BR").includes(term));
}

function ConnectionRow({ record, selectedId, menuId, testingId, detailsOpen, onMenu, onSelect, onAction, get, onExpand, onCategory, onObject, onMore, filter }: RowProps & { record: FirebirdConnection }) {
  const open = menuId === record.id;
  const bank = get(record);
  const term = matchesRecord(record, filter) ? "" : filter;
  const expanded = bank.expanded || Boolean(term);
  const testing = testingId === record.id;
  const trigger = useRef<HTMLButtonElement>(null);
  function openMenu() { onSelect(record.id); onMenu(record.id); }
  return <ListItem className="connection-tree-entry" data-connection={record.id} data-testid="tree-connection">
    <Box className="connection-row" data-selected={selectedId === record.id}
    onContextMenu={event => { event.preventDefault(); openMenu(); }}
    onKeyDown={event => {
      if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") {
        event.preventDefault(); openMenu();
      }
    }}>
    <Button type="button" className="tree-disclosure" variant="ghost" size="sm" iconOnly
      aria-expanded={expanded} aria-label={(expanded ? "Recolher " : "Expandir ") + record.name}
      icon={expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />} onClick={() => onExpand(record)} />
    <Button type="button" variant="ghost" size="sm" data-tree-node="" className="connection-node" aria-pressed={selectedId === record.id}
      onKeyDown={event => { if ((event.key === "ArrowRight" && !expanded) || (event.key === "ArrowLeft" && expanded)) {event.preventDefault(); onExpand(record);} }}
      aria-label={record.name} title={record.name} icon={<Database size={17} />} onClick={() => onSelect(record.id)}>{record.name}</Button>
    <Popover align="start" className="explorer-context-popup" open={open} onOpenChange={next => { if (next) openMenu(); else onMenu(null); }}
      dismissOnEscape width={379} maxWidth="calc(100vw - 20px)" trigger={controls => <Button ref={node => { trigger.current = node; controls.ref(node); }}
        type="button" variant="ghost" size="sm" shape="square" iconOnly
        icon={testing ? <LoaderCircle size={17} className="cm-button__spinner" /> : <Ellipsis size={17} />}
        aria-label={`Ações de ${record.name}`} aria-busy={testing || undefined}
        title={testing ? "Testando conexão…" : "Ações do registro"} aria-haspopup="menu" aria-expanded={open}
        onClick={controls.toggle} />}>
      <ConnectionMenu record={record} testingId={testingId} loaded={Boolean(bank.catalog)} detailsOpen={detailsOpen} onAction={operation => {
        onMenu(null); trigger.current?.focus({preventScroll:true}); onAction(record, operation);
      }} />
    </Popover>
    </Box>
    {expanded && <List className="connection-children category-children" aria-label={"Categorias de " + record.name} aria-busy={bank.status === "loading"}>
      {bank.status === "loading" && <ListItem className="tree-message">Carregando objetos…</ListItem>}
      {bank.status === "error" && <ListItem><Button type="button" data-tree-node="" size="sm" variant="ghost" onClick={() => onAction(record,"refresh")}>Tentar carregar objetos</Button></ListItem>}
      {bank.catalog?.groups.map(group => {
        const categoryMatch = firebirdCategories[group.kind].toLocaleLowerCase("pt-BR").includes(term);
        const names = categoryMatch ? group.names : group.names.filter(n => n.toLocaleLowerCase("pt-BR").includes(term));
        const more = group.names.length < group.count;
        if (term && !categoryMatch && !names.length && !more) return null;
        return <CatalogBranch key={group.kind} kind={group.kind} count={group.count} names={names} active={selectedId === record.id ? bank.active : ""}
          open={bank.openGroups.includes(group.kind) || Boolean(term)} onExpand={() => onCategory(record, group.kind)}
          more={more} busy={bank.loadingNames.includes(group.kind)} onMore={() => onMore(record, group.kind)}
          onObject={object => onObject(record, object)} />;
      })}
    </List>}
  </ListItem>;
}

function EnvironmentBranch({ environment, rows, filtering, ...rowProps }: RowProps & {
  environment: string; rows: FirebirdConnection[]; filtering: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const showing = filtering || expanded;
  return <ListItem className="connection-branch">
    <Button type="button" variant="ghost" size="sm" data-tree-node="" className="connection-folder" aria-expanded={showing}
      icon={showing ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      onClick={() => setExpanded(!expanded)}>
      <Folder size={16} />{environment}
    </Button>
    {showing && <List className="connection-children">
      {rows.map(record => <ConnectionRow key={record.id} record={record} {...rowProps} />)}
    </List>}
  </ListItem>;
}

export function ConnectionGroup({ title, rows, filtering, action, ...rowProps }: RowProps & {
  title: string; rows: FirebirdConnection[]; filtering: boolean; action?: import("react").ReactNode;
}) {
  const groups = new Map<string, FirebirdConnection[]>();
  for (const item of rows) {
    if (!groups.has(item.environment)) groups.set(item.environment, []);
    groups.get(item.environment)!.push(item);
  }
  return <Section className="connection-scope" aria-label={title}>
    <Box className="connection-group-heading"><Box className="connection-scope-name">
      {action ? <Layers3 size={21} /> : <Share2 size={21} />}<Heading level={3} className="connection-subheading">{title}</Heading>
    </Box>{action}</Box>
    {rows.length === 0 ? <Text className="field-help">{filtering ? "Nenhum resultado." : "Nenhuma conexão."}</Text>
      : <List className="connection-tree-list">
        {(groups.get("") ?? []).map(record => <ConnectionRow key={record.id} record={record} {...rowProps} />)}
        {[...groups.keys()].filter(Boolean).sort((a,b) => a.localeCompare(b, "pt-BR")).map(environment =>
          <EnvironmentBranch key={environment} environment={environment} rows={groups.get(environment)!}
            filtering={filtering} {...rowProps} />)}
      </List>}
  </Section>;
}
