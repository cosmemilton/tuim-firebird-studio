export const catalogPanelId = "catalog-workspace-panel";

export const catalogLabels = {
  overview: "Visão geral",
  objects: "Objetos",
  sql: "Editor SQL",
  search: "Buscar em metadados",
  metadata: "Extrair metadados",
  compare: "Comparar estrutura",
  monitor: "Monitor do banco",
};

export type CatalogView = keyof typeof catalogLabels;

// Overview works offline. Compare and monitor require an already open connection.
export function opensCatalog(view: string): view is "objects" | "sql" | "search" | "metadata" {
  return view === "objects" || view === "sql" || view === "search" || view === "metadata";
}
