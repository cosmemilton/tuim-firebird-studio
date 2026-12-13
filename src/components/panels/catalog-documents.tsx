import type { ReactNode } from "react";
import type { FirebirdObjectDetail, FirebirdObjectRef } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { Box, Section } from "@/components/ui/primitives";
import { CatalogSqlPanel } from "./catalog-sql-panel";
import { MetadataPanel } from "./metadata-panel";
import { MetadataSearch } from "./metadata-search";
import { StructureCompare } from "./structure-compare";
import { DatabaseMonitor } from "./database-monitor";
import { ObjectWorkspace } from "./object-workspace";
import { catalogLabels, catalogPanelId, type CatalogView } from "./catalog-views";
import { objectKey, type BankWorkspace } from "./use-catalog-workspace";

type CatalogDocumentsProps = {
  record: FirebirdConnection;
  bank: BankWorkspace;
  ownerId: string;
  selected: boolean;
  opened: FirebirdConnection[];
  login: (record: FirebirdConnection) => FirebirdLogin | undefined;
  onAuthorizationFailure: (denied?: FirebirdConnection) => void;
  onOpen: (object: FirebirdObjectRef, detail?: FirebirdObjectDetail) => void;
  onExtract: (object: FirebirdObjectRef) => void;
  onStructureChange: (key: string, dropped: boolean) => void;
};

export function CatalogDocuments({ record, bank, ownerId, selected, opened, login,
  onAuthorizationFailure, onOpen, onExtract, onStructureChange }: CatalogDocumentsProps) {
  const { catalog, extraction } = bank;
  if (!catalog) return null;

  const connection = { record, temporary: login(record), onAuthorizationFailure: () => onAuthorizationFailure(record) };
  function isOpen(target: FirebirdObjectRef) {
    const key = objectKey(target);
    return bank.tabs.some(tab => objectKey(tab) === key);
  }

  // Keep drafts mounted across switches. Only the selected connection's current
  // document owns the tabpanel ID and may run active-only work.
  function renderTab(tab: CatalogView | FirebirdObjectRef, render: (active: boolean) => ReactNode) {
    const key = typeof tab === "string" ? tab : objectKey(tab);
    const label = typeof tab === "string" ? catalogLabels[tab] : tab.name;
    const current = bank.active === key;
    const active = selected && current;
    return <Section key={key} className="catalog-workspace-view" role="tabpanel" aria-label={label}
      hidden={!current} id={active ? catalogPanelId : undefined}>
      {render(active)}
    </Section>;
  }

  return <Box className="catalog-documents" hidden={!selected}>
    {bank.sqlOpened && renderTab("sql", active =>
      <CatalogSqlPanel key={ownerId} {...connection} ownerId={ownerId} catalog={catalog} active={active} />)}
    {bank.searchOpened && renderTab("search", active =>
      <MetadataSearch {...connection} active={active} onOpen={onOpen} />)}
    {bank.monitorOpened && renderTab("monitor", active =>
      <DatabaseMonitor {...connection} ownerId={ownerId} active={active} />)}
    {bank.compareOpened && renderTab("compare", active =>
      <StructureCompare key={ownerId} ownerId={ownerId} records={opened} login={login}
        active={active} onAuthorizationFailure={onAuthorizationFailure} />)}
    {extraction && renderTab("metadata", active =>
      <MetadataPanel key={ownerId} {...connection} ownerId={ownerId} catalog={catalog} request={extraction} active={active} />)}
    {bank.tabs.map(({ initialDetail, ...object }) => renderTab(object, active =>
      <ObjectWorkspace {...connection} ownerId={ownerId} catalog={catalog} active={active} object={object}
        initialDetail={initialDetail} isOpen={isOpen} onOpen={onOpen} onExtract={() => onExtract(object)}
        onStructureChange={dropped => onStructureChange(objectKey(object), dropped)} />))}
  </Box>;
}
