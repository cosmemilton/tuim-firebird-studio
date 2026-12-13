"use client";

import { useState, type Ref } from "react";
import type { ExplorerOptions } from "@/lib/explorer-settings";
import { firebirdCategories, type FirebirdCatalog, type FirebirdObjectKind, type FirebirdObjectRef } from "@/lib/firebird-catalog";
import type { FirebirdConnection } from "@/lib/firebird-connections";
import { ArrowRight, CatalogIcon, CodeXml, Database, FileCode2, GitCompareArrows, Layers3, Link2, PlugZap, RefreshCw, Search, Share2, ShieldCheck, SquareTerminal, Unplug, UserRound } from "@/components/ui/catalog-icons";
import { LockKeyhole } from "@/components/ui/icons";
import { Button } from "@/components/ui/controls";
import { Box, Heading, Inline, Section, Text } from "@/components/ui/primitives";
import { objectTypeLabel } from "./catalog-presentation";
import { ConnectionDetailValue } from "./connection-detail-value";
import "./object-workspace.css";

export type OverviewProps = {
  record: FirebirdConnection;
  options: ExplorerOptions;
  catalog: FirebirdCatalog | null;
  onOpenObject: (object: FirebirdObjectRef) => void;
  onOpenCategory: (kind: FirebirdObjectKind) => void;
  onRefresh: () => void;
  onOpenSql?: () => void;
  onSearch?: () => void;
  onCreateProcedure?: () => void;
  onCompare?: () => void;
  onExtract?: (item?: FirebirdObjectRef) => void;
  onShowDetails?: () => void;
  detailsToggleRef?: Ref<HTMLButtonElement>;
  onDisconnect?: () => void;
  onBrowseObjects?: () => void;
};

function RegistrationFacts({ record }: Pick<OverviewProps, "record">) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const shared = record.scope === "shared";
  const scope = shared ? "Registro compartilhado" : "Registro pessoal";
  const alias = !/[/\\:]/.test(record.database);
  const facts = [
    { label: "Acesso", value: scope, icon: ShieldCheck },
    { label: "Ambiente", value: record.environment || "Sem ambiente", icon: Layers3, darkIcon: Database },
    { label: shared ? "Disponibilizado por" : "Proprietário", value: shared ? "Administrator" : "Você", icon: UserRound },
    { label: alias ? "Alias do banco" : "Caminho do banco", value: record.database, icon: Link2, darkIcon: CodeXml },
  ];
  return <Section aria-label="Dados do registro" className="fb-registration-facts" data-testid="registration-facts">
    <Box className="fb-registration-title">{shared ? <Share2 size={26} aria-hidden="true" /> : <ShieldCheck size={25} aria-hidden="true" />}<Heading level={2}>{scope}</Heading></Box>
    <Box as="dl" className="fb-fact-list" tabIndex={-1}>{facts.map(({label, value, icon: Icon, darkIcon: DarkIcon}, index) =>
      <Box key={label} className="fb-fact">
        <Box as="dt"><Box as="span" className="fb-fact-symbol"><Icon size={31} strokeWidth={1.7} aria-hidden="true" />
          {DarkIcon && <DarkIcon size={27} strokeWidth={1.6} aria-hidden="true" />}</Box>{label}</Box>
        <Box as="dd"><ConnectionDetailValue value={value} activeId={activeId} setActiveId={setActiveId} />
          {shared && index === 2 && <Box as="span" className="fb-fact-help">
          <LockKeyhole size={15} aria-hidden="true" />Acesso com suas credenciais do Firebird</Box>}</Box>
      </Box>)}</Box>
  </Section>;
}

function OverviewActions({ catalog, onRefresh, onOpenSql, onSearch, onExtract, onCreateProcedure, onShowDetails, detailsToggleRef, onDisconnect }: Pick<OverviewProps,
  "catalog" | "onRefresh" | "onOpenSql" | "onSearch" | "onExtract" | "onCreateProcedure" | "onShowDetails" | "detailsToggleRef" | "onDisconnect">) {
  const actions = [
    { label: "Abrir editor SQL", icon: SquareTerminal, action: onOpenSql },
    { label: "Buscar em metadados", icon: Search, action: onSearch },
    { label: "Criar procedure", icon: CodeXml, action: catalog ? onCreateProcedure : undefined },
    { label: "Extrair metadados", icon: FileCode2, action: onExtract ? () => onExtract() : undefined },
    { label: catalog ? "Atualizar objetos" : "Carregar objetos", icon: catalog ? RefreshCw : PlugZap, action: onRefresh },
    { label: "Ver detalhes da conexão", icon: Database, action: onShowDetails, ref: detailsToggleRef },
    { label: "Desconectar", icon: Unplug, action: catalog ? onDisconnect : undefined },
  ];
  return <Section className="fb-overview-actions" aria-label="Ações do banco">
    <Heading level={2}>Ações do banco</Heading>
    {actions.map(({ label, icon: Icon, action, ref }) => action && <Button ref={ref} key={label} type="button"
      variant="ghost" icon={<Icon size={20} strokeWidth={1.7} />} onClick={action}>{label}</Button>)}
  </Section>;
}

const summaries: FirebirdObjectKind[] = ["table", "view", "procedure"];

function ObjectIndex({ catalog, onOpenObject, onOpenCategory, onBrowseObjects, onRefresh, onExtract, onCompare }: Pick<OverviewProps,
  "catalog" | "onOpenObject" | "onOpenCategory" | "onBrowseObjects" | "onRefresh" | "onExtract" | "onCompare">) {
  const count = catalog?.groups.reduce((total, group) => total + group.count, 0);
  const firstObjects = catalog?.groups.flatMap(group => group.names.slice(0, 5).map(name => ({ kind: group.kind, name }))).slice(0, 5) ?? [];
  const countText = count === undefined ? "" : count + (count === 1 ? " objeto" : " objetos");
  return <Section className="fb-object-index" aria-label="Objetos do banco">
    <Box className="fb-index-header">
      <Layers3 size={31} strokeWidth={1.7} aria-hidden="true" />
      <Box><Heading level={2}>Objetos do banco</Heading>{countText && <Text className="fb-index-count">{countText}</Text>}</Box>
      {catalog && onCompare && <Button type="button" size="sm" variant="ghost" className="fb-index-visit fb-index-compare"
        aria-label="Comparar estrutura" title="Comparar estrutura" icon={<GitCompareArrows size={16} />} onClick={onCompare}>
        <Box as="span" className="fb-compare-label">Comparar estrutura</Box>
      </Button>}
      {catalog && onBrowseObjects && <Button type="button" size="sm" variant="ghost" className="fb-index-visit"
        onClick={onBrowseObjects}>Ver todos os objetos <ArrowRight size={15} /></Button>}
    </Box>
    {catalog ? <>
      <Box className="fb-category-tiles">{summaries.map(kind => {
        const group = catalog.groups.find(item => item.kind === kind);
        if (!group) return null;
        return <Button type="button" key={kind} size="sm" variant="ghost" className="fb-category-tile"
          aria-label={`Ver ${firebirdCategories[kind]} (${group.count})`} onClick={() => onOpenCategory(kind)}>
          <CatalogIcon kind={kind} size={28} /><Box as="span" className="fb-tile-copy">
            <Inline>{firebirdCategories[kind]}</Inline><Inline>{group.count} {group.count === 1 ? "objeto" : "objetos"}</Inline></Box>
          <Box as="span" className="fb-tile-arrow"><ArrowRight size={15} /></Box>
        </Button>;
      })}</Box>
      {firstObjects.length ? <Box className="fb-index-table-wrap" role="region" aria-label="Prévia dos objetos do banco" tabIndex={0}>
        <Box as="table" className="fb-index-table" aria-label="Objetos do banco">
          <Box as="thead"><Box as="tr"><Box as="th" scope="col">Nome</Box><Box as="th" scope="col">Tipo</Box>{onExtract && <Box as="th" scope="col">Metadados</Box>}</Box></Box>
          <Box as="tbody">{firstObjects.map(object =>
            <Box as="tr" key={JSON.stringify([object.kind, object.name])}>
              <Box as="td"><Button type="button" size="sm" variant="ghost" className="fb-object-jump"
                aria-label={`Abrir ${objectTypeLabel(object.kind)} ${object.name}`} icon={<CatalogIcon kind={object.kind} />}
                onClick={() => onOpenObject(object)}>{object.name}</Button></Box>
              <Box as="td">{objectTypeLabel(object.kind)}</Box>
              {onExtract && <Box as="td"><Button type="button" size="sm" variant="ghost" className="fb-extract-action"
                icon={<FileCode2 size={14} />} aria-label={"Extrair DDL de " + object.name} onClick={() => onExtract(object)}>DDL</Button></Box>}
            </Box>)}</Box>
        </Box>
      </Box> : <Text className="object-state">Nenhum objeto encontrado nesta conexão.</Text>}
    </> : <Box className="fb-index-empty"><Database size={28} aria-hidden="true" />
      <Text>Carregue o catálogo para explorar os objetos deste banco.</Text>
      <Button type="button" size="sm" variant="outline" onClick={onRefresh} icon={<PlugZap size={16} />}>Carregar catálogo</Button>
    </Box>}
  </Section>;
}

export function DatabaseOverview(props: OverviewProps) {
  return <Box className="fb-overview obj-surface" data-testid="database-overview">
    <RegistrationFacts key={props.record.id} record={props.record} />
    <Box className="fb-overview-columns">
      <OverviewActions {...props} />
      <ObjectIndex {...props} />
    </Box>
  </Box>;
}
