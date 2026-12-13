export type ProcedureOperation = "create" | "alter";

export interface ProcedureParam {
  name: string;
  type: string;
  notNull: boolean;
  /** SQL literal or supported context variable. null means no default, "''" is an empty string. */
  defaultValue: string | null;
}

export interface ProcedureDraft {
  inputs: ProcedureParam[];
  outputs: ProcedureParam[];
  declarations: string;
  body: string;
}

export interface ProcedureDependency {
  kind: number;
  object: string;
  column: string | null;
  direction: "uses" | "usedBy";
}

export interface ProcedureLocal {
  start: number;
  end: number;
  hasComments: boolean;
  param: ProcedureParam;
}

export interface ProcedureSnapshot {
  locals: ProcedureLocal[];
  base: string;
  version: string;
  draft: ProcedureDraft;
  dependencies: ProcedureDependency[];
  readOnly?: string;
}

export interface ProcedureReview {
  signatureChanged: boolean;
  before: string;
  after: string;
  ddl: string;
  dependencies: ProcedureDependency[];
  hash: string;
}
