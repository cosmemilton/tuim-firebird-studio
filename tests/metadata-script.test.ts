import assert from "node:assert/strict";
import test from "node:test";
import type { FirebirdMetadata, FirebirdObjectRef } from "../src/lib/firebird-catalog";
import { collectMetadata, metadataKey, metadataScript } from "../src/lib/metadata-script";

const options = { dependencies: true, related: true, headings: true, commit: false };
const table: FirebirdObjectRef = { kind:"table", name:"VENDA" };
const domain: FirebirdObjectRef = { kind:"domain", name:"VALOR" };
const index: FirebirdObjectRef = { kind:"index", name:"VENDA" };
const fixture: FirebirdMetadata[] = [
  { ...table, ddl:"CREATE TABLE VENDA (A VALOR);", dependencies:[domain], related:[index], postDdl:"ALTER TABLE VENDA ...;", warnings:[] },
  { ...domain, ddl:"CREATE DOMAIN VALOR AS INTEGER;", dependencies:[], warnings:[] },
  { ...index, ddl:"CREATE INDEX VENDA ON VENDA(A);", dependencies:[table], warnings:[] },
];
const noop = () => {};

test("extrai uma vez por tipo e nome e resolve dependências antes dos dados e chaves estrangeiras", async () => {
  const calls: string[][] = [];
  const result = await collectMetadata([table,table], options, async refs => {
    const keys = refs.map(metadataKey);
    calls.push(keys);
    return fixture.filter(item => keys.includes(metadataKey(item)));
  }, noop);
  assert.equal(calls.length, 2);
  assert.equal(calls.flat().length, 3);
  const output = metadataScript(result, 1, options, [{ table:table.name, count:1, text:"INSERT INTO VENDA ...;", truncated:true }]);
  assert.equal(output.added, 2);
  assert.equal(output.count, 3);
  assert.equal(output.rows, 1);
  assert.equal(output.warnings.length, 1);
  assert.ok(output.script.startsWith("-- Tuim Firebird Studio · Extração de metadados"));
  assert.match(output.script, /CREATE DOMAIN[^]*CREATE TABLE[^]*CREATE INDEX[^]*INSERT INTO[^]*ALTER TABLE/);
  assert.doesNotMatch(output.script, /COMMIT;/);
});

test("não oculta dependências ausentes, nem quebra comentários com nomes multilinha", async () => {
  const flags = { ...options, dependencies:false, related:false, commit:true };
  const result = await collectMetadata([table], flags, async refs => {
    assert.deepEqual(refs, [table]);
    return [fixture[0]];
  }, noop);
  const output = metadataScript([{ ...result[0], name:"A\nB", warnings:["revisar\r\nestrutura"] }], 1, flags);
  assert.equal(output.warnings.length, 2);
  assert.match(output.script, /A B/);
  assert.doesNotMatch(output.script, /\nB|\nestrutura|CREATE DOMAIN/);
  assert.match(output.script, /COMMIT;\n$/);
});

test("ciclos são sinalizados e a lista grande respeita o tamanho do lote", async () => {
  const cycle = metadataScript([fixture[0], { ...fixture[1], dependencies:[table] }], 2, options);
  assert.match(cycle.warnings.join(" "), /circular/);
  const items = Array.from({ length:43 }, (_,i) => ({kind:"table" as const, name:"ITEM_" + i}));
  const sizes: number[] = [];
  await collectMetadata(items, options, async refs => {
    sizes.push(refs.length);
    return refs.map(ref => ({ ...ref, ddl:ref.name, warnings:[], dependencies:[] }));
  }, noop);
  assert.deepEqual(sizes, [20,20,3]);
  await assert.rejects(collectMetadata([table], options, async () => [], noop), /Atualize o catálogo/);
});
