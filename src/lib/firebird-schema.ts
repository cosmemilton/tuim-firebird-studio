export const schemaTypes = ['SMALLINT', 'INTEGER', 'BIGINT', 'NUMERIC', 'DECIMAL', 'VARCHAR', 'CHAR', 'DATE', 'TIME', 'TIMESTAMP', 'BOOLEAN'] as const;
export type OwnType = { type: typeof schemaTypes[number]; length?: number; precision?: number; scale?: number };
export type ColumnType = OwnType | { domain: string };
export type DefaultEdit = { mode:'drop' } | { mode:'set'; value:string };
export type AutoEdit = { mode:'sequence'|'identity'; sequence?:string; reuse?:boolean; trigger?:string; next?:string };
export type ColumnEdit = {
  original?:string; // absent for a new column
  name:string; drop?:boolean; type?:ColumnType; required?:boolean; default?:DefaultEdit; auto?:AutoEdit;
};
export type TableDraft = { kind:'table'; changes:ColumnEdit[]; order?:string[] }; // final names, including new, excluding removed
export type DomainDraft = { kind:'domain'; name:string; create:boolean; type?:OwnType; default?:DefaultEdit; required?:boolean };
export type SchemaDraft = TableDraft | DomainDraft;
export type SchemaImpactItem = { type:string; object:string };
export type SchemaField = {
  name:string; type:string; domain:string|null; primary:boolean; computed:boolean; identity:boolean;
  required:boolean; domainRequired:boolean; localRequired:boolean;
  localDefault:string|null; domainDefault:string|null; charset:string|null; collation:string|null;
};
export type SchemaSnapshot = {
  table:string; version:string; major:number; hash:string; fields:SchemaField[]; domains:string[]; sequences:string[];
};
export type DomainSnapshot = { name:string; version:string; major:number; hash:string; type:string; required:boolean;
  default:string|null; charset:string|null; impact:SchemaImpactItem[] };
export type SchemaReview = { hash:string; target:string; version:string; statements:string[];
  changes:{ title:string; before:string; after:string }[]; warnings:string[]; impact:SchemaImpactItem[] };
