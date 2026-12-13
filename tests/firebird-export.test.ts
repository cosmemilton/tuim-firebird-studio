import assert from "node:assert/strict";
import test from "node:test";
import type { FirebirdGrid, FirebirdTableField } from "../src/lib/firebird-catalog";
import { exportColumns, exportRows } from "../src/lib/firebird-export";

const grid: FirebirdGrid = {
  columns: ['C"OD', "NOME", "SALDO", "OBS", "OUTRO"],
  rows: [["9223372036854775807", "D'Ávila", "123456789012345.0120", null, "NULL"], ["2", "", "-0.0100", "A\nB", "001"]],
  truncated: true,
};
const fields: FirebirdGrid = {
  columns: ["Nome", "Tipo"],
  rows: [['C"OD', "BIGINT"], ["SALDO", "DECIMAL(22,4)"], ["NOME", "VARCHAR(100)"]], truncated: false,
};
test("O INSERT preserva precisão, nomes delimitados, aspas, texto vazio, espaços e valores NULL", () => {
  const output = exportRows({name: 'P"ESSOAS', grid, fields});
  assert.ok(output.ok);
  assert.ok(output.text.includes('INSERT INTO "P""ESSOAS" ("C""OD", "NOME", "SALDO", "OBS", "OUTRO") VALUES (9223372036854775807, \'D\'\'Ávila\', 123456789012345.0120, NULL, \'NULL\');'));
  assert.ok(output.text.includes("VALUES (2, '', -0.0100, 'A\nB', '001');"));
  assert.match(output.text, /Há mais registros no banco/);
  assert.equal(output.text.split("INSERT INTO").length, 3);
});

test("Campos incompletos impedem a geração até que se escolha um subconjunto íntegro", () => {
  for (const value of ["[Binário]", "[Array]", "🙂".repeat(512) + "…", "a\0b"]) {
    const incomplete = { ...grid, rows: [["1", value, "2", null, ""]] };
    assert.ok(exportColumns(incomplete, fields)[1].reason);
    assert.equal(exportRows({ name: "T", grid: incomplete }).ok, false);
    assert.equal(exportRows({ name: "T", grid: incomplete, format: "csv" }).ok, false);
    const safe = exportRows({ name: "T", grid: incomplete, fields, columns: ["SALDO", 'C"OD'] });
    assert.ok(safe.ok);
    assert.ok(safe.text.includes('("SALDO", "C""OD") VALUES (2, 1);'));
  }
  const exact = { ...grid, rows: [["1", "🙂".repeat(511) + "…", "2", null, ""]] };
  assert.equal(exportRows({ name: "T", grid: exact }).ok, true);
});

test("Recusa seleção vazia, repetida, desconhecida ou sem linhas", () => {
  for (const columns of [[], ["NOME", "NOME"], ["x"]]) {
    assert.equal(exportRows({ name: "T", grid, fields, columns }).ok, false);
  }
  assert.equal(exportRows({ name: "T", grid: { ...grid, rows: [] } }).ok, false);
  assert.equal(exportRows({ name: "T", grid: { ...grid, rows: [[]] } }).ok, false);
});

test("Não interpola números adulterados e bloqueia valores de planilha que pareçam fórmulas", () => {
  const unsafe = { ...grid, rows: [["2); --", "   =1+1", "-0.1", null, "f"]] };
  const sql = exportRows({ name: "T", grid: unsafe, fields });
  assert.ok(sql.ok);
  assert.ok(sql.text.includes("'2); --'"));
  assert.equal(exportRows({ name: "T", grid: unsafe, format: "csv" }).ok, false);
});

test("CSV escapa aspas e quebras, preserva NULL e admite delimitação e cabeçalho opcionais", () => {
  const csv = exportRows({ name: "T", grid: { ...grid, rows: [["1", 'A;"B"', "-0.0100", null, "a\nb"]] }, format: "csv" });
  assert.ok(csv.ok);
  assert.equal(csv.text, '"C""OD";"NOME";"SALDO";"OBS";"OUTRO"\r\n"1";"A;""B""";"-0.0100";\\N;"a\nb"\r\n');
  const subset = exportRows({ name: "T", grid, format: "csv", delimiter: ",", columns: ["NOME","OUTRO"], header: false });
  assert.ok(subset.ok);
  assert.equal(subset.text, '"D\'Ávila","NULL"\r\n"","001"\r\n');
});

const sample: FirebirdGrid = { columns: ["ID", "NOME", "CALCULADO"], rows: [["42", "Ana", "ANA"]], truncated: false };
function metadata(always: boolean): FirebirdTableField[] {
  return sample.columns.map(name => ({
    name, primary: name === "ID", computed: name === "CALCULADO", identity: name === "ID",
    identityAlways: name === "ID" && always, editable: name === "NOME", required: true, hasDefault: false,
  }));
}

test("O extrator omite colunas calculadas e GENERATED ALWAYS e documenta as novas chaves", () => {
  const tableFields = metadata(true);
  const result = exportRows({ name: "T", grid: sample, tableFields });
  assert.ok(result.ok);
  assert.match(result.text, /GENERATED ALWAYS omitida.*relacionamentos/);
  assert.ok(result.text.includes('INSERT INTO "T" ("NOME") VALUES (\'Ana\');'));
  assert.doesNotMatch(result.text, /"ID"|"CALCULADO"|BY DEFAULT/);
  for (const field of ["ID", "CALCULADO"]) {
    assert.equal(exportRows({ name: "T", grid: sample, tableFields, columns: [field, "NOME"] }).ok, false);
  }
  assert.equal(exportRows({ name:"T", grid:{ ...sample, columns:["ID"], rows:[["42"]] }, tableFields }).ok, false);
});

test("Preserva identidade BY DEFAULT e orienta reiniciar a sequência quando o valor foi exportado", () => {
  const tableFields = metadata(false);
  const result = exportRows({ name:"T", grid:sample, tableFields });
  assert.ok(result.ok);
  assert.match(result.text, /BY DEFAULT preservada.*Reinicie a sequência/);
  assert.ok(result.text.includes('INSERT INTO "T" ("ID", "NOME") VALUES (\'42\', \'Ana\');'));
  const without = exportRows({ name:"T", grid:sample, tableFields, columns:["NOME"] });
  assert.ok(without.ok);
  assert.doesNotMatch(without.text, /BY DEFAULT|ALWAYS/);
});

test("CSV inclui os valores de ambas as colunas geradas sem liberar conteúdo incompleto", () => {
  const tableFields = metadata(true);
  assert.equal(exportColumns(sample, undefined, tableFields).filter(col => col.reason).length, 2);
  assert.equal(exportColumns(sample, undefined, tableFields, "csv").some(col => col.reason), false);
  const result = exportRows({ name:"T", grid:sample, tableFields, format:"csv" });
  assert.ok(result.ok);
  assert.equal(result.text, '"ID";"NOME";"CALCULADO"\r\n"42";"Ana";"ANA"\r\n');
  const partial = { ...sample, rows:[["42", "Ana", "[Binário]"]] };
  assert.equal(exportRows({ name:"T", grid:partial, tableFields, format:"csv" }).ok, false);
  assert.equal(exportRows({ name:"T", grid:partial, tableFields }).ok, true);
  const missing = { ...sample, rows:[["42", "[Binário]", "ANA"]] };
  assert.equal(exportRows({ name:"T", grid:missing, tableFields }).ok, false);
});
