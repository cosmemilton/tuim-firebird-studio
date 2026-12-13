import assert from 'node:assert/strict';
import test from 'node:test';
import { auditScript } from '../src/lib/firebird-audit';

test('auditoria gera um par de nomes estável, distinto por origem e compatível com Firebird 3', () => {
  const table = 'FILIAL_' + 'A'.repeat(24);
  const sql = auditScript(table, ['ID']);
  const names = [...sql.matchAll(/^CREATE (?:TABLE|TRIGGER) "([A-Z0-9_]+)"/gm)].map(match => match[1]);
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1]);
  for (const name of names) assert.ok(name.length <= 31);
  assert.equal(auditScript(table, ['ID']), sql);
  assert.ok(!auditScript(table.slice(0,-1) + 'B', ['ID']).includes(names[0]));
  assert.ok(!auditScript(table.toLowerCase(), ['ID']).includes(names[1]));
  assert.match(sql, /SET BAIL ON;\nSET AUTODDL OFF;/);
  assert.doesNotMatch(sql, /^\s*(DROP|RECREATE|CREATE OR ALTER|CONNECT|ALTER TABLE|CREATE USER)\b/im);
  assert.ok(sql.includes('GRANT INSERT ON "' + names[0] + '" TO TRIGGER "' + names[1] + '";'));
  assert.doesNotMatch(sql, /\bPUBLIC\b|\bPASSWORD\b/i);
});

test('chaves compostas preservam identificadores delimitados e literais de comentários', () => {
  const sql = auditScript('Filial "Sul"^', ['Código', "D'água"]);
  assert.ok(sql.includes('FOR "Filial ""Sul""^"'));
  assert.ok(sql.includes(" IS 'D''água';"));
  assert.match(sql, /SET TERM \^\^ ;/);
  assert.match(sql, /END\^\^\nSET TERM ; \^\^/);
  assert.ok(sql.includes('OLD."Código"'));
  assert.ok(sql.includes('NEW."Código"'));
  assert.ok(sql.includes('OLD."D\'água"'));
  assert.ok(sql.includes('NEW."D\'água"'));
  assert.match(sql, /DEFAULT CURRENT_TIMESTAMP/);
  assert.match(sql, /DEFAULT CURRENT_USER/);
  assert.match(sql, /AFTER INSERT OR UPDATE OR DELETE/);
  assert.doesNotMatch(sql, /(?:NEW|OLD)\.\*/);
  assert.match(sql, /Só as chaves são copiadas/);
});

test('sem chave registra o evento, com ressalva explícita, e recusa entrada inválida', () => {
  const sql = auditScript('EVENTOS', []);
  assert.match(sql, /sem chave primária/);
  assert.doesNotMatch(sql, /OLD_KEY|NEW_KEY|\b(OLD|NEW)\./);
  for (const invalid of ['', 'X'.repeat(32), 'ID\nALGO', 'ID\0', 'X ']) {
    assert.throws(() => auditScript(invalid, ['ID']), { code: 'VALIDATION' });
    assert.throws(() => auditScript('T', [invalid]), { code: 'VALIDATION' });
  }
  assert.throws(() => auditScript('T', ['ID','ID']), { code:'VALIDATION' });
  assert.throws(() => auditScript('T', Array.from({length:17}, (_, index) => 'ID' + index)), { code:'VALIDATION' });
});
