export interface ViewColumn {
  name: string;
  type: string;
  charset: string | null;
  required: boolean;
}
export interface ViewDependency { kind:number; object:string; column:string|null }
export interface ViewSnapshot {
  base:string;
  select:string;
  check:boolean;
  columns:ViewColumn[];
  dependencies:ViewDependency[];
}
export interface ViewReview {
  before:string;
  after:string;
  check:boolean;
  columns:(ViewColumn & {expression:string})[];
  dependencies:ViewDependency[];
  ddl:string;
  hash:string;
}

