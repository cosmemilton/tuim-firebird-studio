import { Activity, AlertOctagon, Binary, Braces, CodeXml, Columns3, Database, Hash, KeyRound, Layers3, ListTree, Table2 } from "lucide-react";
import type { FirebirdObjectKind } from "@/lib/firebird-catalog";

const icons = { table: Table2, view: Layers3, procedure: CodeXml, trigger: Activity, sequence: Hash,
  domain: Binary, role: KeyRound, function: Braces, exception: AlertOctagon, index: ListTree };
export function CatalogIcon({ kind, size = 18 }: { kind: FirebirdObjectKind | "database" | "columns"; size?: number }) {
  const Icon = kind === "database" ? Database : kind === "columns" ? Columns3 : icons[kind];
  return <Icon size={size} aria-hidden="true" />;
}
export { Activity, ChevronsLeft, ChevronsRight, Download, FileCode2, FileDown, ListChecks, Settings2, ArrowLeft, ArrowRight, ChevronRight, CodeXml, Copy, Database, Eye, HardDrive, House, Layers3, Link2,
  GitCompareArrows, LoaderCircle, PlugZap, RefreshCw, Search, Share2, ShieldCheck, SquareTerminal, TerminalSquare, Unplug, UserRound, X } from "lucide-react";
