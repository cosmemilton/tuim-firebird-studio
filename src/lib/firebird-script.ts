import type { FirebirdExportField, FirebirdExportTarget, FirebirdGrid } from './firebird-catalog';
import { incompleteSample, quoteIdentifier, sqlLiteral } from './firebird-export';

export type ScriptMode = 'insert' | 'update' | 'upsert';
export type ScriptMapping = { source: number; target: string; write: boolean; match: boolean };
type ScriptInput = { mode: ScriptMode; grid: FirebirdGrid; target: FirebirdExportTarget; mapping: ScriptMapping[] };
type Failure = { ok: false; message: string };
type Result = { ok: true; text: string } | Failure;
type Field = FirebirdExportField;
type Scalar =
  | { kind:'number'; scale:number; min:bigint; max:bigint }
  | { kind:'text'; length:number; charset:string }
  | { kind:'BOOLEAN' | 'DATE' | 'TIME' | 'TIMESTAMP' };

const fail = (message: string): Failure => ({ ok:false, message });
const integerBits = new Map([['SMALLINT', 16], ['INTEGER', 32], ['BIGINT', 64], ['INT128', 128]]);

function scalar(field: Field): Scalar | undefined {
  if (typeof field.type !== 'string') return;
  const type = field.type.toUpperCase();
  const bits = integerBits.get(type);
  if (bits) {
    const n = 1n << BigInt(bits - 1);
    return { kind:'number', min:-n, max:n - 1n, scale:0 };
  }
  const decimal = /^(?:NUMERIC|DECIMAL)\((\d{1,2}), *(\d{1,2})\)$/.exec(type);
  if (decimal) {
    const precision = Number(decimal[1]), scale = Number(decimal[2]);
    if (!precision || precision > 38 || scale > precision) return;
    const max = 10n ** BigInt(precision) - 1n;
    return { kind:'number', min:-max, max, scale };
  }
  const text = /^(?:CHAR|VARCHAR)\(([1-9]\d{0,4})\)$/.exec(type);
  if (text && field.charset && field.charset !== 'OCTETS' && Number(text[1]) <= 32767) {
    return { kind:'text', length:Number(text[1]), charset:field.charset };
  }
  if (type === 'DATE' || type === 'TIME' || type === 'TIMESTAMP' || type === 'BOOLEAN') return { kind:type };
}

export function scriptCompatibility(source: Field | undefined, target: Field): string | undefined {
  if (!source) return 'Sem metadados de origem. Atualize a consulta.';
  if (target.computed) return 'O destino é uma coluna calculada.';
  const a = scalar(source), b = scalar(target);
  if (!a || !b) return 'O tipo não tem representação exata disponível para o script.';
  if (a.kind !== b.kind) return 'Tipos de origem e destino incompatíveis.';
  if (a.kind === 'number' && b.kind === 'number') {
    const factor = 10n ** BigInt(Math.max(0, b.scale - a.scale));
    if (a.scale > b.scale || a.min * factor < b.min || a.max * factor > b.max) {
      return 'O tipo de destino pode perder precisão, escala ou faixa numérica.';
    }
  }
  if (a.kind === 'text' && b.kind === 'text') {
    if (a.length > b.length) return 'O comprimento de destino é menor que o de origem.';
    if (a.charset !== b.charset && b.charset !== 'UTF8' && !['ASCII','NONE'].includes(a.charset) &&
        !(a.charset === 'UTF8' && b.charset === 'WIN1252')) return 'Charsets incompatíveis para a transferência.';
  }
  return undefined;
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Canonical forms are used only to compare keys. Render the original spelling
// in SQL so large integers, decimal scale and zero-padded strings survive.
function canonical(value: string, type: Scalar): string | undefined {
  if (type.kind === 'number') {
    const parts = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value);
    const fraction = parts?.[3] ?? '';
    if (!parts || fraction.length > type.scale) return;
    const number = BigInt(parts[1] + parts[2] + fraction.padEnd(type.scale, '0'));
    return number >= type.min && number <= type.max ? String(number) : undefined;
  }
  if (type.kind === 'text') {
    if (Array.from(value).length > type.length) return;
    if (['ASCII','NONE'].includes(type.charset) && /[^\x00-\x7f]/.test(value)) return;
    if (type.charset === 'WIN1252' && /[^\x00-\x7f\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/u.test(value)) return;
    return value.replace(/ +$/, '');
  }
  if (type.kind === 'BOOLEAN') return /^(?:TRUE|FALSE)$/i.test(value) ? value.toUpperCase() : undefined;
  if (type.kind === 'DATE') return validDate(value) ? value : undefined;
  if (type.kind === 'TIMESTAMP' && (!validDate(value.slice(0, 10)) || value[10] !== ' ')) return;
  const start = type.kind === 'TIME' ? 0 : 11;
  const time = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,4}))?$/.exec(value.slice(start));
  if (time) return value.slice(0, start + 8) + '.' + (time[2] ?? '').padEnd(4, '0');
}

function validName(name: string) {
  return typeof name === 'string' && name.isWellFormed() && name.length > 0 && name.trimEnd() === name && Array.from(name).length <= 63 &&
    !/[\x00-\x1f\x7f\u0085\u2028\u2029]/.test(name);
}

function declaredKeys(target: FirebirdExportTarget) {
  const primary = target.fields.filter(field => field.primary).map(field => field.name);
  return [primary, ...target.uniqueKeys].filter(key => key.length && new Set(key).size === key.length);
}

type Binding = {
  index:number; name:string; field:Field; input:Scalar; output:Scalar; match:boolean; write:boolean;
};

type ColumnSelection = {
  bindings: Binding[];
  assigned: Set<string>;
  matches: Set<string>;
};
type ScriptPlan = {
  bindings: Binding[];
  writes: Binding[];
  assigned: Set<string>;
  checked: { key: string[]; seen: Set<string> }[];
  keyFields: Set<string>;
};

function prepareColumns({ mode, grid, target, mapping }: ScriptInput): ColumnSelection | Failure {
  if (!['insert','update','upsert'].includes(mode)) return fail('Escolha um modo de geração de script.');
  if (!grid.rows.length) return fail('Nenhum registro para exportar.');
  if (grid.rows.length > 50 || grid.columns.length > 128 || grid.rows.some(row => row.length !== grid.columns.length)) {
    return fail('A amostra está incompleta ou excede os limites da grade.');
  }
  const sources = grid.sourceFields;
  if (!sources || sources.length !== grid.columns.length || grid.columns.some((name, i) => !validName(name) || sources[i]?.name !== name) ||
      new Set(grid.columns).size !== grid.columns.length) return fail('Confira as colunas e os metadados da origem.');
  const fields = new Map(target.fields.map(field => [field.name, field]));
  if (!validName(target.name) || !fields.size || fields.size !== target.fields.length || target.fields.some(field => !validName(field.name))) {
    return fail('Confira o nome da tabela e as colunas de destino.');
  }
  return bindColumns(mode, mapping, sources, fields);
}

function bindColumns(mode: ScriptMode, mapping: ScriptMapping[], sources: Field[], fields: Map<string, Field>): ColumnSelection | Failure {
  const bindings: Binding[] = [];
  const used = new Set<number>(), assigned = new Set<string>(), matches = new Set<string>();
  for (const item of mapping) {
    const match = mode !== 'insert' && item.match;
    if (!item.write && !match) continue;
    const field = fields.get(item.target);
    if (!field || !Number.isInteger(item.source) || !sources[item.source]) return fail('Escolha uma origem e um destino para cada campo selecionado.');
    if (used.has(item.source) || assigned.has(item.target)) return fail('Uma coluna de origem ou destino está repetida no mapeamento.');
    if (match && item.write && mode === 'update') return fail('Retire a chave de busca do SET do UPDATE.');
    if (match && !item.write && mode === 'upsert') return fail('Inclua todas as colunas de MATCHING nos valores do INSERT.');
    if (item.write && field.identityAlways) return fail('Uma identidade GENERATED ALWAYS só pode identificar linhas no WHERE do UPDATE.');
    const source = sources[item.source];
    const reason = scriptCompatibility(source, field);
    if (reason) return fail(field.name + ' — ' + reason);
    const input = scalar(source)!, output = scalar(field)!;
    used.add(item.source);
    assigned.add(field.name);
    if (match) matches.add(field.name);
    bindings.push({ index:item.source, name:quoteIdentifier(field.name), field, input, output, match, write:item.write });
  }
  return { bindings, assigned, matches };
}

function planWrites(mode: ScriptMode, target: FirebirdExportTarget, selection: ColumnSelection): ScriptPlan | Failure {
  const { bindings, assigned, matches } = selection;
  const keys = declaredKeys(target);
  if (mode !== 'insert' && !keys.some(key => key.length === matches.size && key.every(name => matches.has(name)))) {
    return fail('Selecione uma chave primária ou única completa para identificar cada registro.');
  }
  const writes = bindings.filter(item => item.write);
  if (!writes.length) return fail('Selecione pelo menos uma coluna para gravar.');
  if (mode !== 'insert' && writes.some(item => item.field.primary && !item.match)) {
    return fail('A chave primária não pode ser alterada na atualização.');
  }
  if (mode !== 'update') {
    const missing = target.fields.find(field => (field.required || field.primary) && !field.hasDefault &&
      !field.identity && !field.computed && !assigned.has(field.name));
    if (missing) return fail('Inclua a coluna obrigatória ' + missing.name + ' no INSERT.');
  }

  // For an insert, check every fully supplied PK/UNIQUE in the sample. A
  // nullable UNIQUE with a NULL part is not evidence of a duplicate.
  const checked = (mode === 'update' ? [[...matches]] : keys.filter(key => key.every(name => assigned.has(name))))
    .map(key => ({ key, seen:new Set<string>() }));
  const keyFields = new Set(checked.flatMap(item => item.key));
  for (const { field, output } of bindings) {
    if (keyFields.has(field.name) && output.kind === 'text' && field.collation !== output.charset) {
      return fail('A chave textual exige collation binária conhecida para verificar duplicatas.');
    }
  }
  return { bindings, writes, assigned, checked, keyFields };
}

function scriptHeader({ mode, grid, target }: ScriptInput, { bindings, writes, assigned }: ScriptPlan) {
  const lines = ['-- Amostra de ' + grid.rows.length + ' registro(s), ' + bindings.length + ' de ' + grid.columns.length +
    ' coluna(s).' + (grid.truncated ? ' Há mais registros no banco.' : '')];
  if (mode !== 'update' && writes.some(binding => binding.field.identity)) {
    lines.push('-- Identidade BY DEFAULT preservada. Revise a sequência no destino antes de importar.');
  }
  if (mode !== 'update' && target.fields.some(field => field.identity && !assigned.has(field.name))) {
    lines.push('-- O destino gerará novas identidades. Revise os relacionamentos antes de importar.');
  }
  return lines;
}

function encodeRow(mode: ScriptMode, { bindings, keyFields }: ScriptPlan, row: FirebirdGrid['rows'][number], rowNumber: number) {
  const values: string[] = [], conditions: string[] = [];
  const keyValues = new Map<string, string>();
  for (const binding of bindings) {
    const { field, name, match, write } = binding;
    const value = row[binding.index];
    const location = 'Linha ' + rowNumber + ', coluna ' + field.name + '. ';
    if (value === null) {
      if (match || field.required || field.primary || field.identity) return fail(location + 'O valor não pode ser NULL.');
    } else {
      if (typeof value !== 'string' || incompleteSample(value) || !value.isWellFormed() || value.includes('\uFFFD')) {
        return fail(location + 'Valor abreviado ou indisponível.');
      }
      const normalized = canonical(value, binding.output);
      if (normalized === undefined || canonical(value, binding.input) === undefined) {
        return fail(location + 'Valor fora do tipo, tamanho ou charset permitido.');
      }
      if (keyFields.has(field.name)) keyValues.set(field.name, normalized);
    }
    const literal = sqlLiteral(value, field.type);
    if (match) conditions.push(name + ' = ' + literal);
    if (write) values.push(mode === 'update' ? name + ' = ' + literal : literal);
  }
  return { values, conditions, keyValues };
}

function checkDuplicateKeys(checked: ScriptPlan['checked'], keyValues: Map<string, string>, rowNumber: number) {
  for (const { key, seen } of checked) {
    if (!key.every(name => keyValues.has(name))) continue;
    const token = JSON.stringify(key.map(name => keyValues.get(name)));
    if (seen.has(token)) return fail('Chave repetida na linha ' + rowNumber + '. Revise os campos da chave.');
    seen.add(token);
  }
}

export function generateScript(input: ScriptInput): Result {
  const { mode, grid, target } = input;
  const selection = prepareColumns(input);
  if ('message' in selection) return selection;
  const plan = planWrites(mode, target, selection);
  if ('message' in plan) return plan;

  const table = quoteIdentifier(target.name);
  const columns = plan.writes.map(binding => binding.name).join(', ');
  const matching = plan.bindings.filter(binding => binding.match).map(binding => binding.name).join(', ');
  const lines = scriptHeader(input, plan);
  for (const [index, row] of grid.rows.entries()) {
    const rowNumber = index + 1;
    const encoded = encodeRow(mode, plan, row, rowNumber);
    if ('message' in encoded) return encoded;
    const duplicate = checkDuplicateKeys(plan.checked, encoded.keyValues, rowNumber);
    if (duplicate) return duplicate;

    const values = encoded.values.join(', ');
    if (mode === 'update') {
      lines.push('UPDATE ' + table + ' SET ' + values + ' WHERE ' + encoded.conditions.join(' AND ') + ';');
    } else {
      const operation = mode === 'upsert' ? 'UPDATE OR INSERT' : 'INSERT';
      const match = mode === 'upsert' ? ' MATCHING (' + matching + ')' : '';
      lines.push(operation + ' INTO ' + table + ' (' + columns + ') VALUES (' + values + ')' + match + ';');
    }
  }
  return { ok:true, text:lines.join('\n') + '\n' };
}
