"use client";

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { checkFirebirdResultAccessAction, getFirebirdObjectAction, getFirebirdRowsAction } from "@/actions/firebird-catalog";
import type { ActionFailure, ActionResult } from "@/lib/action-result";
import { catalogPresence, type FirebirdCatalog, type FirebirdGrid, type FirebirdObjectDetail, type FirebirdObjectRef, type FirebirdObjectSection } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { CatalogIcon, Copy, LoaderCircle, RefreshCw } from "@/components/ui/catalog-icons";
import { FileCode2, Printer } from "@/components/ui/object-icons";
import { Button, useNotice } from "@/components/ui/controls";
import { FolderTabs } from "@/components/ui/folder-tabs";
import { Box, Heading, Inline, Section, Text } from "@/components/ui/primitives";
import { CatalogGrid, objectTypeLabel, type DependencyNavigation } from "./catalog-presentation";
import { ObjectData, useObjectPrint } from "./object-data";
import type { ExportContext } from "./grid-export";
import { RelationBrowser } from "./relation-browser";
import type { TableEditTarget } from "./row-mutation";
import { TableTools } from "./table-tools";
import { SchemaWorkspace } from "./schema-workspace";
import { ViewDefinition } from "./view-definition";
import { ProcedureEditor } from "./procedure-editor";
import "./object-workspace.css";

type ReadState<T> = { status: "loading" | "failed" } | { status: "ready"; value: T };

function useObjectRead<T>(request: () => Promise<ActionResult<T>>, enabled: boolean, onAuthorizationFailure?: () => void, initial?: T) {
  const [state, setState] = useState<ReadState<T>>(() => initial === undefined ? { status: "loading" } : { status: "ready", value: initial });
  const [revision, setRevision] = useState(0);
  const notice = useNotice();
  const reportError = useEffectEvent((error: ActionFailure) => {
    notice.error(error.message + (error.reference ? " Referência " + error.reference + "." : ""));
    if (["UNAUTHENTICATED", "FORBIDDEN", "MFA_REQUIRED", "NOT_FOUND", "CONFLICT"].includes(error.code)) onAuthorizationFailure?.();
  });
  useEffect(() => {
    if (!enabled || (initial !== undefined && revision === 0)) return;
    let current = true;
    setState({ status: "loading" });
    request().then(result => {
      if (!current) return;
      if (result.ok) {
        setState({ status: "ready", value: result.data });
      } else {
        setState({ status: "failed" });
        reportError(result.error);
      }
    }).catch(() => {
      if (!current) return;
      setState({ status: "failed" });
      reportError({ code: "INTERNAL", message: "O console não respondeu. Tente carregar o objeto novamente." });
    });
    return () => { current = false; };
  }, [request, enabled, revision, initial]);
  return { state, refresh: () => {
    setState({ status: "loading" });
    setRevision(value => value + 1);
  } };
}

function ReadStateView({ loading, retry }: {loading: boolean; retry: () => void}) {
  return <Box className="fb-read-state" role="status">
    {loading ? <><LoaderCircle size={19} className="cm-button__spinner" aria-hidden="true" /><Text>Carregando…</Text></>
      : <Button type="button" variant="outline" size="sm" icon={<RefreshCw size={16} />} onClick={retry}>Tentar novamente</Button>}
  </Box>;
}

function SampleRows({ state, name, refresh, fields, exportContext, table }: {
  state: ReadState<FirebirdGrid>; name: string; refresh: () => void; fields?: FirebirdGrid; exportContext: ExportContext;
  table?: TableEditTarget;
}) {
  if (state.status !== "ready") return <ReadStateView loading={state.status === "loading"} retry={refresh} />;
  return <ObjectData grid={state.value} fields={fields} name={name} exportContext={exportContext} table={table} />;
}

export function ObjectSectionContent({ section, objectName, dependencyNavigation }: {
  section: FirebirdObjectSection; objectName: string; dependencyNavigation?: DependencyNavigation;
}) {
  const notice = useNotice();
  async function copySource() {
    if (!section.source) return;
    try {
      await navigator.clipboard.writeText(section.source);
      notice.success("Texto copiado.");
    } catch { notice.error("O navegador não permitiu copiar o texto. Selecione o trecho para copiá-lo."); }
  }
  return <Box className="fb-object-section">
    {section.note && <Text className="fb-object-note">{section.note}</Text>}
    {section.grid && <CatalogGrid grid={section.grid} label={`${section.label} de ${objectName}`} emptyText="Nenhum item nesta seção."
      dependencyNavigation={dependencyNavigation} />}
    {section.grid?.truncated && <Text className="fb-grid-footer">Apenas os primeiros {section.grid.rows.length} itens são exibidos.</Text>}
    {section.source !== undefined && (section.source ? <>
      <Box className="fb-source-tools"><Button type="button" size="sm" variant="ghost" icon={<Copy size={15} />}
        onClick={() => void copySource()}>Copiar texto</Button></Box>
      <Box as="pre" className="fb-object-source" tabIndex={0} aria-label={`${section.label} de ${objectName}`}>
        <Box as="code">{section.source}</Box>
      </Box>
    </> : <Text className="object-state">O catálogo não disponibilizou o texto deste objeto.</Text>)}
  </Box>;
}

type ObjectWorkspaceProps = {
  ownerId: string;
  record: FirebirdConnection; object: FirebirdObjectRef; temporary?: FirebirdLogin; onAuthorizationFailure?: () => void;
  catalog: FirebirdCatalog;
  active: boolean;
  initialDetail?: FirebirdObjectDetail;
  isOpen: (target: FirebirdObjectRef) => boolean;
  onOpen: (target: FirebirdObjectRef, detail?: FirebirdObjectDetail) => void;
  onExtract?: () => void;
  onStructureChange?: (dropped: boolean) => void;
};
const dataTab = "sample-rows";
const relationsTab = "relations";

function ObjectDetailPanel({ record, ownerId, object, temporary, onAuthorizationFailure, onExtract, onStructureChange,
  catalog, active, initialDetail, isOpen, onOpen }: ObjectWorkspaceProps) {
  const { id, revision } = record;
  const { kind, name } = object;
  const panelId = useId();
  const notice = useNotice();
  const { print, sheet } = useObjectPrint();
  const readObject = useCallback(() => getFirebirdObjectAction(id, revision, { kind, name }, temporary), [id, revision, kind, name, temporary]);
  const readRows = useCallback(() => getFirebirdRowsAction(id, revision, { kind, name }, temporary), [id, revision, kind, name, temporary]);
  const [tab, setTab] = useState("");
  const [toolsOpen, setToolsOpen] = useState(false);
  const [definitionOpen, setDefinitionOpen] = useState(false);
  const [dropped, setDropped] = useState(false);
  const [rowsRequested, setRowsRequested] = useState(false);
  const details = useObjectRead(readObject, true, onAuthorizationFailure, initialDetail);
  const sample = useObjectRead(readRows, rowsRequested, onAuthorizationFailure);
  const hasRows = kind === "table" || kind === "view";
  function structureChanged(removed: boolean) {
    setToolsOpen(false);
    if (removed) setDropped(true);
    else {
      details.refresh();
      if (rowsRequested) sample.refresh();
    }
    onStructureChange?.(removed);
  }
  async function verify() {
    try {
      const result = await checkFirebirdResultAccessAction(id, revision, ownerId);
      const panel = document.getElementById(panelId);
      if (!panel || panel.closest("[hidden]")) return false;
      if (result.ok) return true;
      notice.error(result.error.message);
      onAuthorizationFailure?.();
    } catch { notice.error("Não foi possível confirmar o acesso ao objeto."); }
    return false;
  }
  function choose(next: string) {
    if (next === dataTab || next === relationsTab) setRowsRequested(true);
    setTab(next);
  }
  const sections = details.state.status === "ready" ? details.state.value.sections : [];
  const dependencies = sections.find(section => section.key === "dependencies");
  const pending = useRef<symbol | null>(null);
  const [following, setFollowing] = useState(false);
  useLayoutEffect(() => {
    setFollowing(false);
    return () => { pending.current = null; };
  }, [active, tab, dependencies, catalog]);

  async function follow(target: FirebirdObjectRef) {
    if (!active || tab !== "dependencies" || pending.current) return;
    const request = Symbol();
    pending.current = request;
    setFollowing(true);
    try {
      // Reuse an existing tab. For a new one, read once before navigating so a
      // dropped object cannot leave a broken tab or discard the current view.
      if (isOpen(target) && catalogPresence(catalog, target) === "listed") {
        if (await verify() && pending.current === request) onOpen(target);
        return;
      }
      const result = await getFirebirdObjectAction(id, revision, target, temporary);
      if (pending.current !== request) return;
      if (result.ok) {
        onOpen(target, result.data);
      } else {
        notice.error(result.error.message);
        if (["UNAUTHENTICATED","FORBIDDEN","MFA_REQUIRED","NOT_FOUND","CONFLICT"].includes(result.error.code)) {
          onAuthorizationFailure?.();
        } else {
          details.refresh();
        }
      }
    } catch {
      if (pending.current === request) notice.error("Não foi possível abrir a dependência. Tente novamente.");
    } finally {
      if (pending.current === request) { pending.current = null; setFollowing(false); }
    }
  }
  const navigation = dependencies?.targets && {
    targets: dependencies.targets.map(target => target && catalogPresence(catalog, target) !== "missing" ? target : null),
    onOpen: follow,
    busy: following,
  };
  const editorProps = {record, ownerId, temporary, name, onAuthorizationFailure, onChanged:()=>structureChanged(false)};
  const tabs = sections.map(section => {
    const content=<ObjectSectionContent section={section} objectName={name}
      dependencyNavigation={section === dependencies ? navigation : undefined} />;
    return {value:section.key, label:section.label, content: kind==="table" && section.key==="columns"
      ? <SchemaWorkspace {...editorProps} fallback={content}/> : content};
  });
  if (kind==="domain" && sections.length) {
    tabs.push({value:"edit-domain",label:"Editar domínio",content:
      <SchemaWorkspace {...editorProps} domain fallback={<Text>Consulte a definição na primeira aba.</Text>}/>});
  }
  if (hasRows && details.state.status === "ready") {
    const fields = sections.find(section => section.key === "columns")?.grid;
    const table = kind === "table" && details.state.value.tableFields ? {
      record, temporary, fields: details.state.value.tableFields, onChanged: sample.refresh, onAuthorizationFailure,
    } : undefined;
    tabs.splice(1, 0, { value: dataTab, label: "Dados", content: <SampleRows state={sample.state} name={name}
      fields={fields} table={table} refresh={sample.refresh}
      exportContext={{ id, revision, ownerId, catalog, temporary, active: active && tab === dataTab,
        onFailure: failure => { notice.error(failure.message); onAuthorizationFailure?.(); } }} /> });
    const links = details.state.value.relations;
    if (links?.length) tabs.push({
      value: relationsTab, label: "Mestre/detalhe",
      content: tab === relationsTab && sample.state.status !== "ready"
        ? <ReadStateView loading={sample.state.status === "loading"} retry={sample.refresh} />
        : <RelationBrowser links={links} record={record} temporary={temporary}
          master={tab === relationsTab && sample.state.status === "ready" ? sample.state.value : undefined}
          onAuthorizationFailure={onAuthorizationFailure} />,
    });
  }
  const activeTab = tabs.some(item => item.value === tab) ? tab : tabs[0]?.value;
  const activeRead = activeTab === dataTab || activeTab === relationsTab ? sample : details;
  function inspect(event: KeyboardEvent) {
    if (event.key !== "F2" || event.ctrlKey || event.metaKey || event.altKey || !sections.length || toolsOpen ||
        definitionOpen || (event.target instanceof HTMLElement && event.target.closest('[role="dialog"], [role="alertdialog"]'))) return;
    event.preventDefault();
    if (kind === "table") { setToolsOpen(true); return; }
    if (kind === "view" || kind === "procedure") { setDefinitionOpen(true); return; }
    choose(sections[0].key);
    requestAnimationFrame(() => document.getElementById(panelId)?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus());
  }
  async function printStructure() {
    if (!await verify()) return;
    print(objectTypeLabel(kind) + " " + name, sections.map(section => <Box key={section.key}>
      <Heading level={2}>{section.label}</Heading>
      <ObjectSectionContent section={section} objectName={name} />
    </Box>));
  }
  if (dropped) return null;
  return <Section id={panelId} aria-label={`${objectTypeLabel(kind)} ${name}`} className="fb-object-workspace obj-surface"
    data-testid="object-workspace" aria-keyshortcuts="F2" onKeyDown={inspect}>
    <Box className="fb-object-toolbar" data-testid="object-toolbar">
      <Box className="fb-object-heading"><Box className="fb-object-symbol"><CatalogIcon kind={kind} size={27} /></Box>
        <Box><Inline className="fb-object-kind">{objectTypeLabel(kind)}</Inline><Heading level={2}>{name}</Heading></Box>
      </Box>
      <Box className="fb-object-actions">
        {kind === "table" && details.state.status === "ready" && <TableTools ownerId={ownerId} record={record} temporary={temporary}
          primaryKey={details.state.value.tableFields?.filter(field => field.primary).map(field => field.name) ?? []}
          table={name} sections={sections} onChanged={structureChanged} onAuthorizationFailure={onAuthorizationFailure}
          open={toolsOpen} setOpen={setToolsOpen} />}
        {(kind === "view" || kind === "procedure") && details.state.status === "ready" && <Button type="button" size="sm" variant="outline"
          icon={<FileCode2 size={16} />} aria-haspopup="dialog" aria-keyshortcuts="F2" onClick={()=>setDefinitionOpen(true)}>
          {kind === "view" ? "Editar definição" : "Editar procedure"}</Button>}
        {onExtract && <Button type="button" size="sm" variant="outline" icon={<FileCode2 size={16} />}
          onClick={onExtract}>Extrair metadados</Button>}
        <Button type="button" size="sm" variant="outline" shape="square" iconOnly icon={<Printer size={16} />}
          disabled={!sections.length} aria-label="Imprimir estrutura" title="Imprimir estrutura" onClick={() => void printStructure()} />
        <Button type="button" size="sm" variant="outline" disabled={activeRead.state.status === "loading"}
          aria-label={`Atualizar ${name}`} title="Atualizar seção" icon={<RefreshCw size={16} />} onClick={activeRead.refresh}>
          <Inline className="fb-action-label">Atualizar</Inline>
        </Button>
      </Box>
    </Box>
    {details.state.status !== "ready" ? <ReadStateView loading={details.state.status === "loading"} retry={details.refresh} />
      : tabs.length ? <FolderTabs label={`Detalhes de ${name}`} items={tabs} value={activeTab} onValueChange={choose} />
      : <Text className="object-state">O Firebird não retornou detalhes deste objeto.</Text>}
    {active && definitionOpen && kind === "procedure" && <ProcedureEditor operation="alter" name={name} catalog={catalog}
      ctx={{id,revision,ownerId,temporary}} connection={record.name} onAuthorizationFailure={onAuthorizationFailure}
      close={()=>setDefinitionOpen(false)} onChanged={()=>{
        setDefinitionOpen(false);
        setTab("source");
        details.refresh();
        onStructureChange?.(false);
      }} />}
    {active && definitionOpen && kind === "view" && <ViewDefinition ctx={{id,revision,ownerId,temporary}} name={name}
      connection={record.name} onAuthorizationFailure={onAuthorizationFailure} close={()=>setDefinitionOpen(false)} onChanged={()=>{
        setDefinitionOpen(false);
        // Reading the changed view is a separate, intentional action under Dados.
        setRowsRequested(false);
        sample.refresh();
        setTab("ddl");
        details.refresh();
        onStructureChange?.(false);
      }} />}
    {sheet}
  </Section>;
}

export function ObjectWorkspace(props: ObjectWorkspaceProps) {
  return <ObjectDetailPanel key={JSON.stringify([props.ownerId, props.record.id, props.record.revision, props.object.kind, props.object.name])} {...props} />;
}
