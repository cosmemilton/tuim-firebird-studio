import { firebirdCategories, objectTypeLabel } from './firebird-catalog';
import type { ComparisonItem, FirebirdComparison } from './firebird-compare';

export const presenceLabel = { first:'Só no primeiro', second:'Só no segundo', both:'Em ambos' } as const;

export function changedColumns(columns: ComparisonItem[]): ComparisonItem[] {
  return columns.filter(item => item.kind === 'column' &&
    (item.presence !== 'both' || item.typeFirst !== item.typeSecond));
}

// Even a friendly display name can be a pasted connection string. Omit the
// whole value instead of disclosing its basename or other fragments.
const connectionData = /[\\/@:=]|(?:\d{1,3}\.){3}\d{1,3}|\b(?:localhost|sysdba)\b|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i;
const credentials = /\b(?:password|passwd|pwd|senha|bearer|token|secret|api[ _-]?key|username|host|server|dsn)\s+\S|\b(?:gh[pousr]_|sk-)[\w-]{20,}|PRIVATE KEY/i;
const statement = /\b(?:select|delete|insert|update|alter|create|drop|execute|grant|revoke|connect|set role)\s+\S/i;

function displayName(value: string): string {
  const omitted = '[nome omitido]';
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed()) return omitted;
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replaceAll('|', '¦');
  const check = text.normalize('NFKC');
  if (connectionData.test(check) || credentials.test(check) || statement.test(check)) return omitted;
  return text;
}

function typeLabel(value?: string) {
  if (value === undefined) return '—';
  // Only the type descriptor is part of a comparison, never a default or DDL.
  return typeof value === 'string' && /^(?:SMALLINT|INTEGER|BIGINT|INT128|QUAD|FLOAT|DOUBLE PRECISION|BOOLEAN|DATE|(?:TIME|TIMESTAMP)(?: WITH TIME ZONE)?|(?:CHAR|VARCHAR|CSTRING|DECFLOAT)\(\d+\)|(?:NUMERIC|DECIMAL)\(\d+, *\d+\)|BLOB(?: SUB_TYPE (?:TEXT|-?\d+))?|Tipo \d+)(?: \[Array\])?$/i.test(value)
    ? value : '[tipo omitido]';
}

export function comparisonReport(firstName: string, secondName: string, result: FirebirdComparison,
  items: ComparisonItem[], differences: boolean, hasSearch: boolean): string {
  const filters = [differences && 'Só diferenças', hasSearch && 'Busca por nome ou tipo ativa'].filter(Boolean);
  const lines = [
    'Comparação de estrutura',
    'Primeiro banco: ' + displayName(firstName),
    'Segundo banco: ' + displayName(secondName),
    'Filtros do inventário: ' + (filters.join(' · ') || 'nenhum'),
    'O inventário compara objetos por nome e tipo. Nas colunas, apenas diferenças de nome ou tipo são listadas.',
  ];
  if (result.partial) {
    const groups = result.incompleteKinds.filter(kind => Object.hasOwn(firebirdCategories, kind))
      .map(kind => firebirdCategories[kind]);
    lines.push('Comparação parcial' + (groups.length ? ' (' + groups.join(', ') + ')' : '') + '. Ausências incertas foram omitidas.',
      'Limites por banco: até 1.000 objetos por categoria e 4.096 colunas por tabela.');
  }

  // Use all filtered entries, independently of pagination in the visible grid.
  const inventory: string[] = [];
  for (const item of items) {
    if (item.kind === 'column' || !Object.hasOwn(firebirdCategories, item.kind) || !Object.hasOwn(presenceLabel, item.presence)) continue;
    inventory.push([objectTypeLabel(item.kind), displayName(item.name), presenceLabel[item.presence]].join(' | '));
  }
  lines.push('', 'Inventário de objetos (' + inventory.length + ')');
  if (inventory.length) lines.push('Tipo | Objeto | Presença', ...inventory);
  else lines.push('Nenhum objeto listado para os filtros atuais.');

  lines.push('', 'Diferenças de colunas');
  if (!result.table) lines.push('Nenhuma tabela em comum selecionada.');
  else {
    const changed = changedColumns(result.columns);
    lines.push('Tabela em comum: ' + displayName(result.table));
    if (!changed.length) lines.push('Nenhuma diferença de nome ou tipo nas colunas listadas.');
    else {
      lines.push('Coluna | Tipo no primeiro | Tipo no segundo | Presença');
      for (const column of changed) {
        if (!Object.hasOwn(presenceLabel, column.presence)) continue;
        lines.push([displayName(column.name), column.presence === 'second' ? '—' : typeLabel(column.typeFirst),
          column.presence === 'first' ? '—' : typeLabel(column.typeSecond), presenceLabel[column.presence]].join(' | '));
      }
    }
  }
  return lines.join('\r\n') + '\r\n';
}
