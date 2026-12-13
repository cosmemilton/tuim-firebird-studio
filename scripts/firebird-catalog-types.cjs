'use strict';

const { sqlIdentifier } = require('./firebird-catalog-objects.cjs');

function issue(message) { throw Object.assign(new Error(message), { schemaIssue:true }); }
function ident(name, major = 3) {
  if (typeof name !== 'string' || !name.trim() || name.trimEnd() !== name || !name.isWellFormed() ||
      Array.from(name).length > (major >= 4 ? 63 : 31) || /[\x00-\x1f\x7f]/.test(name) || name === '__proto__') {
    issue('Nome inválido para esta versão do Firebird. Confira espaços e limite de caracteres.');
  }
  return sqlIdentifier(name);
}
const simple = ['SMALLINT','INTEGER','BIGINT','BOOLEAN','DATE','TIME','TIMESTAMP'];
const integer = { SMALLINT:[-32768n,32767n], INTEGER:[-2147483648n,2147483647n], BIGINT:[-9223372036854775808n,9223372036854775807n] };
function sqlType(input, major) {
  const { type, length, precision, scale } = input;
  const text = type === 'VARCHAR' || type === 'CHAR';
  const exact = type === 'NUMERIC' || type === 'DECIMAL';
  if ((!text && length != null) || (!exact && (precision != null || scale != null))) issue('Parâmetros incompatíveis com o tipo escolhido.');
  if (text) {
    if (!Number.isInteger(length) || length < 1 || length > 8191) issue('Comprimento permitido de 1 a 8.191 caracteres.');
    return type + '(' + length + ')';
  }
  if (exact) {
    const max = major >= 4 ? 38 : 18;
    if (!Number.isInteger(precision) || !Number.isInteger(scale) || precision < 1 || precision > max || scale < 0 || scale > precision)
      issue('Precisão de 1 a ' + max + '. A escala deve estar entre zero e a precisão total.');
    return type + '(' + precision + ',' + scale + ')';
  }
  if (!simple.includes(type) || (type === 'BOOLEAN' && major < 3)) issue('Tipo indisponível nesta versão do servidor.');
  return type;
}
function parseType(type) {
  if (simple.includes(type)) return {type};
  const text = /^(VARCHAR|CHAR)\((\d+)\)$/.exec(type);
  if (text) return {type:text[1], length:Number(text[2])};
  const decimal = /^(NUMERIC|DECIMAL)\((\d+),\s*(\d+)\)$/.exec(type);
  if (decimal) return {type:decimal[1], precision:Number(decimal[2]), scale:Number(decimal[3])};
  issue('Tipo especial ou dimensão não suportada. A definição foi mantida.');
}
function compatible(from, to) {
  const a = parseType(from), b = parseType(to);
  if (Object.hasOwn(integer,a.type) && Object.hasOwn(integer,b.type)) {
    if (integer[b.type][1] < integer[a.type][1]) issue('O novo inteiro tem faixa menor. A alteração pode causar overflow.');
    return;
  }
  if (a.type !== b.type) issue('Conversão entre famílias de tipos não homologada. Não foi gerada uma recriação de coluna.');
  if (a.length && a.length > b.length) issue('Reduzir o comprimento pode truncar dados. O Firebird não permite esta redução direta.');
  if (a.precision) {
    if (a.scale > b.scale) issue('Reduzir a escala pode arredondar valores. A conversão direta foi bloqueada.');
    const before = a.precision - a.scale, after = b.precision - b.scale;
    if (after < before) issue('Risco de overflow. A capacidade inteira cairia de ' + before + ' para ' + after + ' dígitos.');
    // Physical storage can contain values outside the declared decimal precision.
    // Never multiply the stored integer by changing scale without a data migration.
    if (a.scale !== b.scale) issue('Alterar a escala exige migração validada. O armazenamento físico pode exceder a precisão declarada.');
  }
}
function literal(value, type) {
  const target = parseType(type);
  if (typeof value !== 'string' || /[\x00-\x1f]/.test(value) || !value.isWellFormed() || value.length > 2048)
    issue('Valor padrão inválido ou acima de 2.048 caracteres.');
  const quoted = "'" + value.replaceAll("'", "''") + "'";
  if (target.length) {
    if (Array.from(value).length > target.length) issue('O valor padrão excede o tamanho da coluna.');
    return quoted;
  }
  if (Object.hasOwn(integer, target.type)) {
    if (!/^-?\d{1,19}$/.test(value)) issue('Informe um inteiro como valor padrão.');
    const [lo,hi] = integer[target.type];
    if (BigInt(value) < lo || BigInt(value) > hi) issue('O valor padrão excede a faixa do tipo inteiro.');
    return BigInt(value).toString();
  }
  if (target.precision) {
    const parts = /^-?(\d+)(?:\.(\d+))?$/.exec(value);
    const capacity = target.precision - target.scale;
    if (!parts || parts[1].replace(/^0+/,'').length > capacity || (parts[2]?.length ?? 0) > target.scale)
      issue('Padrão fora da precisão. Use até ' + capacity + ' dígitos inteiros e ' + target.scale + ' casas decimais, com ponto.');
    return value.replace(/^(-?)0+(?=\d)/, '$1');
  }
  if (type === 'BOOLEAN' && /^(true|false)$/i.test(value)) return value.toUpperCase();
  const [date,time] = type === 'TIME' ? [null,value] : value.split(' ');
  if (type === 'DATE' || type === 'TIMESTAMP') {
    const stamp = new Date(date + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000') || !Number.isFinite(stamp.getTime()) || !stamp.toISOString().startsWith(date))
      issue('Informe uma data válida no formato AAAA-MM-DD.');
    if (type === 'DATE' && date === value) return 'DATE ' + quoted;
  }
  if ((type === 'TIME' || (type === 'TIMESTAMP' && value === date + ' ' + time)) &&
      /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,4})?$/.test(time)) return type + ' ' + quoted;
  issue('Valor incompatível. Use TRUE ou FALSE, data AAAA-MM-DD e hora HH:MM:SS conforme o tipo escolhido.');
}

module.exports = { issue, ident, sqlType, parseType, compatible, literal };
