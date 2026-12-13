import { firebirdCategories, type FirebirdMetadata, type FirebirdObjectKind, type FirebirdObjectRef } from "./firebird-catalog";
import { AppError } from "./action-result";
import { productName } from "./product";

export const metadataKey = (item: FirebirdObjectRef) => JSON.stringify([item.kind, item.name]);
export type MetadataOptions = {
  dependencies: boolean;
  related: boolean;
  headings: boolean;
  commit: boolean;
};
export type MetadataSample = { table: string; count: number; text: string; truncated: boolean };
export type MetadataOutput = { script: string; count: number; added: number; warnings: string[]; rows: number };
const order: FirebirdObjectKind[] = ["role", "exception", "sequence", "domain", "table", "view", "function", "procedure", "index", "trigger"];
const oneLine = (text: string) => text.replace(/[\r\n\u0085\u2028\u2029\0]+/g, " ");
const describe = (item: FirebirdObjectRef) => firebirdCategories[item.kind] + " · " + oneLine(item.name);

export async function collectMetadata(
  selection: FirebirdObjectRef[], options: MetadataOptions,
  read: (batch: FirebirdObjectRef[]) => Promise<FirebirdMetadata[]>,
  progress: (done: number, total: number) => void,
) {
  const queue = new Map(selection.map(item => [metadataKey(item), item]));
  const results = new Map<string, FirebirdMetadata>();
  let length = 0;
  // A dependency graph may point back to a table through an index or a trigger.
  // Each key is read once, using a single attachment for a batch of objects.
  const pending = [...queue.values()];
  while (pending.length) {
    if (queue.size > 5000) throw new AppError("VALIDATION", "Selecione até 5.000 objetos por extração, incluindo relacionados.");
    progress(results.size, queue.size);
    const batch = pending.splice(0, 20);
    const reply = await read(batch);
    const received = new Map(reply.map(item => [metadataKey(item), item]));
    for (const requested of batch) {
      const key = metadataKey(requested);
      const item = received.get(key);
      if (!item) throw new AppError("VALIDATION", "Não foi possível carregar " + describe(requested) + ". Atualize o catálogo e tente novamente.");
      results.set(key, item);
      length += item.ddl.length + (item.postDdl?.length ?? 0);
      if (length > 12 * 1024 * 1024) throw new AppError("VALIDATION", "A prévia excede o limite de texto. Extraia os objetos em grupos menores.");
      for (const ref of [...(options.dependencies ? item.dependencies : []), ...(options.related ? item.related ?? [] : [])]) {
        if (queue.has(metadataKey(ref))) continue;
        queue.set(metadataKey(ref), ref);
        pending.push(ref);
      }
    }
  }
  progress(results.size, queue.size);
  return [...results.values()];
}

export function metadataScriptParts(items: FirebirdMetadata[], options: MetadataOptions) {
  const byKey = new Map(items.map(item => [metadataKey(item), item]));
  const warnings = new Set<string>();
  const sorted: FirebirdMetadata[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();
  function visit(item: FirebirdMetadata) {
    const key = metadataKey(item);
    if (done.has(key)) return;
    if (visiting.has(key)) {
      warnings.add("Dependência circular em " + describe(item) + ". Revise a ordem de criação.");
      return;
    }
    visiting.add(key);
    for (const dependency of item.dependencies) {
      const prerequisite = byKey.get(metadataKey(dependency));
      if (prerequisite) visit(prerequisite);
      else warnings.add(describe(item) + " requer " + describe(dependency) + " no destino.");
    }
    visiting.delete(key);
    done.add(key);
    for (const reason of item.warnings) warnings.add(describe(item) + " · " + oneLine(reason));
    sorted.push(item);
  }
  [...items].sort((a,b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name, "pt-BR")).forEach(visit);

  const body: string[] = [];
  const deferred: string[] = [];
  let count = 0;
  for (const item of sorted) {
    const heading = options.headings ? "-- " + describe(item) + "\n" : "";
    if (item.ddl) body.push(heading + item.ddl.trimEnd());
    if (item.postDdl) deferred.push(heading + item.postDdl.trimEnd());
    if (item.ddl || item.postDdl) count++;
  }
  const intro = [`-- ${productName} · Extração de metadados`, "-- Revise o script antes de utilizá-lo."];
  return { body, deferred, count, intro, warnings, sortedTables:sorted.filter(item => item.kind === 'table').map(item => item.name) };
}

export function metadataScript(items: FirebirdMetadata[], selectedCount: number, options: MetadataOptions, samples: MetadataSample[] = []): MetadataOutput {
  const { body, deferred, count, intro, warnings } = metadataScriptParts(items, options);
  if (samples.length) {
    body.push("-- Amostras de dados. Confira as restrições e os efeitos dos triggers antes de utilizar.");
    for (const sample of samples) {
      if (sample.truncated) warnings.add(oneLine(sample.table) + " contém mais registros. Apenas a amostra de " + sample.count + " foi incluída.");
      body.push("-- " + oneLine(sample.table) + " · " + sample.count + " registro(s)\n" + sample.text);
    }
  }
  if (deferred.length) body.push("-- Restrições após a criação dos objetos", ...deferred);
  if (options.commit && (count || samples.length)) body.push("COMMIT;");
  for (const warning of warnings) intro.push("-- ATENÇÃO · " + warning);
  return {
    script: [intro.join("\n"), ...body].join("\n\n") + "\n",
    count, warnings: [...warnings], added: Math.max(0, items.length - selectedCount),
    rows: samples.reduce((total, sample) => total + sample.count, 0),
  };
}
