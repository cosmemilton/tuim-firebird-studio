export type PlanNode = {
  id: string;
  label: string;
  detail: string;
  kind: 'index' | 'scan' | 'sort' | 'join' | 'other';
  children: PlanNode[];
};

const maxChars = 64 * 1024;
const maxNodes = 512;
const maxLevels = 32;

// Firebird emits headings without arrows, followed by indented operators.
// Labels are for presentation only. The optimizer's text stays in detail.
const heading = /^(?:Select Expression|Sub-query)(?: \(.*\))?$/i;
const operators: [RegExp, PlanNode['kind'], string][] = [
  [/^Select Expression\b/i, 'other', 'Consulta'],
  [/^Sub-query\b/i, 'other', 'Subconsulta'],
  [/^First N Records\b/i, 'other', 'Limite de linhas'],
  [/^Skip N Records\b/i, 'other', 'Deslocamento'],
  [/^Filter\b/i, 'other', 'Filtro'],
  [/^Table .+ Full Scan\b/i, 'scan', 'Varredura completa'],
  [/^Table .+ Access By ID\b/i, 'other', 'Acesso por ID'],
  [/^Index .+ Unique Scan\b/i, 'index', 'Busca única por índice'],
  [/^Index .+ Full Scan\b/i, 'index', 'Varredura do índice'],
  [/^Index .+ Scan\b/i, 'index', 'Busca por índice'],
  [/^Bitmap And\b/i, 'other', 'Interseção de mapas de bits'],
  [/^Bitmap Or\b/i, 'other', 'União de mapas de bits'],
  [/^Bitmap\b/i, 'other', 'Mapa de bits'],
  [/^Unique Sort\b/i, 'sort', 'Ordenação sem duplicatas'],
  [/^Sort\b/i, 'sort', 'Ordenação'],
  [/^Nested Loop Join\b/i, 'join', 'Junção por laços aninhados'],
  [/^Hash Join\b/i, 'join', 'Junção por hash'],
  [/^Merge Join\b/i, 'join', 'Junção por mesclagem'],
  [/^Aggregate\b/i, 'other', 'Agregação'],
  [/^Recursive Union\b/i, 'other', 'União recursiva'],
  [/^Union\b/i, 'other', 'União'],
  [/^Window\b/i, 'other', 'Janela'],
  [/^Record Buffer\b/i, 'other', 'Armazenamento temporário'],
  [/^Refetch\b/i, 'other', 'Releitura'],
  [/^Singularity Check\b/i, 'other', 'Verificação de linha única'],
  [/^Procedure .+ Scan\b/i, 'other', 'Leitura de procedure'],
];

export function parseFirebirdPlan(raw: string): PlanNode[] {
  if (typeof raw !== 'string' || !raw.length || raw.length > maxChars || !raw.isWellFormed() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u2028\u2029]/.test(raw)) return [];

  const roots: PlanNode[] = [], stack: PlanNode[] = [];
  let base: string | undefined, unit: string | undefined;
  let count = 0, hasOperator = false, needsChild = false;
  for (const line of raw.split(/\r\n|\n|\r/)) {
    if (!line.trim()) continue;
    if (++count > maxNodes) return [];
    const parts = /^([ \t]*)(->[ \t]+)?([A-Za-z].*)$/.exec(line);
    if (!parts) return [];
    const [, indent, arrow, content] = parts;
    const detail = content.trimEnd();
    // Ignore words and arrows inside delimited identifiers when recognizing an
    // operator. A broken quote or another step on this line is ambiguous.
    const operation = detail.replace(/"(?:""|[^"])*"/g, '#');
    if (operation.includes('"') || operation.includes('->') || /^PLAN\b/i.test(operation)) return [];
    const isHeading = heading.test(operation);
    if (!arrow && !isHeading) return [];

    base ??= indent;
    if (!indent.startsWith(base)) return [];
    const relative = indent.slice(base.length);
    if (relative.includes(' ') && relative.includes('\t')) return [];
    if (relative) unit ??= relative;
    const depth = unit ? relative.length / unit.length : 0;
    if (!Number.isInteger(depth) || depth >= maxLevels || depth > stack.length ||
        (unit && relative !== unit.repeat(depth))) return [];
    if ((!arrow && depth !== 0) || (needsChild && depth !== stack.length)) return [];

    const match = operators.find(([pattern]) => pattern.test(operation));
    if (arrow && !isHeading && match) hasOperator = true;
    const node: PlanNode = {
      id:'plan-' + count, label:match?.[2] ?? 'Operação', detail,
      kind:match?.[1] ?? 'other', children:[],
    };
    if (depth === 0) roots.push(node);
    else stack[depth - 1].children.push(node);
    stack.length = depth;
    stack.push(node);
    needsChild = isHeading;
  }
  return hasOperator && !needsChild ? roots : [];
}
