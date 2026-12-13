import type { FirebirdGrid, FirebirdObjectRef } from "@/lib/firebird-catalog";
import { ArrowLeft, ArrowRight, CatalogIcon } from "@/components/ui/catalog-icons";
import { Button } from "@/components/ui/controls";
import { Box, Inline, Text } from "@/components/ui/primitives";
import "./catalog-dependencies.css";

export { objectTypeLabel } from "@/lib/firebird-catalog";

export type DependencyNavigation = {
  targets: (FirebirdObjectRef | null)[];
  onOpen: (target: FirebirdObjectRef) => void;
  busy: boolean;
};

function dependencyCell(row: FirebirdGrid["rows"][number], index: number, column: number, navigation: DependencyNavigation) {
  const cell = row[column];
  if (column === 0) {
    const incoming = cell === "Usado por";
    const Direction = incoming ? ArrowLeft : ArrowRight;
    return <Box as="span" className="dependency-direction" data-incoming={incoming}>
      <Direction size={14} aria-hidden="true" />{cell}
    </Box>;
  }
  const target = navigation.targets[index];
  if (column !== 2 || !target || target.name !== cell) return cell;
  return <Button type="button" variant="ghost" size="sm" className="dependency-open" disabled={navigation.busy}
    aria-label={"Abrir " + target.name + " · " + row[0]} icon={<CatalogIcon kind={target.kind} size={15} />}
    onClick={() => navigation.onOpen(target)}>{cell}</Button>;
}

export function CatalogGrid({ grid, label, emptyText, dependencyNavigation }: {
  grid: FirebirdGrid; label: string; emptyText: string; dependencyNavigation?: DependencyNavigation;
}) {
  return <Box className="object-result" data-testid="object-grid">
    {grid.columns.length > 0 && <Box className="object-grid-scroll" tabIndex={0} role="region" aria-label={label}>
      <Box as="table" className="object-grid" aria-label={label} data-dependencies={dependencyNavigation ? true : undefined}>
        <Box as="thead"><Box as="tr">{grid.columns.map((column, i) =>
          <Box as="th" scope="col" key={i}>{column}</Box>)}</Box></Box>
        <Box as="tbody">{grid.rows.map((row, i) =>
          <Box as="tr" key={i}>{row.map((cell, j) => <Box as="td" key={j}>
            {cell === null ? <Inline className="object-null">NULL</Inline>
              : dependencyNavigation ? dependencyCell(row, i, j, dependencyNavigation) : cell}
          </Box>)}</Box>)}</Box>
      </Box>
    </Box>}
    {!grid.rows.length && <Text className="object-state">{emptyText}</Text>}
  </Box>;
}
