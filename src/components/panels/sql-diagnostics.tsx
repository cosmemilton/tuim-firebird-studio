"use client";

import { useId, useMemo, useState, type KeyboardEvent } from "react";
import type { FirebirdDiagnostics } from "@/lib/firebird-catalog";
import { parseFirebirdPlan, type PlanNode } from "@/lib/firebird-plan";
import { CatalogIcon, ChevronRight, CodeXml, GitCompareArrows, Layers3 } from "@/components/ui/catalog-icons";
import { Button } from "@/components/ui/controls";
import { Box, Section, Text } from "@/components/ui/primitives";
import "./sql-diagnostics.css";

type Props = { diagnostics: FirebirdDiagnostics };
type TreeRow = { node: PlanNode; parent?: string; level: number; position: number; siblings: number };
const integer = new Intl.NumberFormat("pt-BR");
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 });

function visibleOperations(roots: PlanNode[], folded: Set<string>) {
  const rows: TreeRow[] = [];
  function visit(group: PlanNode[], level: number, parent?: string) {
    group.forEach((node, index) => {
      rows.push({ node, parent, level, position: index + 1, siblings: group.length });
      if (!folded.has(node.id)) visit(node.children, level + 1, node.id);
    });
  }
  visit(roots, 1);
  return rows;
}

function OperationIcon({ kind }: Pick<PlanNode, "kind">) {
  if (kind === "scan" || kind === "index") return <CatalogIcon kind={kind === "scan" ? "table" : "index"} size={15} />;
  const Icon = kind === "join" ? GitCompareArrows : kind === "sort" ? Layers3 : CodeXml;
  return <Icon size={15} aria-hidden="true" />;
}

function PlanTree({ roots }: { roots: PlanNode[] }) {
  const prefix = useId();
  const [folded, setFolded] = useState(new Set<string>());
  const [cursor, setCursor] = useState(roots[0].id);
  const rows = visibleOperations(roots, folded);
  const current = rows.some(row => row.node.id === cursor) ? cursor : roots[0].id;

  function toggle({ id, children }: PlanNode) {
    if (!children.length) return;
    const next = new Set(folded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { node, parent } = rows[index];
    const expanded = !!node.children.length && !folded.has(node.id);
    let next: string | undefined;
    switch (event.key) {
      case "ArrowUp": next = rows[index - 1]?.node.id; break;
      case "ArrowDown": next = rows[index + 1]?.node.id; break;
      case "Home": next = rows[0].node.id; break;
      case "End": next = rows[rows.length - 1].node.id; break;
      case "ArrowLeft":
        if (expanded) toggle(node);
        else next = parent;
        break;
      case "ArrowRight":
        if (expanded) next = node.children[0].id;
        else toggle(node);
        break;
      default: return; // The native button handles Enter and Space.
    }
    event.preventDefault();
    if (next !== undefined) document.getElementById(prefix + next)?.focus();
  }

  return <Box className="sql-plan-tree" role="tree" aria-label="Operações do plano">
    {rows.map(({ node, level, position, siblings }, index) =>
      <Button key={node.id} id={prefix + node.id} type="button" unstyled role="treeitem" className="sql-plan-operation"
        aria-level={level} aria-posinset={position} aria-setsize={siblings}
        aria-expanded={node.children.length ? !folded.has(node.id) : undefined}
        style={{ paddingInlineStart: "min(" + (4 + (level - 1) * 14) + "px, 22%)" }}
        tabIndex={node.id === current ? 0 : -1} onFocus={() => setCursor(node.id)}
        onKeyDown={event => navigate(event, index)} onClick={() => toggle(node)}>
        <ChevronRight className="sql-plan-arrow" size={15} aria-hidden="true" />
        <OperationIcon kind={node.kind} />
        <Box as="span" className="sql-plan-operation-label">{node.label}</Box>
        <Box as="span" className="sql-plan-detail">{node.detail}</Box>
      </Button>)}
  </Box>;
}

export function SqlPlan({ diagnostics: { plan, performance } }: Props) {
  const [raw, setRaw] = useState(false);
  const roots = useMemo(() => plan?.detailed ? parseFirebirdPlan(plan.detailed) : [], [plan]);
  const source = [plan?.detailed, plan?.classic].filter(part => part?.trim()).join("\n\n");
  const showRaw = raw || !roots.length;
  return <Section className="sql-diagnostics" aria-label="Plano de execução">
    <Box className="sql-plan-tools">
      {roots.length > 0 && <Box role="group" aria-label="Visualização do plano">
        <Button type="button" variant="ghost" size="sm" aria-pressed={!showRaw} onClick={() => setRaw(false)}
          icon={<CatalogIcon kind="index" size={15} />}>Árvore</Button>
        <Button type="button" variant="ghost" size="sm" aria-pressed={showRaw} onClick={() => setRaw(true)}
          icon={<CodeXml size={15} aria-hidden="true" />}>Plano bruto</Button>
      </Box>}
      {!performance && <Text>Consulta apenas preparada.</Text>}
      {!roots.length && <Text>{source ? "Plano bruto do Firebird" : "Plano de execução indisponível."}</Text>}
    </Box>
    {source && (showRaw
      ? <Box as="pre" tabIndex={0} aria-label="Plano bruto do Firebird" className="sql-plan-raw">{source}</Box>
      : <PlanTree roots={roots} />)}
  </Section>;
}

function Reading({ value, peak }: { value: number; peak: number }) {
  return <Box as="td">
    <Box className="sql-reading">
      <Box as="span" aria-hidden="true" className="sql-reading-track">
        <Box as="span" style={{ width: (peak ? 100 * value / peak : 0) + "%" }} />
      </Box>
      {integer.format(value)}
    </Box>
  </Box>;
}

function TableReads({ reads }: Pick<NonNullable<FirebirdDiagnostics["performance"]>, "reads">) {
  if (!reads) return <Text>Leituras por tabela indisponíveis.</Text>;
  if (!reads.length) return <Text>O Firebird não informou leituras por tabela nesta execução.</Text>;
  const peak = reads.reduce((largest, row) => Math.max(largest, row.sequential, row.indexed), 0);
  return <Box as="table" className="sql-readings" aria-label="Leituras por tabela">
    <Box as="thead"><Box as="tr">
      <Box as="th" scope="col">Tabela</Box>
      <Box as="th" scope="col">Sequenciais</Box>
      <Box as="th" scope="col">Indexadas</Box>
    </Box></Box>
    <Box as="tbody">
      {reads.map(row => <Box as="tr" key={row.table}>
        <Box as="th" scope="row">{row.table}</Box>
        <Reading value={row.sequential} peak={peak} />
        <Reading value={row.indexed} peak={peak} />
      </Box>)}
    </Box>
  </Box>;
}

export function SqlPerformance({ diagnostics: { performance } }: Props) {
  if (!performance) return <Section className="sql-diagnostics" aria-label="Desempenho da consulta">
    <Text>Consulta apenas preparada. Execute a consulta para medir o desempenho.</Text>
  </Section>;
  const { durationMs, rows, limit, truncated, reads } = performance;
  const duration = durationMs > 0 && durationMs < .001 ? "< 0,001" : decimal.format(durationMs);
  return <Section className="sql-diagnostics" aria-label="Desempenho da consulta">
    <Box as="dl" className="sql-performance-summary">
      <Box><Box as="dt">Duração</Box><Box as="dd">{duration} ms</Box></Box>
      <Box><Box as="dt">Linhas retornadas</Box><Box as="dd">{integer.format(rows)}</Box></Box>
      <Box><Box as="dt">Limite</Box><Box as="dd">{integer.format(limit)}</Box></Box>
    </Box>
    <Text>A duração inclui a execução e a obtenção da amostra.
      {truncated && " O console leu 1 linha extra para verificar se havia mais registros."}</Text>
    <TableReads reads={reads} />
    {!!reads?.length && <Text>As leituras lógicas contam acessos a registros. A atividade física do disco não foi medida.</Text>}
  </Section>;
}
