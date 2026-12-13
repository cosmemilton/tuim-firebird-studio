export type TypeFields = {
  kind: string;
  length: string;
  precision: string;
  scale: string;
  charset: string;
  collation: string;
  domain: string;
  table: string;
  column: string;
  segment: string;
};

// The worker independently validates and prepares the definition on Firebird 3.
export const typeOptions = [
  "INTEGER", "SMALLINT", "BIGINT", "NUMERIC", "DECIMAL", "FLOAT", "DOUBLE PRECISION",
  "VARCHAR", "CHAR", "BLOB", "BLOB SUB_TYPE TEXT", "DATE", "TIME", "TIMESTAMP", "BOOLEAN",
  "Domínio", "TYPE OF", "TYPE OF COLUMN",
];

// A domain may itself be named after a SQL keyword. Quote ambiguous names
// before offering the catalog entry in a type declaration.
const ambiguous = new Set([...typeOptions, "INT", "TYPE", "COLUMN", "DOUBLE", "BEGIN", "END",
  "DECLARE", "CURSOR", "PROCEDURE", "FUNCTION", "EXTERNAL", "EXECUTE", "BLOCK", "STATEMENT",
  "SET", "TERM", "GRANT", "REVOKE", "CREATE", "DROP", "ALTER", "RECREATE", "NOT", "NULL",
  "DEFAULT", "COLLATE", "AS", "RETURNS", "SUSPEND", "AUTONOMOUS"]);

export function catalogIdentifier(name: string) {
  return /^[A-Z][A-Z0-9_$]{0,30}$/.test(name) && !ambiguous.has(name)
    ? name : '"' + name.replaceAll('"','""') + '"';
}

// Keep delimited identifiers as SQL tokens. A quoted domain containing a dot,
// space or keyword must never be split into a relation and a column.
export function parseType(value: string): TypeFields {
  const parts = value.match(/"(?:""|[^"])*"|[^\s",().]+|[(),.]/g) ?? [];
  const take = () => parts.shift() ?? "";
  const keyword = (s: string) => s.toUpperCase();
  const pop = (s: string) => {
    if (keyword(parts[0] ?? "") !== s) return false;
    take();
    return true;
  };
  const head = take();
  const field: TypeFields = {
    kind: keyword(head), length:"", precision:"", scale:"", charset:"", collation:"",
    domain:"", table:"", column:"", segment:"",
  };
  if (!head || head === "Domínio") field.kind = head;
  else if (field.kind === "TYPE" && pop("OF")) {
    if (pop("COLUMN")) {
      field.kind = "TYPE OF COLUMN";
      field.table = take();
      pop(".");
      field.column = take();
    } else {
      field.kind = "TYPE OF";
      field.domain = take();
    }
  } else if (field.kind === "DOUBLE" && pop("PRECISION")) field.kind = "DOUBLE PRECISION";
  else if (field.kind === "INT") field.kind = "INTEGER";
  else if (field.kind === "BLOB") {
    if (pop("SUB_TYPE")) {
      const sub = keyword(take());
      if (["TEXT","1"].includes(sub)) field.kind = "BLOB SUB_TYPE TEXT";
    }
    if (pop("SEGMENT") && pop("SIZE")) field.segment = take();
  } else if (["CHAR","VARCHAR"].includes(field.kind)) {
    if (pop("(")) {
      if (parts[0] !== ")") field.length = take();
      pop(")");
    }
  } else if (["DECIMAL","NUMERIC"].includes(field.kind)) {
    if (pop("(")) {
      if (parts[0] !== "," && parts[0] !== ")") field.precision = take();
      if (pop(",")) {
        if (parts[0] !== ")") field.scale = take();
      } else field.scale = "0";
      pop(")");
    }
  } else if (!typeOptions.includes(field.kind)) {
    field.kind = "Domínio";
    field.domain = head;
  }
  const displayId = (s:string) => s.replace(/^"([A-Z][A-Z0-9_$]*)"$/, "$1");
  if (pop("CHARACTER") && pop("SET")) field.charset = displayId(take());
  if (pop("COLLATE")) field.collation = displayId(take());
  return field;
}

export function formatType(t: TypeFields): string {
  let result = t.kind;
  switch (t.kind) {
    case "Domínio": result = t.domain; break;
    case "TYPE OF": result += " " + t.domain; break;
    case "TYPE OF COLUMN": result += " " + t.table + "." + t.column; break;
    case "VARCHAR": case "CHAR": result += "(" + t.length + ")"; break;
    case "NUMERIC": case "DECIMAL": result += "(" + t.precision + ", " + (t.scale || "0") + ")"; break;
    case "BLOB": case "BLOB SUB_TYPE TEXT":
      if (t.segment) result += " SEGMENT SIZE " + t.segment;
      break;
  }
  if (["CHAR", "VARCHAR", "BLOB SUB_TYPE TEXT"].includes(t.kind) && t.charset)
    result += " CHARACTER SET " + t.charset;
  if (["CHAR","VARCHAR","BLOB SUB_TYPE TEXT","Domínio","TYPE OF","TYPE OF COLUMN"].includes(t.kind) && t.collation)
    result += " COLLATE " + t.collation;
  return result;
}
