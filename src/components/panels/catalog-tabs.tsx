"use client";

import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/controls";
import { Activity, CatalogIcon, CodeXml, Database, FileCode2, GitCompareArrows, House, Layers3, Search, X, ChevronRight, LoaderCircle } from "@/components/ui/catalog-icons";
import { Box, Heading, Inline } from "@/components/ui/primitives";
import type { FirebirdConnection } from "@/lib/firebird-connections";
import { catalogLabels, catalogPanelId, type CatalogView } from "./catalog-views";
import { objectKey, type BankWorkspace } from "./use-catalog-workspace";

type CatalogHeaderProps = {record: FirebirdConnection; bank: BankWorkspace; administrator: boolean; onActivate:(key:string)=>void; onClose:(key:string)=>void};
const statusLabels: Record<BankWorkspace["status"], string> = {
  idle: "Cadastro de conexão",
  loading: "Carregando catálogo…",
  ready: "Catálogo carregado",
  error: "Catálogo indisponível",
};

type TabEntry = { key: string; name: string; icon: ReactNode; closable?: boolean; kind?: "object" };
function catalogTab(key: CatalogView, icon: ReactNode, closable = false): TabEntry {
  return { key, name: catalogLabels[key], icon, closable };
}

export function CatalogHeader({ record, bank, administrator, onActivate, onClose }: CatalogHeaderProps) {
  const firstTab = useRef<HTMLButtonElement | null>(null);
  function tabList() { return firstTab.current?.closest('[role="tablist"]'); }
  const prefix = useId();
  const active = bank.active;
  const group = record.scope === "personal" ? "Minhas conexões" : administrator ? "Conexões compartilhadas" : "Compartilhadas comigo";
  const entries: TabEntry[] = [
    catalogTab("overview", <House size={20} />),
    catalogTab("objects", <Layers3 size={20} />),
    catalogTab("sql", <CodeXml size={20} />),
  ];
  if (bank.searchOpened) entries.push(catalogTab("search", <Search size={18} />, true));
  if (bank.extraction) entries.push(catalogTab("metadata", <FileCode2 size={18} />, true));
  if (bank.compareOpened) entries.push(catalogTab("compare", <GitCompareArrows size={18} />, true));
  if (bank.monitorOpened) entries.push(catalogTab("monitor", <Activity size={18} />, true));
  for (const object of bank.tabs) {
    entries.push({ key: objectKey(object), name: object.name, icon: <CatalogIcon kind={object.kind} size={17} />, kind: "object", closable: true });
  }
  useLayoutEffect(() => {
    const strip = tabList();
    const current = strip?.querySelector<HTMLElement>('[data-current="true"]');
    if (!strip || !current) return;
    // Reveal the label and its close button without scrolling the whole workspace.
    const reveal = () => {
      const bounds = strip.getBoundingClientRect();
      const tab = current.getBoundingClientRect();
      if (tab.left < bounds.left || tab.width > bounds.width) strip.scrollLeft += tab.left - bounds.left - 4;
      else if (tab.right > bounds.right) strip.scrollLeft += tab.right - bounds.right + 4;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(current);
    return () => observer.disconnect();
  }, [active, record.id, entries.length]);
  function closeTab(key: string) {
    onClose(key);
    requestAnimationFrame(() => tabList()?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
  }
  function move(event: KeyboardEvent<HTMLElement>, key: string) {
    const tabs = Array.from(tabList()?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const i = entries.findIndex(entry => entry.key === key);
    if (event.key === "Delete" && entries[i]?.closable) {
      event.preventDefault();
      closeTab(key);
      return;
    }
    const next = event.key === "ArrowRight" ? (i + 1) % tabs.length :
      event.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length :
      event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); tabs[next]?.focus({preventScroll:true}); onActivate(entries[next].key);
    tabs[next]?.scrollIntoView({ block:"nearest", inline:"nearest" });
  }
  return <Box className="catalog-header" data-testid="connection-toolbar">
    <Box as="nav" className="catalog-breadcrumb" aria-label="Localização no explorador">
      <House className="catalog-home" size={16} aria-hidden="true" /><ChevronRight className="catalog-home" size={13} aria-hidden="true" /><Inline>{group}</Inline>{record.environment && <><ChevronRight size={13} aria-hidden="true" /><Inline>{record.environment}</Inline></>}
      <ChevronRight size={13} aria-hidden="true" /><Box as="strong" aria-current="page">{record.name}</Box>
    </Box>
    <Box className="catalog-heading">
      <Box className="catalog-hero-icon"><Database size={36} strokeWidth={1.65} /></Box>
      <Box className="catalog-heading-text"><Heading level={2}>{record.name}</Heading>
        <Box className="catalog-status" role="status" data-state={bank.status} data-ready={bank.status === "ready"}>
          {bank.status === "loading" ? <LoaderCircle size={13} className="cm-button__spinner" /> : <Box as="span" className="catalog-marker" />}
          {statusLabels[bank.status]}
        </Box>
      </Box>
      {bank.catalog && !bank.monitorOpened && <Button type="button" size="sm" variant="outline"
        className="catalog-monitor-trigger" aria-label={catalogLabels.monitor} title={catalogLabels.monitor} icon={<Activity size={17} />}
        disabled={bank.status !== "ready"} onClick={() => onActivate("monitor")}>
        <Box as="span" className="catalog-monitor-label">{catalogLabels.monitor}</Box>
      </Button>}
    </Box>
    <Box className="catalog-tabs" role="tablist" aria-label="Objetos abertos">
      {entries.map((entry, index) => <Box key={entry.key} className="catalog-tab-group" data-tab-kind={entry.kind ?? entry.key} data-current={entry.key === active}>
        <Button ref={index === 0 ? firstTab : undefined} id={prefix + index} role="tab" type="button" size="sm" variant="ghost" aria-label={entry.name}
          aria-selected={entry.key === active} tabIndex={entry.key === active ? 0 : -1}
          aria-controls={entry.key === active ? catalogPanelId : undefined}
          icon={entry.icon} onClick={() => onActivate(entry.key)} onKeyDown={event => move(event,entry.key)}>{entry.name}</Button>
        {entry.closable && <Button type="button" className="catalog-close" iconOnly variant="ghost" size="sm" icon={<X size={13} />}
          aria-label={"Fechar aba " + entry.name} title={"Fechar " + entry.name}
          onClick={() => closeTab(entry.key)} />}
      </Box>)}
    </Box>
  </Box>;
}
