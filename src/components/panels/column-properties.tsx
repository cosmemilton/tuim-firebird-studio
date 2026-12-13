"use client";

import { useId, type KeyboardEvent } from "react";
import type { AutoEdit, ColumnEdit, SchemaImpactItem, SchemaSnapshot } from "@/lib/firebird-schema";
import { Button, Input, Select } from "@/components/ui/controls";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import { Plus } from "@/components/ui/icons";
import { Pencil, Trash2 } from "@/components/ui/explorer-controls";
import { DefaultFields, TypeFields, parseOwnType } from "./column-definition";
import { autoReason, disabledReason, domainName, normalizedType, ownType, required, suggestedNames, type ColumnRow } from "./column-draft";
import { SchemaImpact } from "./schema-impact";

export type ColumnView = "definition" | "auto" | "dependencies";
type EditorProps = {
  row: ColumnRow; snapshot: SchemaSnapshot; busy: boolean;
  update: (changes: Partial<ColumnEdit>) => void;
};
type Props = EditorProps & {
  view: ColumnView; choose: (view: ColumnView) => void;
  onDomain: (name?: string) => void; onDiscard: () => void;
  impact: SchemaImpactItem[] | null;
};

const tabs = [
  { value:"definition", label:"Definição" }, { value:"auto", label:"Autoincremento" },
  { value:"dependencies", label:"Dependências" },
] as const;
const choices = (names: string[]) => names.map(value => ({value,label:value}));

function Definition({ row, snapshot, busy, update, onDomain }: Props) {
  const { field, edit } = row;
  const max = snapshot.major >= 4 ? 63 : 31;
  const domain = domainName(row);
  const type = ownType(row);
  const current = field && parseOwnType(field.type);
  const linked = domain != null;
  const switched = linked && domain !== field?.domain;
  const lock = disabledReason(field);
  const identity = edit.auto?.mode === "identity";
  const typeLocked = busy || identity || !!field?.primary;
  const inherited = field?.domain && field.domain === domain ? field : undefined;
  const typeLabel = type?.type ?? (switched ? "" : field?.type ?? "");
  const integerDecrease = type?.precision && type.scale != null && current?.precision && current.scale != null &&
    type.precision - type.scale < current.precision - current.scale;
  const inheritedNull = !!inherited?.domainRequired && !field?.localRequired;
  const nullableFixed = !!field?.primary || identity || !!inherited?.domainRequired || (!!field && snapshot.major < 3);
  const nullOptions = [{value:"optional",label:"Sim"}, {value:"required",label:"Não"}];
  if (switched && !field?.localRequired) nullOptions.unshift({value:"inherit",label:"Herdar"});
  const isRequired = required(row);
  function rename(name: string) {
    const { auto } = edit;
    if (auto?.mode !== "sequence") { update({ name }); return; }
    const old = suggestedNames(snapshot.table, edit.name, snapshot.major);
    const next = suggestedNames(snapshot.table, name, snapshot.major);
    update({ name, auto:{ ...auto,
      sequence:!auto.reuse && old.sequence === auto.sequence ? next.sequence : auto.sequence,
      trigger:old.trigger === auto.trigger ? next.trigger : auto.trigger,
    } });
  }
  return <Box className="fb-column-form">
    <Input density="compact" maxLength={max} spellCheck={false} required autoComplete="off" disabled={busy || !!lock || field?.primary}
      label={field ? "Nome da coluna" : "Nome da nova coluna"} value={edit.name}
      onChange={event => rename(event.currentTarget.value)} />
    {lock && <Text className="fb-type-hint">{lock}</Text>}
    {!lock && <>
      <Select density="compact" label="Origem do tipo" value={linked ? "domain" : "own"} disabled={typeLocked}
        options={[{value:"own",label:"Tipo próprio"},{value:"domain",label:"Domínio existente"}]}
        onChange={value => update({ type:normalizedType(field, value === "domain" ?
          {domain:field?.domain ?? ""} : current ?? {type:"INTEGER"}), required:undefined })} />
      {linked && <>
        <Select density="compact" label="Domínio" value={domain} disabled={typeLocked || !snapshot.domains.length}
          placeholder={snapshot.domains.length ? "Selecione…" : "Nenhum domínio disponível"}
          options={choices(snapshot.domains)}
          onChange={next => update({type:normalizedType(field,{domain:next}),required:undefined})} />
        <Box className="fb-column-actions">
          <Button type="button" variant="outline" size="sm" disabled={busy} icon={<Plus size={14} />}
            onClick={() => onDomain()}>Criar domínio</Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy || !domain} icon={<Pencil size={14} />}
            onClick={() => onDomain(domain)}>Editar domínio</Button>
        </Box>
        <Text className="fb-type-hint">Vincular afeta só esta coluna. Editar o domínio altera a definição compartilhada.</Text>
      </>}
      {type && <TypeFields value={type} major={snapshot.major} disabled={typeLocked}
        onChange={next => update({type:normalizedType(field,next)})} />}
      {!!integerDecrease && <Text className="fb-type-hint">Diminui a capacidade da parte inteira. A revisão vai verificar a conversão.</Text>}
      <Box className="fb-type-pair">
        <Select density="compact" label="Aceita NULL?" disabled={busy || nullableFixed} options={nullOptions}
          value={isRequired == null ? "inherit" : isRequired ? "required" : "optional"}
          onChange={next => {
            const value = next === "required";
            const initial = switched && !field?.localRequired ? undefined : (field?.localRequired ?? false);
            update({required:next === "inherit" || value === initial ? undefined : value});
          }} />
        <DefaultFields disabled={busy || identity} type={typeLabel} current={field?.localDefault ?? null}
          inherited={inherited?.domainDefault} value={edit.default} onChange={next => update({default:next})} />
      </Box>
      {switched && <Text className="fb-type-hint">A revisão mostra o padrão e a nulabilidade efetivos do novo vínculo.</Text>}
      {field?.primary ? <Text className="fb-type-hint">A chave primária exige um valor. O editor preserva seu nome e tipo.</Text>
        : inheritedNull ? <Text className="fb-type-hint">O domínio exige um valor.</Text>
        : field && snapshot.major < 3 && <Text className="fb-type-hint">Para alterar a nulabilidade de uma coluna existente, use Firebird 3 ou superior.</Text>}
    </>}
    {lock && domain && <Button type="button" size="sm" variant="outline" disabled={busy}
      onClick={() => onDomain(domain)}>Editar domínio</Button>}
    {field && <Text className="fb-type-hint">Atual · {[field.domain, field.type, field.charset, field.collation].filter(Boolean).join(" · ")}</Text>}
  </Box>;
}

function Autoincrement({ snapshot, row, update, busy }: EditorProps) {
  const { edit, field } = row;
  const blocked = autoReason(row);
  const auto = edit.auto;
  const allowIdentity = !field && snapshot.major >= 3 && ["SMALLINT","INTEGER","BIGINT"].includes(ownType(row)?.type ?? "");
  const modes = [{value:"none",label:"Sem geração automática"},{value:"sequence",label:"Sequência + trigger"}];
  if (allowIdentity || auto?.mode === "identity") modes.push({value:"identity",label:"Identidade nativa"});
  const proposed = suggestedNames(snapshot.table, edit.name, snapshot.major);
  const max = snapshot.major >= 4 ? 63 : 31;
  function changeMode(mode: string) {
    if (mode === "none") update({auto:undefined});
    else if (mode === "identity") update({auto:{mode:"identity"},required:undefined});
    else update({auto:{mode:"sequence", ...proposed}});
  }
  function set(part: Partial<AutoEdit>) {
    if (auto) update({auto:{ ...auto, ...part }});
  }
  if (field?.identity) return <Text className="fb-type-hint">Esta coluna já usa identidade nativa.</Text>;
  return <Box className="fb-column-form">
    <Select density="compact" label="Geração de valores" disabled={busy || (!!blocked && !auto)}
      options={modes} value={auto?.mode ?? "none"} onChange={changeMode} />
    {blocked ? <Text className="fb-type-hint">{blocked}</Text> : <>
      {auto?.mode === "sequence" && <>
        <Select density="compact" label="Sequência" value={auto.reuse ? "reuse" : "create"} disabled={busy}
          options={[{value:"create",label:"Criar nova"},{value:"reuse",label:"Usar existente"}]}
          onChange={next => set({reuse:next === "reuse",sequence:next === "reuse" ? "" : proposed.sequence,next:undefined})} />
        {auto.reuse ? <Select density="compact" label="Nome da sequência" options={choices(snapshot.sequences)}
          value={auto.sequence ?? ""} placeholder={snapshot.sequences.length ? "Selecione…" : "Nenhuma sequência disponível"}
          disabled={busy || !snapshot.sequences.length} onChange={sequence => set({sequence})} />
          : <Input density="compact" label="Nome da sequência" maxLength={max} disabled={busy} required
            value={auto.sequence ?? ""} spellCheck={false} autoComplete="off" onChange={e => set({sequence:e.currentTarget.value})} />}
        <Input density="compact" label="Nome do trigger" disabled={busy} required maxLength={max}
          value={auto.trigger ?? ""} spellCheck={false} autoComplete="off" onChange={e => set({trigger:e.currentTarget.value})} />
        <Text className="fb-type-hint">O novo trigger BEFORE INSERT gera o valor somente quando a coluna recebe NULL.</Text>
      </>}
      {auto?.mode === "identity" && <Text className="fb-type-hint">Exige uma tabela vazia. A identidade nativa aceita IDs informados e exige um valor.</Text>}
      {auto && !auto.reuse && <Input density="compact" label="Próximo número" inputMode="numeric" maxLength={19}
        autoComplete="off" value={auto.next ?? ""} disabled={busy} onChange={e => set({next:e.currentTarget.value || undefined})} />}
      {auto ? <Text className="fb-type-hint">{auto.reuse
        ? "A revisão mostra a previsão sem avançar ou redefinir a sequência."
        : "Deixe em branco para calcular o próximo número na revisão."}</Text>
        : <Text className="fb-type-hint">A revisão verifica as sequências e possíveis conflitos com triggers. A identidade nativa só está disponível para novas colunas inteiras compatíveis.</Text>}
    </>}
  </Box>;
}

export function ColumnProperties(props: Props) {
  const id = useId();
  const {row, busy, choose, view, onDiscard, update, impact} = props;
  const {field, edit} = row;
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = event.key === "ArrowRight" ? (index+1)%tabs.length : event.key === "ArrowLeft"
      ? (index+tabs.length-1)%tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length-1 : -1;
    if (next < 0) return;
    event.preventDefault();
    document.getElementById(id + "-tab-" + tabs[next].value)?.focus();
    choose(tabs[next].value);
  }
  return <Section className="fb-column-pane" aria-label="Propriedades da coluna">
    <Box className="fb-column-heading">
      <Heading level={3}>{edit.name || (field?.name ?? "Nova coluna")}</Heading>
      {field?.primary && <Box as="span" className="fb-column-marker">Chave primária</Box>}
    </Box>
    {edit.drop ? <>
      <Text className="fb-type-hint">Marcada para exclusão. Ao aplicar, todos os valores desta coluna serão perdidos.</Text>
      <Button type="button" size="sm" variant="outline" disabled={busy}
        onClick={() => update({drop:undefined})}>Desfazer exclusão</Button>
    </> : <>
      <Box className="fb-column-tabs" role="tablist" aria-label="Editar coluna">
        {tabs.map(({value,label},index) => <Button key={value} type="button" size="sm" variant="ghost" role="tab"
          aria-selected={view === value} tabIndex={view === value ? 0 : -1} id={id + "-tab-" + value}
          aria-controls={id + "-" + value} onClick={() => choose(value)} onKeyDown={e => navigate(e,index)}>{label}</Button>)}
      </Box>
      {tabs.map(({value}) => <Box key={value} role="tabpanel" id={id + "-" + value}
        aria-labelledby={id + "-tab-" + value} hidden={view !== value} className="fb-column-tabpanel">
        {view === value && (value === "definition" ? <Definition {...props} /> : value === "auto" ?
          <Autoincrement {...props} /> : !field ? <Text className="fb-type-hint">A coluna ainda não existe no banco.</Text>
          : impact ? <SchemaImpact items={impact} title="Dependências da coluna" /> :
          busy ? <Text className="fb-type-hint">Consultando dependências…</Text> :
          <Button type="button" size="sm" variant="outline" onClick={() => props.choose("dependencies")}>Consultar dependências</Button>)}
      </Box>)}
      {view === "definition" && <Box className="fb-column-actions">
        {!field ? <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={onDiscard}>Descartar nova coluna</Button>
          : !field.primary && !disabledReason(field) && <Button type="button" size="sm" variant="ghost" tone="danger"
            icon={<Trash2 size={14} />} disabled={busy} onClick={() => update({drop:true})}>Excluir coluna</Button>}
      </Box>}
    </>}
  </Section>;
}
