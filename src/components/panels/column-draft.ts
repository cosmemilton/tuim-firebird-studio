import type { AutoEdit, ColumnEdit, ColumnType, OwnType, SchemaField, TableDraft } from "@/lib/firebird-schema";
import { formatOwnType, parseOwnType } from "./column-definition";

export type ColumnRow = { key:number; field?:SchemaField; edit:ColumnEdit };

export function fromField(field: SchemaField, key: number): ColumnRow {
  return { key, field, edit:{original:field.name, name:field.name} };
}

export function ownType(row: ColumnRow): OwnType | undefined {
  const type = row.edit.type;
  if (type) return "type" in type ? type : undefined;
  if (row.field && !row.field.domain) return parseOwnType(row.field.type);
}

export function domainName(row: ColumnRow) {
  const type = row.edit.type;
  return type ? ("domain" in type ? type.domain : null) : row.field?.domain ?? null;
}

export function displayType(row: ColumnRow) {
  const domain = domainName(row);
  const own = ownType(row);
  return domain != null ? domain || "Escolha o domínio" : own ? formatOwnType(own) : row.field?.type ?? "—";
}

export function required(row: ColumnRow) {
  if (row.edit.auto?.mode === "identity" || row.field?.primary || row.field?.identity) return true;
  if (row.field?.domainRequired && domainName(row) === row.field.domain) return true;
  if (row.edit.required != null) return row.edit.required;
  if (row.field?.localRequired) return true;
  if (domainName(row) != null && domainName(row) !== row.field?.domain) return undefined;
  return false;
}

export function effectiveDefault(row: ColumnRow) {
  if (row.edit.default?.mode === "set") return row.edit.default.value;
  if (!row.edit.default && row.field?.localDefault != null) return row.field.localDefault;
  if (domainName(row) == null) return null;
  return domainName(row) === row.field?.domain ? row.field.domainDefault : undefined;
}

export function normalizedType(field: SchemaField | undefined, type: ColumnType) {
  if (!field) return type;
  if ("domain" in type) return field.domain === type.domain ? undefined : type;
  const base = parseOwnType(field.type);
  return !field.domain && base && formatOwnType(type) === formatOwnType(base) ? undefined : type;
}

export function disabledReason(field?: SchemaField) {
  if (field?.computed) return "Coluna calculada. A expressão mantém o controle do tipo e do valor.";
  if (field?.identity) return "Esta coluna já tem uma identidade nativa.";
  if (field?.charset === "OCTETS") return "A edição de colunas binárias exige revisão especializada.";
  if (field && !parseOwnType(field.type)) return "O editor não converte este tipo especial.";
}

export function autoReason(row: ColumnRow) {
  const blocked = disabledReason(row.field);
  if (blocked) return blocked;
  if (row.field && (row.edit.type || row.edit.default || row.edit.name !== row.field.name))
    return "Revise a geração automática separadamente das alterações de nome, tipo ou padrão.";
  if (effectiveDefault(row) !== null) return "A geração automática exige uma coluna sem valor padrão local ou herdado.";
  const own = ownType(row);
  const type = own ?? (row.field && domainName(row) === row.field.domain ? parseOwnType(row.field.type) : undefined);
  if (!type || (!["SMALLINT","INTEGER","BIGINT"].includes(type.type) &&
      !(type.scale === 0 && type.precision != null && type.precision <= 18))) {
    return "Escolha um tipo inteiro ou decimal com escala zero e precisão de até 18 dígitos.";
  }
}

export function suggestedNames(table: string, column: string, major: number) {
  const suffix = (table + "_" + column).replace(/[^A-Za-z0-9_$]/g, "_").toUpperCase();
  const max = major >= 4 ? 63 : 31;
  return {sequence:("GEN_" + suffix).slice(0, max), trigger:("BI_" + suffix).slice(0, max)};
}

function changed(row: ColumnRow) {
  const e = row.edit;
  return !row.field || e.name !== row.field.name || e.drop || e.type || e.required != null || e.default || e.auto;
}

export function makeDraft(rows: ColumnRow[]): TableDraft {
  const changes = rows.filter(changed).map(({edit}) => edit.drop
    ? {original:edit.original, name:edit.original!, drop:true} : edit);
  const live = rows.filter(row => !row.edit.drop);
  const moved = live.some((row, index) => index > 0 && live[index-1].key > row.key);
  return { kind:"table", changes, ...(moved ? {order:live.map(row => row.edit.name)} : {}) };
}

function validName(name: string, major: number) {
  return name.length > 0 && name.length <= (major >= 4 ? 63 : 31) &&
    name === name.trimEnd() && !/[\x00-\x1f]/.test(name);
}

function autoProblem(auto: AutoEdit, major: number) {
  if (auto.mode === "sequence") {
    if (!validName(auto.sequence ?? "", major)) return "Informe o nome da sequência.";
    if (!validName(auto.trigger ?? "", major)) return "Informe o nome do trigger.";
  }
  if (auto.next && !/^[1-9]\d*$/.test(auto.next)) return "O próximo número precisa ser um inteiro positivo.";
}

function problem(row: ColumnRow, major: number) {
  const { edit } = row;
  if (!validName(edit.name, major)) return "Confira o nome da coluna e remova espaços no final.";
  if (domainName(row) === "") return "Selecione um domínio.";
  const type = ownType(row);
  if (edit.type && type) {
    if (type.type === "VARCHAR" || type.type === "CHAR") {
      if (!type.length || !Number.isInteger(type.length) || type.length < 1 || type.length > 8191)
        return "O comprimento deve ficar entre 1 e 8.191.";
    }
    if (type.type === "NUMERIC" || type.type === "DECIMAL") {
      if (!type.precision || !Number.isInteger(type.precision) || type.precision < 1 || type.precision > (major >= 4 ? 38 : 18))
        return "Confira a precisão total para esta versão do Firebird.";
      if (type.scale == null || !Number.isInteger(type.scale) || type.scale < 0 || type.scale > type.precision)
        return "A escala deve ficar entre zero e a precisão total.";
    }
  }
  if (edit.default?.mode === "set" && !edit.default.value.trim() && !/^(VAR)?CHAR\b/.test(
    type?.type ?? (domainName(row) === row.field?.domain ? row.field?.type ?? "" : ""))) {
    return "Informe o novo valor padrão.";
  }
  if (edit.auto) return autoReason(row) ?? autoProblem(edit.auto, major);
}

export function firstProblem(rows: ColumnRow[], major: number) {
  const names = new Set<string>();
  for (const row of rows) {
    if (row.edit.drop) continue;
    const error = changed(row) ? problem(row, major) : undefined;
    if (error) return {row,error};
    if (names.has(row.edit.name)) return {row,error:"Já existe uma coluna com esse nome."};
    names.add(row.edit.name);
  }
  if (!names.size && rows.length) return {row:rows[0],error:"A tabela precisa manter pelo menos uma coluna."};
}
