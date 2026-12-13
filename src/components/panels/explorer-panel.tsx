"use client";

import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { testFirebirdConnectionAction } from "@/actions/firebird-connections";
import type { ExplorerOptions } from "@/lib/explorer-settings";
import { firebirdCategories, type FirebirdObjectDetail, type FirebirdObjectKind, type FirebirdObjectRef } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdExplorerState, FirebirdLogin } from "@/lib/firebird-connections";
import { AddDialogButton, Button, Input, useNotice } from "@/components/ui/controls";
import { Layers3, LoaderCircle, Search } from "@/components/ui/catalog-icons";
import { Database } from "@/components/ui/icons";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import { CatalogDirectory } from "./catalog-directory";
import { CatalogHeader } from "./catalog-tabs";
import { CatalogDocuments } from "./catalog-documents";
import { catalogLabels, catalogPanelId, opensCatalog } from "./catalog-views";
import { ConnectionDetails } from "./connection-details";
import { ConnectionDialog, CredentialsDialog, RemoveConnectionDialog, TestConnectionDialog } from "./connection-dialogs";
import { ConnectionGroup, matchesRecord, type ConnectionOperation } from "./connection-tree";
import { DatabaseOverview } from "./database-overview";
import { ProcedureEditor } from "./procedure-editor";
import { recordKey, useCatalogWorkspace } from "./use-catalog-workspace";
import { useOperation } from "./use-operation";
import "./explorer.css";
import "./explorer-register.css";
import "./explorer-filter.css";
import "./explorer-tabs-appearance.css";
import "./explorer-bank-appearance.css";
import "./explorer-tree-appearance.css";
import "./explorer-menu-appearance.css";

type ExplorerProps = { state: FirebirdExplorerState; options: ExplorerOptions; administrator: boolean; ownerId: string; desktop?: boolean };
type OpenDialog = { command: "create" } | { command: "edit" | "credentials" | "remove" | "test" | "connect" | "procedure"; record: FirebirdConnection };

function moveTreeFocus(event: KeyboardEvent<HTMLElement>) {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || !target.hasAttribute("data-tree-node")) return;
  if (event.defaultPrevented) return;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const expanded = target.getAttribute("aria-expanded");
    if (expanded === (event.key === "ArrowLeft" ? "true" : "false")) {
      event.preventDefault(); target.click();
    }
    return;
  }
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-tree-node]:enabled"));
  const current = buttons.indexOf(target);
  if (current < 0) return;
  const next = event.key === "ArrowDown" ? Math.min(current+1,buttons.length-1) :
    event.key === "ArrowUp" ? Math.max(0,current-1) : event.key === "Home" ? 0 : event.key === "End" ? buttons.length-1 : -1;
  if (next >= 0) { event.preventDefault(); buttons[next].focus(); }
}

export function ExplorerPanel({ state, options, administrator, ownerId, desktop }: ExplorerProps) {
  const router = useRouter();
  const catalog = useCatalogWorkspace(state.connections, () => router.refresh());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const detailsToggle = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [testRecordId, setTestRecordId] = useState<string | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const { busy: testing, run } = useOperation();
  const notice = useNotice();
  const selected = state.connections.find(r => r.id === selectedId) ?? state.connections[0];
  const selectedBank = selected && catalog.get(selected);
  const opened = state.connections.filter(record => catalog.get(record).status === "ready");
  const term = query.trim().toLocaleLowerCase("pt-BR");
  const matches = state.connections.filter(record => matchesRecord(record, term) || catalog.get(record).catalog?.groups.some(group =>
    group.count > group.names.length || firebirdCategories[group.kind].toLocaleLowerCase("pt-BR").includes(term)
      || group.names.some(n => n.toLocaleLowerCase("pt-BR").includes(term))));

  const focusMetadataSearch = useEffectEvent(() => {
    if (!selected) return;
    activate(selected, "search");
    requestAnimationFrame(() => {
      const input = document.getElementById(catalogPanelId)?.querySelector<HTMLInputElement>('.metadata-search input[type="search"]');
      input?.focus({ preventScroll: true });
      input?.select();
    });
  });
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (!dialog && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey &&
          event.code === "KeyF" && !event.repeat && !event.isComposing && !event.defaultPrevented &&
          !document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        event.preventDefault();
        focusMetadataSearch();
        return;
      }
      if (!dialog && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" &&
          !document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        event.preventDefault(); filterRef.current?.focus(); filterRef.current?.select();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [dialog]);

  function saved(record: FirebirdConnection) {
    if (dialog && dialog.command !== "create") catalog.forget(dialog.record);
    setDialog(null); setQuery(""); setSelectedId(record.id); router.refresh();
  }
  function test(record: FirebirdConnection, temporary?: FirebirdLogin) {
    void run(() => {
      setTestRecordId(record.id);
      return testFirebirdConnectionAction(record.id, record.revision, temporary);
    }, () => {
      notice.success(`Conexão “${record.name}” testada com sucesso.`);
      if (temporary) setDialog(null);
    });
  }
  function load(record: FirebirdConnection) {
    if (catalog.get(record).status === "loading") return;
    if (catalog.login(record) || (record.username && record.hasPassword)) void catalog.load(record);
    else setDialog({ command:"connect", record });
  }
  function expand(record: FirebirdConnection) {
    const bank = catalog.get(record);
    if (bank.expanded || bank.catalog) {
      catalog.update(recordKey(record), s => ({ ...s, expanded: !s.expanded }));
    } else load(record);
  }
  function activate(record: FirebirdConnection, tab: string) {
    setSelectedId(record.id);
    catalog.activate(record, tab);
    if (opensCatalog(tab) && !catalog.get(record).catalog) load(record);
  }
  function setDetailsVisible(visible: boolean) {
    setDetailsOpen(visible);
    requestAnimationFrame(() => {
      // Outside Overview the selected bank's menu is the way back to the panel.
      const filter = filterRef.current;
      const target = detailsToggle.current ?? filter?.closest(".connection-sidebar")
        ?.querySelector<HTMLButtonElement>('.connection-row[data-selected="true"] [aria-haspopup="menu"]') ?? filter;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    });
  }
  function category(record: FirebirdConnection, kind: FirebirdObjectKind) {
    catalog.update(recordKey(record), s => ({...s,
      openGroups: s.openGroups.includes(kind) ? s.openGroups.filter(k => k !== kind) : [...s.openGroups, kind],
    }));
  }
  function browseKind(record: FirebirdConnection, kind: FirebirdObjectKind) {
    catalog.update(recordKey(record), s => ({...s, category:kind, expanded:true,
      openGroups: s.openGroups.includes(kind) ? s.openGroups : [...s.openGroups, kind],
    }));
    activate(record, "objects");
  }
  function openObject(record: FirebirdConnection, object: FirebirdObjectRef, initialDetail?: FirebirdObjectDetail) {
    setSelectedId(record.id); catalog.open(record, object, initialDetail);
  }
  function focusActiveTab() {
    requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>('.catalog-tabs [role="tab"][aria-selected="true"]')?.focus({preventScroll:true});
    });
  }
  function openFromPanel(record: FirebirdConnection, object: FirebirdObjectRef, initialDetail?: FirebirdObjectDetail) {
    openObject(record, object, initialDetail);
    focusActiveTab();
  }
  function authorizationFailed(denied?: FirebirdConnection) {
    if (denied) catalog.forget(denied);
    router.refresh();
  }
  function openDatabaseTool(record: FirebirdConnection, tool: "compare" | "monitor") {
    if (!catalog.get(record).catalog) return;
    activate(record, tool);
    focusActiveTab();
  }
  function extract(record: FirebirdConnection, seed?: FirebirdObjectRef) {
    catalog.extract(record, seed);
    if (!catalog.get(record).catalog) load(record);
  }
  function action(record: FirebirdConnection, command: ConnectionOperation) {
    setSelectedId(record.id);
    if (command === "refresh") { load(record); return; }
    if (command === "metadata") { extract(record); return; }
    if (command === "compare" || command === "monitor") { openDatabaseTool(record, command); return; }
    if (command === "sql" || command === "search") { activate(record, command); return; }
    if (command === "details") { setDetailsVisible(true); return; }
    if (command === "disconnect") { catalog.forget(record); return; }
    if (command === "test" && record.username && record.hasPassword) { test(record); return; }
    setDialog({ command, record });
  }

  const groupProps = { selectedId: selected?.id, menuId, detailsOpen, testingId: testing ? testRecordId : null,
    onMenu: setMenuId, onSelect: setSelectedId, filtering: Boolean(term), filter:term, onAction:action,
    get:catalog.get, onExpand:expand, onCategory:category, onObject:openObject, onMore:catalog.loadNames,
  };
  const selectedTab = selectedBank?.active;
  const register = <AddDialogButton label="Registrar banco" className="explorer-register"
    open={dialog?.command === "create"} onOpen={() => setDialog({command:"create"})} />;
  return <>
    <Box className="connection-explorer" data-testid="explorer-workspace">
      <Box as="aside" className="connection-sidebar" aria-label="Explorador de conexões" data-testid="connection-tree">
        <Box className="explorer-sidebar-top">
          <Box className="explorer-sidebar-heading"><Layers3 size={26} className="catalog-day-symbol" aria-hidden="true" />
            <Database size={26} className="catalog-night-symbol" aria-hidden="true" /><Box><Heading>Explorador de bancos</Heading>
            <Text className="explorer-sidebar-description">Gerencie conexões, bancos e objetos</Text></Box></Box>
          <Input ref={filterRef} className="catalog-filter" aria-label="Filtrar conexões e objetos" placeholder="Filtrar conexões e objetos"
            type="search" autoComplete="off" value={query} startIcon={<Search size={20} />}
            endIcon={<Box as="kbd" className="catalog-key">Ctrl K</Box>}
            onChange={event => setQuery(event.currentTarget.value)} />
        </Box>
        <Box className="catalog-tree-scroll" onKeyDown={moveTreeFocus}>
          <ConnectionGroup title="Minhas conexões" rows={matches.filter(record => record.scope === "personal")} action={register} {...groupProps} />
          {!desktop && <ConnectionGroup title={administrator ? "Conexões compartilhadas" : "Compartilhadas comigo"}
            rows={matches.filter(record => record.scope === "shared")} {...groupProps} />}
        </Box>
        {selected && detailsOpen && <ConnectionDetails record={selected} catalog={selectedBank?.catalog ?? null}
          client={options.clients.find(c => c.key === selected.clientKey)?.name}
          toggleRef={detailsToggle} onClose={() => setDetailsVisible(false)} />}
      </Box>
      <Box className="catalog-workarea" aria-label="Área de trabalho" data-testid="catalog-workarea">
        {selected && selectedBank ? <>
          <CatalogHeader record={selected} bank={selectedBank} administrator={administrator}
            onActivate={tab => tab === "monitor" ? openDatabaseTool(selected,tab) : activate(selected,tab)}
            onClose={key => catalog.close(selected,key)} />
          {selectedTab === "overview" && <Section role="tabpanel" aria-label={catalogLabels.overview} id={catalogPanelId}>
            <DatabaseOverview record={selected} options={options} catalog={selectedBank.catalog}
              onOpenObject={object => openObject(selected,object)} onOpenCategory={kind => browseKind(selected,kind)}
              onBrowseObjects={() => activate(selected,"objects")} onOpenSql={() => activate(selected,"sql")}
              onSearch={() => activate(selected,"search")}
              onCreateProcedure={() => setDialog({ command: "procedure", record: selected })}
              onCompare={() => openDatabaseTool(selected,"compare")}
              onExtract={item => extract(selected,item)} onRefresh={() => load(selected)}
              detailsToggleRef={detailsToggle} onShowDetails={detailsOpen ? undefined : () => setDetailsVisible(true)}
              onDisconnect={selectedBank.catalog ? () => catalog.forget(selected) : undefined} />
          </Section>}
          {selectedTab && opensCatalog(selectedTab) && !selectedBank.catalog && <Section role="tabpanel"
            id={catalogPanelId} aria-label={catalogLabels[selectedTab]} className="catalog-placeholder">
            <Database size={30} /><Heading level={3}>Catálogo do banco</Heading>
            <Button type="button" size="sm" variant="outline" icon={selectedBank.status === "loading" ? <LoaderCircle size={15} className="cm-button__spinner" /> : undefined}
              disabled={selectedBank.status === "loading"} onClick={() => load(selected)}>
              {selectedBank.status === "loading" ? "Carregando objetos…" : "Abrir catálogo"}</Button>
          </Section>}
          {selectedTab === "objects" && selectedBank.catalog && <Section role="tabpanel" id={catalogPanelId} aria-label={catalogLabels.objects}>
            <CatalogDirectory key={recordKey(selected)} catalog={selectedBank.catalog} kind={selectedBank.category}
              loadingNames={selectedBank.loadingNames} onMore={kind => void catalog.loadNames(selected,kind)}
              onOpen={o => openObject(selected,o)} onKind={kind => catalog.update(recordKey(selected), s => ({ ...s, category: kind }))} />
          </Section>}
          {state.connections.map(record => <CatalogDocuments key={recordKey(record)} record={record} bank={catalog.get(record)}
            selected={record.id === selected.id} ownerId={ownerId} opened={opened} login={catalog.login}
            onAuthorizationFailure={authorizationFailed}
            onOpen={(target, detail) => openFromPanel(record, target, detail)}
            onExtract={object => extract(record, object)}
            onStructureChange={(key, dropped) => {
              if (dropped) catalog.close(record, key);
              void catalog.load(record);
            }} />)}
        </> : <Section className="catalog-empty">
          <Box className="catalog-hero-icon"><Database size={35} /></Box>
          <Heading level={2}>Nenhum banco registrado</Heading><Text>Use Registrar banco para adicionar a primeira conexão.</Text>
        </Section>}
      </Box>
    </Box>
    {dialog?.command === "procedure" && selected && selectedBank?.catalog &&
      recordKey(dialog.record) === recordKey(selected) && <ProcedureEditor operation="create" name="" catalog={selectedBank.catalog}
        ctx={{id:selected.id,revision:selected.revision,ownerId,temporary:catalog.login(selected)}}
        connection={selected.name} close={() => setDialog(null)}
        onAuthorizationFailure={() => { setDialog(null); authorizationFailed(selected); }}
        onChanged={name => {
          setDialog(null);
          openFromPanel(selected, {kind:"procedure", name});
          void catalog.load(selected);
        }} />}
    {dialog && (dialog.command === "create" || dialog.command === "edit") && <ConnectionDialog
      key={dialog.command === "edit" ? dialog.record.id : "create"} record={dialog.command === "edit" ? dialog.record : undefined}
      administrator={administrator} desktop={desktop} users={state.users} options={options} onClose={() => setDialog(null)} onSaved={saved} />}
    {dialog?.command === "credentials" && <CredentialsDialog record={dialog.record} onClose={() => setDialog(null)} onSaved={saved} />}
    {dialog?.command === "test" && <TestConnectionDialog record={dialog.record} busy={testing} onClose={() => setDialog(null)}
      onTest={credentials => test(dialog.record,credentials)} />}
    {dialog?.command === "connect" && <TestConnectionDialog catalog record={dialog.record} busy={catalog.get(dialog.record).status === "loading"}
      onClose={() => setDialog(null)} onTest={credentials => { void catalog.load(dialog.record,credentials).then(ok => {if (ok) setDialog(null);}); }} />}
    {dialog?.command === "remove" && <RemoveConnectionDialog record={dialog.record} onClose={() => setDialog(null)}
      onRemoved={() => {catalog.forget(dialog.record); setDialog(null); router.refresh();}} />}
  </>;
}
