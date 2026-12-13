import type { FirebirdGrid, FirebirdTableField } from "./firebird-catalog";

type ExportColumn = { name: string; type: string; reason?: string; generated?: boolean };
type ExportOptions = {
  name: string; grid: FirebirdGrid; fields?: FirebirdGrid; tableFields?: FirebirdTableField[]; columns?: string[];
  format?: "sql" | "csv"; header?: boolean; delimiter?: "," | ";";
};
type ExportResult = { ok: true; text: string } | { ok: false; message: string };

function incomplete(value: string | null | undefined) {
  // previewValue omits binary data and arrays. The worker abbreviates strings
  // beyond 512 Unicode code points with an additional ellipsis.
  return value === undefined || value === "[Binário]" || value === "[Array]" ||
    (value !== null && (value.includes("\0") || (value.length > 512 && Array.from(value).length > 512)));
}

export function exportColumns(grid: FirebirdGrid, fields?: FirebirdGrid, tableFields?: FirebirdTableField[],
  format: "sql" | "csv" = "sql"): ExportColumn[] {
  const types = new Map(fields?.rows.map(row => [row[0], row[1] ?? ""]));
  const metadata = new Map(tableFields?.map(field => [field.name, field]));
  // A projected field may occur twice. Distinguish its positions in the CSV
  // selector and header without taking a real column's label.
  const reserved = new Set(grid.columns);
  const counts = new Map<string, number>();
  if (format === "csv") for (const name of grid.columns) counts.set(name, (counts.get(name) ?? 0) + 1);
  return grid.columns.map((original, i) => {
    const type = types.get(original) ?? "";
    const field = metadata.get(original);
    let name = original;
    if (name && (counts.get(name) ?? 0) > 1) {
      do { name += " [" + (i + 1) + "]"; } while (reserved.has(name));
      reserved.add(name);
    }
    if (format === "sql" && (field?.computed || field?.identityAlways)) {
      const kind = field.computed ? "Coluna calculada" : "Identidade GENERATED ALWAYS";
      return { name, type, generated: true, reason: kind + ". Disponível somente para CSV." };
    }
    if (grid.rows.some(row => incomplete(row[i]))) {
      return { name, type, reason: "A amostra contém um valor abreviado ou indisponível." };
    }
    return { name, type };
  });
}

function quoted(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}

function literal(value: string | null, type: string) {
  if (value === null) return "NULL";
  // Keep the decimal spelling sent by Firebird, including scale and INT128.
  if (/^(?:SMALLINT|INTEGER|BIGINT|INT128|NUMERIC|DECIMAL|FLOAT|DOUBLE PRECISION|DECFLOAT)\b/i.test(type) &&
      /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) return value;
  if (type === "BOOLEAN" && /^(?:TRUE|FALSE)$/i.test(value)) return value.toUpperCase();
  return "'" + value.replaceAll("'", "''") + "'";
}

// The mapped DML generator checks types and complete keys separately.
export { incomplete as incompleteSample, quoted as quoteIdentifier, literal as sqlLiteral };

function formula(value: string) {
  return /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(value) && !/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value);
}

export function exportRows({ name, grid, fields, tableFields, columns: requested, format = "sql", header = true, delimiter = ";" }: ExportOptions): ExportResult {
  if (!grid.rows.length) return { ok: false, message: "Nenhum registro para exportar." };
  const available = exportColumns(grid, fields, tableFields, format);
  const columns = requested ?? available.filter(column => !column.generated).map(column => column.name);
  if (available.length && available.every(column => column.generated)) {
    return { ok: false, message: "A amostra contém apenas colunas geradas pelo banco. Selecione CSV para exportá-las." };
  }
  if (!columns.length) return { ok: false, message: "Selecione pelo menos uma coluna." };
  if (!name || name.includes("\0") || columns.some(column => !column || column.includes("\0")) ||
      new Set(columns).size !== columns.length || (format === "sql" && new Set(grid.columns).size !== grid.columns.length)) {
    return { ok: false, message: "Nome de objeto ou coluna inválido ou repetido." };
  }
  const positions = new Map(available.map((column, i) => [column.name, i]));
  const selected = columns.map(column => positions.get(column) ?? -1);
  for (const index of selected) {
    const column = available[index];
    if (!column) return { ok: false, message: "Uma coluna não pertence a esta amostra." };
    if (column.reason) return { ok: false, message: column.name + " — " + column.reason };
  }

  const names = columns.map(quoted);
  if (format === "csv") {
    // Do not silently change cells or let spreadsheets interpret them as formulas.
    if ((header && columns.some(formula)) || grid.rows.some(row => selected.some(i => formula(row[i] ?? "")))) {
      return { ok: false, message: "A seleção contém texto que pode virar fórmula na planilha. Use SQL ou desmarque a coluna." };
    }
    const lines = header ? [names.join(delimiter)] : [];
    for (const row of grid.rows) {
      lines.push(selected.map(i => row[i] === null ? "\\N" : quoted(row[i])).join(delimiter));
    }
    return { ok: true, text: lines.join("\r\n") + "\r\n" };
  }

  const insert = "INSERT INTO " + quoted(name) + " (" + names.join(", ") + ") VALUES (";
  const lines = grid.rows.map(row => insert + selected.map(i => literal(row[i], available[i].type)).join(", ") + ");");
  if (tableFields?.some(field => field.identity && !field.identityAlways && columns.includes(field.name))) {
    lines.unshift("-- Identidade BY DEFAULT preservada. Reinicie a sequência de identidade no destino após a importação para evitar colisões.");
  }
  if (tableFields?.some(field => field.identityAlways)) {
    lines.unshift("-- Identidade GENERATED ALWAYS omitida. O destino gerará novas chaves. Revise os relacionamentos antes de importar.");
  }
  const scope = grid.truncated ? " Há mais registros no banco." : "";
  lines.unshift("-- Amostra de " + grid.rows.length + " registro(s), " + selected.length + " de " + grid.columns.length + " coluna(s)." + scope);
  return { ok: true, text: lines.join("\n") + "\n" };
}
