import type { FirebirdObjectKind } from './firebird-catalog';
import type { FirebirdLogin } from './firebird-connections';

export type CatalogKind = FirebirdObjectKind;
export type CompareSource = { id: string; revision: number; temporary?: FirebirdLogin };
export type ComparisonReference = Pick<CompareSource, 'id' | 'revision'>;
export type ComparisonItem = {
  kind: CatalogKind | 'column';
  name: string;
  presence: 'first' | 'second' | 'both';
  typeFirst?: string;
  typeSecond?: string;
};
export type FirebirdComparison = {
  items: ComparisonItem[];
  columns: ComparisonItem[];
  table?: string;
  partial: boolean;
  /** A partial table column list is also reported under 'table'. */
  incompleteKinds: CatalogKind[];
};
