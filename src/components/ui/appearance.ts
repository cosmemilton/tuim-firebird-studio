export const layoutStorageKey = "firebird-console-layout";
export type Layout = "a" | "b";
export const layoutNames: Record<Layout, string> = { a: "Cartões", b: "Linha" };

export function selectLayout(layout: Layout) {
  document.documentElement.dataset.layout = layout;
  try {
    localStorage.setItem(layoutStorageKey, layout);
  } catch {
    // Browsers that block storage can still change the layout for this document.
  }
}
