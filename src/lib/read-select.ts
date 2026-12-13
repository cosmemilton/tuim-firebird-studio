import type { FirebirdCatalog, FirebirdObjectRef, FirebirdRowOptions } from "./firebird-catalog";

/** Parse the editor grammar without requiring an attachment or a catalog. */
export function parseReadSelect(source: string): { name: string; options: FirebirdRowOptions } {
  if (source.length > 4096) throw new Error("A consulta excede 4096 caracteres.");
  const tokens: string[] = [];
  const token = /\s+|"(?:""|[^"])*"|'(?:''|[^'])*'|[A-Za-z_][A-Za-z_0-9$]*|-?\d+(?:\.\d+)?|[*,=;]/gy;
  let offset = 0;
  while (offset < source.length) {
    const part = token.exec(source);
    if (!part) throw new Error("Caractere fora da sintaxe de consulta disponível.");
    if (part[0].trim()) tokens.push(part[0]);
    offset = token.lastIndex;
  }
  let cursor = 0;
  function accept(expected: string) {
    if (tokens[cursor]?.toUpperCase() !== expected) return false;
    cursor++;
    return true;
  }
  function requireKeyword(expected: string) {
    if (!accept(expected)) throw new Error("Esperado " + expected + " na consulta de leitura.");
  }
  function identifier() {
    const name = tokens[cursor++];
    if (name?.startsWith('"') && name.length > 2) return name.slice(1, -1).replaceAll('""', '"');
    if (name && /^[A-Z_][A-Z_0-9$]*$/i.test(name)) return name.toUpperCase();
    throw new Error("Informe um nome de tabela, view ou coluna.");
  }
  requireKeyword("SELECT");
  const options: FirebirdRowOptions = {};
  if (accept("FIRST")) {
    const value = tokens[cursor++];
    if (!/^\d+$/.test(value ?? "") || +value < 1 || +value > 50) throw new Error("Use FIRST com um limite de 1 a 50.");
    options.first = Number(value);
  }
  if (!accept("*")) {
    options.columns = [identifier()];
    while (accept(",")) options.columns.push(identifier());
  }
  requireKeyword("FROM");
  const name = identifier();
  if (accept("WHERE")) {
    const column = identifier();
    if (accept("IS")) {
      requireKeyword("NULL");
      options.where = { column, value: null };
    } else {
      requireKeyword("=");
      const literal = tokens[cursor++];
      if (literal?.startsWith("'")) options.where = { column, value: literal.slice(1, -1).replaceAll("''", "'") };
      else if (literal && /^-?\d+(\.\d+)?$/.test(literal)) options.where = { column, value: literal };
      else throw new Error("Use um número, texto entre aspas simples ou IS NULL na condição.");
    }
  }
  if (accept("ORDER")) {
    requireKeyword("BY");
    const column = identifier();
    const descending = accept("DESC");
    if (!descending) accept("ASC");
    options.order = { column, descending };
  }
  accept(";");
  if (cursor !== tokens.length) throw new Error("Use um SELECT por execução e confira as cláusulas disponíveis.");
  return { name, options };
}

export function readSelect(source: string, catalog: FirebirdCatalog): { object: FirebirdObjectRef; options: FirebirdRowOptions } {
  const { name, options } = parseReadSelect(source);
  const relation = catalog.groups.find(group => (group.kind === "table" || group.kind === "view") && group.names.includes(name));
  if (!relation) throw new Error("A tabela ou view não está no catálogo desta conexão.");
  return { object: { kind: relation.kind, name }, options };
}
