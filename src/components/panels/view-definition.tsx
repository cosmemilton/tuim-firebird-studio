"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { applyViewDefinitionAction, loadViewDefinitionAction, reviewViewDefinitionAction } from "@/actions/firebird-view";
import type { ActionFailure } from "@/lib/action-result";
import type { ViewDependency, ViewReview, ViewSnapshot } from "@/lib/firebird-view";
import type { FirebirdLogin } from "@/lib/firebird-connections";
import { Button, Input, Textarea, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { Box, Form, Heading, Text } from "@/components/ui/primitives";
import "./view-definition.css";

type Props={ctx:{id:string;revision:number;ownerId:string;temporary?:FirebirdLogin}; name:string; connection:string; onChanged:()=>void; close:()=>void; onAuthorizationFailure?:()=>void};
const types: Record<number,string> = {0:"Tabela",1:"View",2:"Trigger",3:"Campo calculado",4:"Validação",5:"Procedure",6:"Índice",15:"Função",18:"Package",19:"Corpo de package"};
function Dependencies({items}:{items:ViewDependency[]}) {
  const [term,setTerm]=useState("");
  const [page,setPage]=useState(0);
  const search=term.trim().toLocaleLowerCase();
  const filtered=items.filter(x=>[x.object,x.column,types[x.kind]].some(v=>v?.toLocaleLowerCase().includes(search)));
  const size=50, pages=Math.max(1,Math.ceil(filtered.length/size));
  const current=Math.min(page,pages-1);
  return <Box className="fb-view-dependencies">
    <Heading level={3}>Objetos dependentes ({items.length})</Heading>
    {items.length>0 ? <>
      <Input label="Filtrar dependências" value={term} onChange={e=>{setTerm(e.currentTarget.value);setPage(0);}} />
      <Box className="fb-view-dependency-scroll" tabIndex={0} role="region" aria-label="Lista de objetos dependentes">
        <Box as="table" className="fb-view-contract">
          <Box as="thead"><Box as="tr"><Box as="th">Tipo</Box><Box as="th">Objeto</Box><Box as="th">Coluna da view</Box></Box></Box>
          <Box as="tbody">{filtered.slice(current*size,(current+1)*size).map((x,i)=><Box as="tr" key={i}>
            <Box as="td">{types[x.kind]??"Objeto"}</Box><Box as="td" title={x.object}>{x.object}</Box><Box as="td" title={x.column??undefined}>{x.column??"—"}</Box>
          </Box>)}</Box>
        </Box>
      </Box>
      <Box className="fb-view-pagination">
        <Button type="button" size="sm" variant="ghost" disabled={!current} onClick={()=>setPage(current-1)}>Anterior</Button>
        <Text>{filtered.length ? `${current+1} / ${pages} · ${filtered.length} itens`:"Nenhum resultado."}</Text>
        <Button type="button" size="sm" variant="ghost" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>Próxima</Button>
      </Box>
    </> : <Text>Nenhuma dependência registrada no catálogo.</Text>}
  </Box>;
}
export function ViewDefinition({ctx,name,connection,onChanged,close,onAuthorizationFailure}:Props) {
  const notice=useNotice();
  const [snap,setSnap]=useState<ViewSnapshot>();
  const [select,setSelect]=useState("");
  const [checking,setChecking]=useState(true);
  const [review,setReview]=useState<ViewReview>();
  const [confirmation,setConfirmation]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const inFlight=useRef(false);
  const mounted=useRef(false);
  function failure(problem:ActionFailure) {
    setError(problem.message);
    if (["UNAUTHENTICATED","FORBIDDEN","MFA_REQUIRED","NOT_FOUND","CONFLICT"].includes(problem.code)) onAuthorizationFailure?.();
  }
  const initial=useRef({ctx,name,onAuthorizationFailure});
  useEffect(()=>{
    let current=true;
    mounted.current=true;
    const args=initial.current;
    void loadViewDefinitionAction(args.ctx,args.name).then(result=>{
      if (!current) return;
      if (result.ok) { setSnap(result.data);setSelect(result.data.select); }
      else {
        setError(result.error.message);
        if (["UNAUTHENTICATED","FORBIDDEN","MFA_REQUIRED","NOT_FOUND","CONFLICT"].includes(result.error.code)) args.onAuthorizationFailure?.();
      }
    }).catch(()=>{if (current) setError("Não foi possível ler o SQL armazenado.");})
      .finally(()=>{if (current) setChecking(false);});
    return ()=>{current=false;mounted.current=false;};
  },[]);
  async function submit(event:FormEvent) {
    event.preventDefault();
    if (!snap || inFlight.current || (review && confirmation!==name)) return;
    inFlight.current=true;
    setBusy(true);setError("");
    try {
      if (!review) {
        const result=await reviewViewDefinitionAction(ctx,name,snap.base,select);
        if (!mounted.current) return;
        if (result.ok) {setConfirmation("");setReview(result.data);}
        else failure(result.error);
        return;
      }
      const result=await applyViewDefinitionAction(ctx,name,snap.base,select,review.hash,confirmation);
      if (!mounted.current) return;
      if (!result.ok) { setConfirmation("");failure(result.error); return; }
      notice.success("Definição da view atualizada.");
      onChanged();
    } catch {
      if (mounted.current) setError(review
        ?"Sem confirmação do servidor. Feche o editor e confira a definição antes de tentar novamente."
        :"Não foi possível revisar. Tente novamente.");
    } finally {
      inFlight.current=false;
      if (mounted.current) setBusy(false);
    }
  }
  async function copy() {
    if (!review) return;
    try { await navigator.clipboard.writeText(review.ddl);notice.success("SQL copiado."); }
    catch { notice.error("O navegador não permitiu copiar. Selecione o SQL manualmente."); }
  }
  return <Dialog open portal size="xl" presentation="compact" className="connection-dialog fb-view-definition"
    title={review?"Revisar definição da view":"Editar definição"} description={connection+" · "+name} dismissible={!busy}
    onClose={()=>{if (!busy) close();}}>
    <Form onSubmit={submit} actions={<>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
      {review && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setReview(undefined);setConfirmation("");setError("");}}>Voltar ao SELECT</Button>}
      {snap && <Button type="submit" size="sm" tone="primary" loading={busy}
        disabled={review ? confirmation!==name : !select.trim() || select.trim()===snap.select.trim()}>
        {review?"Aplicar alteração":"Revisar definição"}
      </Button>}
    </>}>
      {checking && <Text>Carregando a definição da view.</Text>}
      {error && <Box className="fb-view-warning" role="alert">{error}</Box>}
      {snap && !review && <>
        <Text>Edite apenas o SELECT. O console preserva os nomes, os tipos e a ordem publicada das colunas. A revisão não executa a consulta.</Text>
        {snap.check && <Text>A opção WITH CHECK OPTION será preservada.</Text>}
        <Textarea label="SELECT da view" className="fb-view-codefield" rows={12} spellCheck={false} maxLength={32000}
          value={select} disabled={busy} onChange={e=>{setSelect(e.currentTarget.value);if(error)setError("");}} />
        <Text>{snap.columns.length} colunas · {snap.dependencies.length} dependências no catálogo</Text>
      </>}
      {review && <>
        <Box className="fb-view-warning" role="note">A view conserva a estrutura publicada, mas a nova consulta pode retornar dados diferentes ou alterar o significado de uma coluna. Confira o mapeamento por posição e os sistemas que consultam esta view.</Box>
        <Box className="fb-view-sources">
          <Box><Heading level={3}>Antes</Heading><Box as="pre" aria-label="SQL anterior" tabIndex={0}>{review.before}</Box></Box>
          <Box><Heading level={3}>Depois</Heading><Box as="pre" aria-label="SQL proposto" tabIndex={0}>{review.after}</Box></Box>
        </Box>
        <Heading level={3}>Colunas publicadas, por posição</Heading>
        <Box className="fb-view-dependency-scroll" tabIndex={0} role="region" aria-label="Mapeamento de colunas">
          <Box as="table" className="fb-view-contract"><Box as="thead"><Box as="tr"><Box as="th">Posição</Box><Box as="th">Coluna</Box><Box as="th">Alias do SELECT</Box><Box as="th">Tipo</Box></Box></Box>
            <Box as="tbody">{review.columns.map((c,i)=><Box as="tr" key={c.name}><Box as="td">{i+1}</Box><Box as="td" title={c.name}>{c.name}</Box>
              <Box as="td" title={c.expression}>{c.expression||"—"}</Box><Box as="td" title={c.type}>{c.type}</Box></Box>)}</Box></Box>
        </Box>
        <Dependencies items={review.dependencies} />
        <Button type="button" size="sm" variant="outline" onClick={()=>void copy()}>Copiar ALTER VIEW</Button>
        <Input label={`Digite ${name} para confirmar`} value={confirmation} disabled={busy} autoComplete="off"
          onChange={e=>setConfirmation(e.currentTarget.value)} />
      </>}
    </Form>
  </Dialog>;
}

