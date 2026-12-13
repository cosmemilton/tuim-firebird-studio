'use strict';

const { issue, ident } = require('./firebird-catalog-types.cjs');

function userObject(value, major) {
  const quoted = ident(value, major);
  if (/^RDB\$/i.test(value)) issue('O prefixo RDB$ é reservado. Escolha outro nome para a sequência ou o trigger.');
  return quoted;
}

function upperBound(field) {
  if (field.identity != null && field.identity !== false) issue('A coluna já possui identidade nativa.');
  if (field.calculated || field.computed || field.dimensions) issue('Colunas calculadas ou de matriz não admitem autoincremento.');
  if (field.hasDefault || field.defaultSource || field.effectiveDefault ||
      field.localDefault != null || field.domainDefault != null) {
    issue('Há um valor padrão local ou herdado. Remova-o antes de configurar a geração automática.');
  }
  const type = field.type;
  if (type === 'SMALLINT') return 32767n;
  if (type === 'INTEGER') return 2147483647n;
  if (type === 'BIGINT') return 9223372036854775807n;
  const decimal = typeof type === 'string' && /^(?:NUMERIC|DECIMAL)\(([1-9]|1[0-8])(?:, *0)?\)$/.exec(type);
  if (decimal) return 10n ** BigInt(decimal[1]) - 1n;
  issue('A geração automática exige SMALLINT, INTEGER, BIGINT ou decimal exato de até 18 dígitos e escala zero.');
}

// Bounds are read as decimal text. Converting an ID through Number could make
// two distinct BIGINT values appear to be the same in a review.
function integer(value) {
  if (typeof value === 'bigint' || Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d{1,19}$/.test(value.trim())) return BigInt(value.trim());
  issue('Não foi possível confirmar o valor inteiro no catálogo. Atualize a estrutura e tente novamente.');
}

async function single(query, sql, params = []) {
  const { rows, truncated } = await query(sql, params, 1);
  if (truncated || rows.length > 1) issue('A consulta de autoincremento retornou informações ambíguas.');
  return rows[0];
}

async function checkTriggers(query, table, column, trigger) {
  if (trigger && await single(query, 'SELECT 1 FROM RDB$TRIGGERS WHERE RDB$TRIGGER_NAME = ?', [trigger])) {
    issue('Já existe um trigger com esse nome. Escolha outro nome.');
  }
  // Includes multi-event BEFORE INSERT triggers. Do not guess from source
  // text or replace another trigger, even if the column is only read by it.
  const conflict = await single(query, `SELECT FIRST 1 1 FROM RDB$TRIGGERS t
    WHERE t.RDB$RELATION_NAME = ? AND COALESCE(t.RDB$SYSTEM_FLAG, 0) = 0
      AND t.RDB$TRIGGER_TYPE IN (1, 17, 25, 113)
      AND (t.RDB$TRIGGER_SOURCE IS NULL OR t.RDB$VALID_BLR = 0 OR EXISTS (
        SELECT 1 FROM RDB$DEPENDENCIES d
        WHERE d.RDB$DEPENDENT_TYPE = 2 AND d.RDB$DEPENDENT_NAME = t.RDB$TRIGGER_NAME
          AND d.RDB$DEPENDED_ON_TYPE = 0 AND d.RDB$DEPENDED_ON_NAME = t.RDB$RELATION_NAME
          AND d.RDB$FIELD_NAME = ?))`, [table, column]);
  if (conflict) issue('Há um trigger BEFORE INSERT que usa esta coluna ou que não pôde ser verificado. Revise os triggers antes de continuar.');
}

async function sequenceState(query, major, auto, sequence) {
  const meta = await single(query, `SELECT g.RDB$GENERATOR_ID, COALESCE(g.RDB$SYSTEM_FLAG, 0),
      ${major >= 3 ? 'g.RDB$GENERATOR_INCREMENT' : '1'},
      (SELECT CAST(COUNT(*) AS VARCHAR(24)) FROM RDB$DEPENDENCIES d
        WHERE d.RDB$DEPENDED_ON_TYPE = 14 AND d.RDB$DEPENDED_ON_NAME = g.RDB$GENERATOR_NAME)
    FROM RDB$GENERATORS g WHERE g.RDB$GENERATOR_NAME = ?`, [auto.sequence]);
  if (!auto.reuse) {
    if (meta) issue('Essa sequência já existe. Selecione a opção de reutilização ou informe outro nome.');
    return null;
  }
  if (!meta || integer(meta[1]) !== 0n) issue('Escolha uma sequência de usuário existente. Sequências internas são reservadas.');
  const step = integer(meta[2]);
  if (step < 1n) issue('Escolha uma sequência com incremento positivo.');
  // Zero reads the generator without consuming a value. A reused sequence is
  // never restarted, even if the requested first ID would otherwise collide.
  const current = await single(query, `SELECT CAST(GEN_ID(${sequence}, 0) AS VARCHAR(24)) FROM RDB$DATABASE`);
  return {
    id: integer(meta[0]).toString(),
    step: step.toString(),
    references: integer(meta[3]).toString(),
    current: integer(current?.[0]).toString(),
  };
}

// Called both to review and to re-plan before commit. No statement is run
// here except SELECT. The caller must bind the proof to its schema review.
async function planAuto({ query, table, field, auto, major, isNew }) {
  if (![2, 3, 4, 5].includes(major)) issue('Não foi possível confirmar a versão do Firebird para autoincremento.');
  if (!field || !auto || typeof auto !== 'object' || !['identity', 'sequence'].includes(auto.mode) ||
      Object.keys(auto).some(key => !['mode', 'sequence', 'trigger', 'reuse', 'next'].includes(key)) ||
      (auto.reuse !== undefined && typeof auto.reuse !== 'boolean') || typeof isNew !== 'boolean') {
    issue('Confira a configuração de autoincremento.');
  }
  if (auto.next !== undefined && (typeof auto.next !== 'string' || !/^[1-9]\d{0,18}$/.test(auto.next))) {
    issue('Informe o próximo número como inteiro positivo, sem pontos ou vírgulas.');
  }
  const identity = auto.mode === 'identity';
  if (identity) {
    if (major < 3 || !isNew) issue('Identidade nativa só está disponível para uma coluna nova no Firebird 3 ou superior.');
    if (auto.reuse || auto.sequence !== undefined || auto.trigger !== undefined ||
        (field.domain && !field.domain.startsWith('RDB$'))) {
      issue('Para identidade nativa, use um tipo próprio e deixe a geração a cargo do Firebird.');
    }
  }
  const limit = upperBound(field);
  const relation = ident(table, major);
  const column = ident(field.name, major);
  const sequence = !identity && userObject(auto.sequence, major);
  const trigger = !identity && userObject(auto.trigger, major);
  await checkTriggers(query, table, field.name, auto.trigger);

  const warnings = [];
  let maximum = null;
  if (isNew) {
    if (await single(query, `SELECT FIRST 1 1 FROM ${relation}`)) {
      if (identity || field.required) issue('A tabela já contém registros. Adicione a coluna obrigatória ou de identidade somente em uma tabela vazia.');
      warnings.push('A nova coluna continuará nula nas linhas existentes. O trigger só atuará em novas inserções.');
    }
  } else {
    const row = await single(query, `SELECT CAST(MAX(${column}) AS VARCHAR(40)) FROM ${relation}`);
    if (row?.[0] !== null) maximum = integer(row?.[0]);
  }
  const reused = identity ? null : await sequenceState(query, major, auto, sequence);
  const next = reused ? BigInt(reused.current) + BigInt(reused.step)
    : auto.next !== undefined ? BigInt(auto.next) : maximum !== null && maximum > 0n ? maximum + 1n : 1n;
  if (next < 1n || next > limit) issue('O próximo número está fora do intervalo positivo do tipo da coluna.');
  if (maximum !== null && next <= maximum) {
    issue('O próximo número precisa superar o maior ID existente (' + maximum + '). Escolha uma sequência compatível ou crie outra.');
  }
  if (reused && auto.next !== undefined && BigInt(auto.next) !== next) {
    issue('O próximo número da sequência mudou ou difere do informado. Revise a proposta sem reiniciar a sequência.');
  }
  // FB 3 stores the current value in START WITH, FB 4+ stores the first
  // value to generate. FB 2.5 creates sequences at zero without START WITH.
  const start = major >= 4 ? next : next - 1n;
  const statements = [];
  let identityClause;
  if (identity) {
    identityClause = `GENERATED BY DEFAULT AS IDENTITY (START WITH ${start})`;
    warnings.push('A identidade é obrigatória. Omita a coluna no INSERT para gerar o número.');
  } else {
    if (reused) {
      warnings.push(`Sequência reutilizada sem reinício. Incremento ${reused.step}. Referências no catálogo ${reused.references}. Outras sessões podem consumir números.`);
    } else {
      statements.push(`CREATE SEQUENCE ${sequence}` + (major >= 3 ? ` START WITH ${start}` : ''));
      if (major === 2 && start !== 0n) statements.push(`ALTER SEQUENCE ${sequence} RESTART WITH ${start}`);
    }
    statements.push(`CREATE TRIGGER ${trigger} FOR ${relation} ACTIVE BEFORE INSERT POSITION 0
AS
BEGIN
  IF (NEW.${column} IS NULL) THEN NEW.${column} = NEXT VALUE FOR ${sequence};
END`);
    warnings.push('O trigger gera o número apenas quando o ID é NULL. Confira a permissão de uso da sequência.');
  }
  if (!field.primary) warnings.push('O autoincremento não cria uma restrição de unicidade.');
  warnings.push('IDs fornecidos manualmente não avançam a sequência. A previsão não reserva o número.');
  const before = maximum === null ? '' : `Maior ID existente ${maximum}. `;
  return {
    statements, ...(identity && { identityClause }),
    summary: before + `Próximo número previsto ${next}.`,
    warnings,
    proof: { major, table, column: field.name, type: field.type, isNew, mode: auto.mode,
      sequence: auto.sequence ?? null, trigger: auto.trigger ?? null,
      maximum: maximum?.toString() ?? null, next: next.toString(), reused },
  };
}

module.exports = { planAuto };
