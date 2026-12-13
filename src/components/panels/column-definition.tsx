"use client";

import { schemaTypes, type DefaultEdit, type OwnType } from "@/lib/firebird-schema";
import { Input, Select } from "@/components/ui/controls";
import { Box, Text } from "@/components/ui/primitives";
import "./column-definition.css";

export function parseOwnType(text: string): OwnType | undefined {
  const match = /^([A-Z]+)(?:\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\))?$/.exec(text);
  if (!match) return;
  const type = schemaTypes.find(value => value === match[1]);
  if (!type) return;
  if (type === "CHAR" || type === "VARCHAR") {
    if (match[2] && !match[3]) return { type, length: Number(match[2]) };
    return;
  }
  if (type === "NUMERIC" || type === "DECIMAL") {
    if (match[2]) return { type, precision: Number(match[2]), scale: Number(match[3] ?? 0) };
    return;
  }
  if (!match[2]) return { type };
}

export function formatOwnType(value: OwnType) {
  if (value.type === "CHAR" || value.type === "VARCHAR") return value.type + "(" + (value.length ?? "…") + ")";
  if (value.type === "NUMERIC" || value.type === "DECIMAL") {
    return value.type + "(" + (value.precision ?? "…") + ", " + (value.scale ?? "…") + ")";
  }
  return value.type;
}

function chooseType(type: OwnType["type"], old: OwnType): OwnType {
  if (type === "VARCHAR" || type === "CHAR") return { type, length:old.length ?? 100 };
  if (type === "NUMERIC" || type === "DECIMAL") return { type, precision:old.precision ?? 15, scale:old.scale ?? 2 };
  return { type };
}

function numberInput(value: string) {
  return value === "" ? undefined : Number(value);
}

export function TypeFields({ value, onChange, major, disabled }: {
  value: OwnType; onChange: (next: OwnType) => void; major: number; disabled?: boolean;
}) {
  const text = value.type === "VARCHAR" || value.type === "CHAR";
  const decimal = value.type === "NUMERIC" || value.type === "DECIMAL";
  const max = major >= 4 ? 38 : 18;
  const options = schemaTypes.filter(type => type !== "BOOLEAN" || major >= 3)
    .map(type => ({value:type, label:type}));
  return <Box className="fb-type-fields">
    <Box className={text ? "fb-type-pair" : undefined}>
      <Select label="Tipo" value={value.type} options={options} disabled={disabled} density="compact"
        onChange={next => onChange(chooseType(next as OwnType["type"], value))} />
      {text && <Input density="compact" type="number" label="Comprimento" min={1} max={8191} step={1} required
        disabled={disabled} value={value.length ?? ""}
        onChange={e => onChange({ ...value, length:numberInput(e.currentTarget.value) })} />}
    </Box>
    {decimal && <>
      <Box className="fb-type-pair">
        <Input density="compact" label="Precisão total" type="number" min={1} max={max} step={1} required
          disabled={disabled} value={value.precision ?? ""}
          onChange={e => onChange({ ...value, precision:numberInput(e.currentTarget.value) })} />
        <Input density="compact" label="Escala" type="number" min={0} max={value.precision ?? max} step={1} required
          disabled={disabled} value={value.scale ?? ""}
          onChange={e => onChange({ ...value, scale:numberInput(e.currentTarget.value) })} />
      </Box>
      {value.precision != null && value.scale != null && value.scale >= 0 && value.precision >= value.scale &&
        <Text className="fb-type-hint">{value.precision - value.scale} dígitos inteiros e {value.scale} casas decimais.</Text>}
    </>}
  </Box>;
}

function valueHint(type: string) {
  if (/^(VAR)?CHAR\b/.test(type)) return "Texto sem aspas. Um campo vazio define uma cadeia vazia.";
  if (/^(DECIMAL|NUMERIC)\b/.test(type)) return "Use ponto como separador decimal.";
  if (type === "DATE") return "Use o formato AAAA-MM-DD.";
  if (type === "TIME") return "Use o formato HH:MM:SS.";
  if (type === "TIMESTAMP") return "Use o formato AAAA-MM-DD HH:MM:SS.";
  if (type === "BOOLEAN") return "Informe TRUE ou FALSE.";
  return "Informe o valor literal, sem expressão SQL.";
}

export function DefaultFields({ current, inherited, value, onChange, disabled, type, shared }: {
  shared?: boolean;
  current: string | null; inherited?: string | null; value?: DefaultEdit;
  onChange: (next?: DefaultEdit) => void; disabled?: boolean; type: string;
}) {
  const options = [{ value:"keep", label:"Manter" }, { value:"set", label:"Definir valor" }];
  if (current !== null) options.push({value:"drop",label:"Remover"});
  const local = value?.mode === "drop" ? null : current;
  return <Box className="fb-type-fields">
    <Select density="compact" label="Valor padrão" disabled={disabled} value={value?.mode ?? "keep"} options={options}
      onChange={next => onChange(next === "set" ? {mode:"set",value:""} : next === "drop" ? {mode:"drop"} : undefined)} />
    {value?.mode === "set" ? <>
      <Input density="compact" autoComplete="off" spellCheck={false} label="Novo valor padrão" maxLength={2048} disabled={disabled}
        value={value.value} required={!/^(VAR)?CHAR\b/.test(type)}
        onChange={e => onChange({mode:"set",value:e.currentTarget.value})} />
      <Text className="fb-type-hint">{valueHint(type)}</Text>
    </> : <Text className="fb-type-hint">{shared ? (local !== null ? "Padrão do domínio · " + local : "Sem padrão no domínio")
      : local !== null ? "Padrão local · " + local
      : inherited != null ? "Herdado do domínio · " + inherited : "Sem padrão local"}</Text>}
  </Box>;
}
