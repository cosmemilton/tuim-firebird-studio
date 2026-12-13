import type { ProcedureLocal, ProcedureParam, ProcedureSnapshot } from "./firebird-procedure";
import { formatType, parseType } from "./procedure-types";

export type LocalRow = { param: ProcedureParam; origin?: ProcedureLocal };

// The list only appends or deletes. Keep the source span even across a rename,
// and use row identity on deletion so equal-looking declarations cannot swap.
export function updateLocals(previous: LocalRow[], next: ProcedureParam[]): LocalRow[] {
  return next.map((param, i) => {
    const prior = previous.length > next.length ? previous.find(r => r.param === param) : previous[i];
    return {param, origin: prior?.origin};
  });
}

function declaration(p: ProcedureParam) {
  const parsed = parseType(p.type);
  const type = parsed.collation ? formatType({...parsed, collation:""}) : p.type;
  return "DECLARE VARIABLE " + p.name + " " + type + (p.notNull ? " NOT NULL" : "") +
    (parsed.collation ? " COLLATE " + parsed.collation : "") +
    (p.defaultValue !== null ? " = " + p.defaultValue : "") + ";";
}

export function sameParameter(a: ProcedureParam, b: ProcedureParam) {
  return a.name === b.name && a.type === b.type && a.notNull === b.notNull && a.defaultValue === b.defaultValue;
}

export function renderLocals(snapshot: ProcedureSnapshot, rows: LocalRow[]) {
  const source = snapshot.draft.declarations;
  const byOrigin = new Map(rows.map(r => [r.origin, r.param]));
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  let cursor = 0, result = "";
  for (const original of snapshot.locals) {
    result += source.slice(cursor, original.start);
    const next = byOrigin.get(original);
    const changed = !next || !sameParameter(next, original.param);
    if (original.hasComments && changed)
      throw new Error("A variável tem comentário interno. Preserve a declaração original.");
    if (next) result += changed ? declaration(next) : source.slice(original.start, original.end);
    cursor = original.end;
  }
  // Preserve comments, indentation and line endings between untouched spans.
  result += source.slice(cursor);
  const appended = rows.filter(row => !row.origin);
  if (appended.length) {
    if (result && !/[\n\r]\s*$/.test(result)) result += newline;
    result += appended.map(row => declaration(row.param)).join(newline) + newline;
  }
  return result;
}
