export const firebirdCategories = {
  table: 'Tabelas', view: 'Views', procedure: 'Procedures', trigger: 'Triggers',
  function: 'Funções', sequence: 'Sequências', domain: 'Domínios', exception: 'Exceções',
  index: 'Índices', role: 'Roles',
} as const;

export type FirebirdObjectKind = keyof typeof firebirdCategories;
const kindLabels: Record<FirebirdObjectKind, string> = {
  table: 'Tabela', view: 'View', procedure: 'Procedure', trigger: 'Trigger',
  function: 'Função', sequence: 'Sequência', domain: 'Domínio', exception: 'Exceção', index: 'Índice', role: 'Role',
};

export function objectTypeLabel(kind: FirebirdObjectKind) { return kindLabels[kind]; }

export type FirebirdNamePage = { names: string[]; more: boolean };
export type FirebirdObjectRef = { kind: FirebirdObjectKind; name: string };
/** Counts visible to the Firebird login, excluding the monitor's own connection. */
export type FirebirdMonitor = { attachments: number; transactions: number; collectedAt: string };
export type FirebirdDiagnostics = {
  plan: { detailed: string | null; classic: string | null } | null;
  performance: {
    durationMs: number; rows: number; limit: number; truncated: boolean;
    reads: { table: string; sequential: number; indexed: number }[] | null;
  } | null;
};
export type FirebirdMetadataSearch = {
  hits: (FirebirdObjectRef & { column: string | null })[];
  truncated: boolean;
};
export type FirebirdMetadata = FirebirdObjectRef & {
  ddl: string;
  dependencies: FirebirdObjectRef[];
  /** Triggers and standalone indexes owned by the selected relation. */
  related?: FirebirdObjectRef[];
  warnings: string[];
  /** Foreign keys are applied only after all referenced tables and unique keys exist. */
  postDdl?: string;
};
export type FirebirdCatalog = {
  metadata: { version: string | null; ods: string | null; pageSize: number | null; pages: number | null; allocatedBytes: number | null; dialect: number | null; charset: string | null };
  groups: { kind: FirebirdObjectKind; count: number; names: string[] }[];
};

/** A partial category cannot prove that an unlisted object has been dropped. */
export function catalogPresence(catalog: FirebirdCatalog, object: FirebirdObjectRef) {
  const group = catalog.groups.find(item => item.kind === object.kind);
  if (group?.names.includes(object.name)) return 'listed';
  return group && group.names.length < group.count ? 'unconfirmed' : 'missing';
}
export type FirebirdGrid = {
  columns: string[]; rows: (string | null)[][]; truncated: boolean; rowEditable?: boolean[];
  /** Same order and snapshot as the projected columns, before formatting them for the grid. */
  sourceFields?: FirebirdExportField[];
  limit?: number;
  diagnostics?: FirebirdDiagnostics;
};
export type FirebirdRowOptions = {
  columns?: string[]; first?: number;
  where?: { column: string; value: string | number | null };
  matches?: { column: string; value: string }[];
  order?: { column: string; descending: boolean };
};
export type FirebirdObjectSection = {
  key: string; label: string; grid?: FirebirdGrid; source?: string; note?: string;
  /** One entry per dependency row. Null keeps unavailable objects as plain text. */
  targets?: (FirebirdObjectRef | null)[];
};
export type FirebirdTableField = {
  name: string; primary: boolean; computed: boolean; identity: boolean; identityAlways?: boolean;
  editable: boolean; required: boolean; hasDefault: boolean;
};
export type FirebirdExportField = FirebirdTableField & { type: string; charset: string | null; collation: string | null };
export type FirebirdExportTarget = { name: string; fields: FirebirdExportField[]; uniqueKeys: string[][] };
export type FirebirdRelation = {
  constraint: string; table: string; incoming: boolean;
  fields: { local: string; remote: string }[];
};
export type FirebirdObjectDetail = FirebirdObjectRef & {
  sections: FirebirdObjectSection[]; tableFields?: FirebirdTableField[]; relations?: FirebirdRelation[];
};
