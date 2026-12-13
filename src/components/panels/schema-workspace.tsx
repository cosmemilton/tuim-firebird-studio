"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import type { ActionFailure, ActionResult } from "@/lib/action-result";
import type { DefaultEdit, DomainSnapshot, OwnType, SchemaDraft, SchemaImpactItem, SchemaReview, SchemaSnapshot } from "@/lib/firebird-schema";
import { readTableSchemaAction, readDomainAction, inspectColumnAction, reviewSchemaAction, applySchemaAction } from "@/actions/firebird-schema";
import { checkFirebirdResultAccessAction } from "@/actions/firebird-catalog";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import { Button, Input, Select, useNotice } from "@/components/ui/controls";
import { ArrowRight, Copy } from "@/components/ui/catalog-icons";
import { SchemaImpact } from "./schema-impact";
import { ColumnEditor } from "./column-editor";
import { TypeFields, DefaultFields, formatOwnType, parseOwnType } from "./column-definition";
import "./schema-workspace.css";

type Props = { record:FirebirdConnection; ownerId:string; temporary?:FirebirdLogin; name:string;
  domain?:boolean; onChanged:()=>void; onAuthorizationFailure?:()=>void; fallback:ReactNode };
type Pending = { draft:SchemaDraft; base:string; plan:SchemaReview };

function DomainEditor({ current, major, busy, onBack, onReview }: {
  current:DomainSnapshot|null; major:number; busy:boolean; onBack?:()=>void; onReview:(draft:SchemaDraft)=>void;
}) {
  const [name,setName]=useState(current?.name??"");
  const initial=current ? parseOwnType(current.type) : undefined;
  const [type,setType]=useState<OwnType>(initial??{type:"VARCHAR",length:100});
  const [required,setRequired]=useState(current?.required??false);
  const [value,setValue]=useState<DefaultEdit>();
  const changedType=!initial || formatOwnType(type)!==formatOwnType(initial);
  const changedNull=required!==!!current?.required;
  const special=!!current && (!initial || current.charset==="OCTETS");
  function review() {
    onReview({kind:"domain",name,create:!current, ...(changedType?{type}:{}),
      ...(changedNull?{required}:{}), ...(value?{default:value}:{})});
  }
  return <Section aria-label={current?"Editar domínio":"Criar domínio"} className="schema-domain">
    <Box className="schema-split">
      <Box className="schema-card">
        <Heading level={3}>{current?"Editar domínio":"Criar domínio"}</Heading>
        {current ? <Box as="strong" className="schema-name">{name}</Box> :
          <Input density="compact" label="Nome do domínio" value={name} disabled={busy} autoComplete="off"
            maxLength={major>=4?63:31} spellCheck={false} onChange={e=>setName(e.currentTarget.value)}/>}
        {special?<Text>Este tipo exige edição especializada. A definição permanece disponível no catálogo.</Text>:<>
          <TypeFields value={type} onChange={setType} major={major} disabled={busy}/>
          <Select density="compact" label="Aceita NULL?" value={required?"no":"yes"} disabled={busy}
            onChange={v=>setRequired(v==="no")} options={[{label:"Sim",value:"yes"},{label:"Não",value:"no"}]}/>
          <DefaultFields shared type={type.type} current={current?.default??null} disabled={busy} value={value} onChange={setValue}/>
        </>}
      </Box>
      <Box className="schema-card">
        {current ? <>
          <Text>Esta definição é compartilhada. A revisão inclui todos os vínculos, mesmo com o filtro ativo.</Text>
          <SchemaImpact items={current.impact}/>
        </>:<>
          <Heading level={3}>Novo objeto compartilhado</Heading>
          <Text>Depois de criar o domínio, selecione-o na coluna e revise o vínculo separadamente.</Text>
        </>}
      </Box>
    </Box>
    <Box className="schema-buttons">
      {onBack && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onBack}>
        {(current ? changedType : !!name) || changedNull || value ? "Descartar e voltar às colunas" : "Voltar às colunas"}
      </Button>}
      <Button type="button" size="sm" tone="primary" icon={<ArrowRight size={15}/>} onClick={review}
        disabled={busy||special||!name.trim()||(!changedType&&!changedNull&&!value)}>Revisar alterações</Button>
    </Box>
  </Section>;
}

// The script preview is deliberately one-way. Only the typed draft and its signed review return to the server.
export function reviewText(statements:string[]) {
  return statements.map(sql=>sql.startsWith("CREATE TRIGGER ") ?
    "SET TERM ^ ;\n"+sql+"^\nSET TERM ; ^" : sql+";").join("\n\n");
}
export function PlanSummary({plan,copy}:{plan:SchemaReview;copy:()=>void}) {
  return <Box className="schema-split">
    <Box className="schema-card">
      <Heading level={3}>Antes e depois</Heading>
      <Box className="schema-steps" tabIndex={0}>
        {plan.changes.map(({title,before,after},index)=><Box key={index}>
          <Box as="strong">{title}</Box><Text>{before} → {after}</Text>
        </Box>)}
      </Box>
      {plan.warnings.map(message=><Text key={message}>{message}</Text>)}
      <SchemaImpact items={plan.impact} title="Dependências e vínculos"/>
    </Box>
    <Box className="schema-card">
      <Box className="schema-head"><Heading level={3}>SQL proposto</Heading>
        <Button type="button" size="sm" variant="outline" icon={<Copy size={15}/>} onClick={copy}>Copiar SQL</Button>
      </Box>
      <Box as="pre" className="schema-sql" tabIndex={0} aria-label="SQL proposto">{reviewText(plan.statements)}</Box>
      <Text>O servidor confere o esquema e o acesso novamente antes da confirmação. A revisão vale por dez minutos.</Text>
    </Box>
  </Box>;
}

export function SchemaWorkspace({record,ownerId,temporary,name,domain=false,onChanged,onAuthorizationFailure,fallback}:Props) {
  const ctx=useMemo(()=>({id:record.id,revision:record.revision,ownerId,temporary}),[record.id,record.revision,ownerId,temporary]);
  const notice=useNotice();
  const [snapshot,setSnapshot]=useState<SchemaSnapshot>();
  const [shared,setShared]=useState<DomainSnapshot|null>();
  const [impact,setImpact]=useState<SchemaImpactItem[]|null>(null);
  const [review,setReview]=useState<Pending>();
  const [confirmation,setConfirmation]=useState("");
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState(0);
  const [unavailable,setUnavailable]=useState(false);
  const lock=useRef(false);
  const panelId=useId();
  const origin=useRef<HTMLElement|null>(null);
  const previous=useRef<HTMLElement|null>(null);
  const failure=useRef(onAuthorizationFailure);
  useEffect(()=>{failure.current=onAuthorizationFailure;},[onAuthorizationFailure]);
  const fail=useCallback((error:ActionFailure)=>{
    notice.error(error.message);
    if (["UNAUTHENTICATED","FORBIDDEN","MFA_REQUIRED","NOT_FOUND","CONFLICT"].includes(error.code)) failure.current?.();
  },[notice]);
  useEffect(()=>{
    let live=true;
    setUnavailable(false);
    const loading=domain?readDomainAction(ctx,name):readTableSchemaAction(ctx,name);
    loading.then(reply=>{
      if (!live) return;
      if (!reply.ok) { setUnavailable(true); fail(reply.error); }
      else if ("fields" in reply.data) setSnapshot(reply.data);
      else setShared(reply.data);
    }).catch(()=>{if(live){setUnavailable(true);notice.error("Não foi possível carregar a estrutura.");}});
    return ()=>{live=false;};
  },[ctx,name,domain,retry,fail,notice]);
  async function run<T>(action:()=>Promise<ActionResult<T>>,success:(data:T)=>void,writing=false) {
    if(lock.current) return;
    lock.current=true; setBusy(true);
    try {
      const result=await action();
      if (result.ok) success(result.data);
      else fail(result.error);
    } catch {
      notice.error(writing?"Sem confirmação do servidor. Confira o banco antes de repetir a operação.":"Não foi possível concluir a leitura da estrutura.");
    } finally {lock.current=false; setBusy(false);}
  }
  function focus(el?:HTMLElement|null) {
    requestAnimationFrame(()=>{
      const region=document.getElementById(panelId);
      if(!region||region.closest("[hidden]")) return;
      const target=el?.isConnected ? el : region;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"nearest"});
    });
  }
  function inspect(column:string) {
    setImpact(null);
    void run(()=>inspectColumnAction(ctx,name,column),data=>setImpact(data));
  }
  function openDomain(target?:string) {
    origin.current=document.activeElement as HTMLElement;
    if (!target) {setShared(null);focus();return;}
    void run(()=>readDomainAction(ctx,target),data=>{setShared(data);focus();});
  }
  function propose(draft:SchemaDraft) {
    previous.current=document.activeElement as HTMLElement;
    const base=draft.kind==="table"?snapshot!.hash:shared?.hash??"";
    const target=draft.kind==="domain"?draft.name:name;
    void run(()=>reviewSchemaAction(ctx,target,base,draft),plan=>{
      setConfirmation("");setReview({draft,base,plan});focus();
    });
  }
  function commit({plan,base,draft}:Pending) {
    if(confirmation!==plan.target) return;
    setConfirmation("");
    void run(()=>applySchemaAction(ctx,plan.target,base,draft,plan.hash,confirmation),()=>{
      notice.success("Alterações confirmadas em "+plan.target+".");
      setReview(undefined);
      if (draft.kind==="domain" && draft.create && snapshot) {
        setShared(undefined);
        setSnapshot({...snapshot,domains:[...snapshot.domains,draft.name].sort()});
        focus(origin.current);
      } else onChanged();
    },true);
  }
  function copy(plan:SchemaReview) {
    void run(()=>checkFirebirdResultAccessAction(ctx.id,ctx.revision,ownerId),()=>{
      navigator.clipboard.writeText(reviewText(plan.statements)).then(()=>notice.success("SQL copiado."))
        .catch(()=>notice.error("Selecione o SQL e copie pelo teclado."));
    });
  }
  if(unavailable) return <><Button type="button" variant="outline" size="sm" onClick={()=>setRetry(retry+1)}>Recarregar editor</Button>{fallback}</>;
  if(!snapshot && shared===undefined) return <Box role="status">Carregando estrutura…</Box>;
  return <Box id={panelId} className="schema-workspace" tabIndex={-1} aria-busy={busy}>
    {snapshot && <Box hidden={shared!==undefined||!!review}><ColumnEditor snapshot={snapshot}
      onReview={propose} onDomain={openDomain} onInspect={inspect} impact={impact} busy={busy} reviewing={!!review}/></Box>}
    {shared!==undefined && <Box hidden={!!review}><DomainEditor current={shared}
      major={shared?.major??snapshot!.major} busy={busy} onReview={propose}
      onBack={domain?undefined:()=>{setShared(undefined);focus(origin.current);}}/></Box>}
    {review && <Section aria-label="Revisar alterações" className="schema-review">
      <Box className="schema-head"><Heading level={3}>Revisar alterações</Heading>
        <Text>{["Destino",record.name,record.environment,record.host+"/"+record.port,record.database,"Firebird "+review.plan.version].filter(Boolean).join(" · ")}</Text>
      </Box>
      <PlanSummary plan={review.plan} copy={()=>copy(review.plan)}/>
      <Box className="schema-buttons">
        <Input density="compact" label={"Digite "+review.plan.target+" para confirmar"} value={confirmation}
          disabled={busy} autoComplete="off" spellCheck={false} onChange={e=>setConfirmation(e.currentTarget.value)}/>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setReview(undefined);setConfirmation("");focus(previous.current);}}>Voltar</Button>
        <Button type="button" tone="primary" size="sm" disabled={busy||confirmation!==review.plan.target}
          onClick={()=>commit(review)}>Aplicar após confirmar</Button>
      </Box>
    </Section>}
  </Box>;
}
