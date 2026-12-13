export type FirebirdValues = Record<string, string | null>;
export type FirebirdMutation =
  | { op: 'insert'; values: FirebirdValues }
  | { op: 'update'; original: FirebirdValues; values: FirebirdValues }
  | { op: 'delete'; original: FirebirdValues }
  | { op: 'addColumn'; name: string; type: 'INTEGER' | 'BIGINT' | 'DATE' | 'TIMESTAMP' | 'BOOLEAN' | 'VARCHAR'; length?: number }
  | { op: 'resizeColumn'; name: string; length: number }
  | { op: 'renameColumn'; name: string; to: string }
  | { op: 'dropColumn'; name: string }
  | { op: 'trigger' | 'index'; name: string; active: boolean }
  | { op: 'triggers' | 'indexes'; active: boolean }
  | { op: 'clear' | 'dropTable' }
  | { op: 'createView' | 'createProcedure'; name: string; columns: string[] };
