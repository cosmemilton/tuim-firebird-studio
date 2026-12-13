"use client";

import { useEffect, useRef, useState } from "react";
import { getFirebirdCatalogAction, getFirebirdNamesAction } from "@/actions/firebird-catalog";
import { useNotice } from "@/components/ui/controls";
import { catalogPresence, type FirebirdCatalog, type FirebirdObjectDetail, type FirebirdObjectKind, type FirebirdObjectRef } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { catalogLabels } from "./catalog-views";

export function recordKey(record: FirebirdConnection) {
  return JSON.stringify([record.id, record.revision, record.username, record.hasPassword]);
}

export const objectKey = (item: FirebirdObjectRef) => JSON.stringify([item.kind, item.name]);

export type BankWorkspace = {
  expanded: boolean;
  catalog: FirebirdCatalog | null;
  status: "idle" | "loading" | "ready" | "error";
  openGroups: FirebirdObjectKind[];
  active: string;
  tabs: (FirebirdObjectRef & { initialDetail?: FirebirdObjectDetail })[];
  category: FirebirdObjectKind | "";
  sqlOpened: boolean;
  searchOpened?: boolean;
  compareOpened?: boolean;
  monitorOpened?: boolean;
  extraction?: { seed?: FirebirdObjectRef };
  loadingNames: FirebirdObjectKind[];
};

const initial: BankWorkspace = {
  expanded: false, catalog: null, status: "idle", openGroups: [], active: "overview", tabs: [], category: "", sqlOpened: false, loadingNames: [],
};

function reconcileTabs(current: BankWorkspace, catalog: FirebirdCatalog): BankWorkspace {
  const tabs = current.tabs.filter(tab => catalogPresence(catalog, tab) !== "missing");
  const active = Object.hasOwn(catalogLabels, current.active) || tabs.some(t => objectKey(t) === current.active)
    ? current.active : "overview";
  return { ...current, catalog, tabs, active };
}

export function useCatalogWorkspace(records: FirebirdConnection[], refreshSession: () => void) {
  const [banks, setBanks] = useState<Record<string, BankWorkspace>>({});
  const logins = useRef(new Map<string, FirebirdLogin>());
  const requests = useRef(new Map<string, symbol>());
  const pageRequests = useRef(new Map<string, Map<FirebirdObjectKind, symbol>>());
  const notice = useNotice();

  function update(key: string, change: (current: BankWorkspace) => BankWorkspace) {
    setBanks(previous => ({ ...previous, [key]: change(previous[key] ?? initial) }));
  }
  function forgetKey(key: string) {
    requests.current.delete(key);
    pageRequests.current.delete(key);
    logins.current.delete(key);
    setBanks(previous => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }
  // Revisions and access grants can change when a server action refreshes the page.
  useEffect(() => {
    const allowed = new Set(records.map(recordKey));
    for (const key of [...requests.current.keys(), ...logins.current.keys(), ...Object.keys(banks)]) {
      if (!allowed.has(key)) forgetKey(key);
    }
  }, [records, banks]);
  useEffect(() => {
    const pending = requests.current, pages = pageRequests.current, credentials = logins.current;
    return () => { pending.clear(); pages.clear(); credentials.clear(); };
  }, []);

  const get = (record: FirebirdConnection) => banks[recordKey(record)] ?? initial;
  const login = (record: FirebirdConnection) => logins.current.get(recordKey(record));
  async function load(record: FirebirdConnection, temporary?: FirebirdLogin) {
    const key = recordKey(record);
    const request = Symbol();
    requests.current.set(key, request);
    pageRequests.current.delete(key);
    const identity = temporary ?? logins.current.get(key);
    update(key, current => ({ ...current, expanded: true, status: "loading", loadingNames: [] }));
    try {
      const result = await getFirebirdCatalogAction(record.id, record.revision, identity);
      if (requests.current.get(key) !== request) return false;
      if (!result.ok) {
        notice.error(result.error.message);
        forgetKey(key);
        update(key, () => ({ ...initial, expanded: true, status: "error" }));
        if (["MFA_REQUIRED", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT"].includes(result.error.code)) refreshSession();
        return false;
      }
      if (identity) logins.current.set(key, identity);
      update(key, current => ({ ...reconcileTabs(current, result.data), status: "ready" }));
      return true;
    } catch {
      if (requests.current.get(key) !== request) return false;
      forgetKey(key);
      update(key, () => ({ ...initial, expanded: true, status: "error" }));
      notice.error("O console não respondeu. Tente carregar o catálogo novamente.");
      return false;
    } finally {
      if (requests.current.get(key) === request) requests.current.delete(key);
    }
  }
  async function loadNames(record: FirebirdConnection, kind: FirebirdObjectKind) {
    const key = recordKey(record);
    const group = get(record).catalog?.groups.find(g => g.kind === kind);
    const after = group?.names.at(-1);
    if (!group || !after || group.names.length >= group.count || requests.current.has(key)) return;
    const pages = pageRequests.current.get(key) ?? new Map<FirebirdObjectKind, symbol>();
    if (pages.has(kind)) return;
    const request = Symbol();
    pages.set(kind, request);
    pageRequests.current.set(key, pages);
    const isCurrent = () => pageRequests.current.get(key)?.get(kind) === request;
    update(key, s => ({...s, loadingNames: [...s.loadingNames, kind]}));
    try {
      const result = await getFirebirdNamesAction(record.id, record.revision, kind, after, login(record));
      if (!isCurrent()) return;
      if (!result.ok) {
        notice.error(result.error.message);
        if (["UNAUTHENTICATED","MFA_REQUIRED","FORBIDDEN","CONFLICT","NOT_FOUND"].includes(result.error.code)) {
          forgetKey(key); refreshSession();
        }
        return;
      }
      update(key, s => {
        if (!s.catalog) return s;
        const groups = s.catalog.groups.map(g => {
          if (g.kind !== kind || g.names.at(-1) !== after) return g;
          const names = Array.from(new Set([...g.names, ...result.data.names]));
          return {...g, names, count: result.data.more ? Math.max(names.length + 1, g.count) : names.length};
        });
        return reconcileTabs(s, {...s.catalog, groups});
      });
    } catch {
      if (isCurrent()) notice.error("O console não respondeu. Tente carregar os próximos objetos novamente.");
    } finally {
      if (isCurrent()) {
        pages.delete(kind);
        if (!pages.size) pageRequests.current.delete(key);
        update(key, s => ({...s, loadingNames:s.loadingNames.filter(k => k !== kind)}));
      }
    }
  }
  function activate(record: FirebirdConnection, active: string) {
    update(recordKey(record), current => ({
      ...current, active, sqlOpened: current.sqlOpened || active === "sql",
      searchOpened: current.searchOpened || active === "search",
      compareOpened: current.compareOpened || active === "compare",
      monitorOpened: current.monitorOpened || active === "monitor",
    }));
  }
  function extract(record: FirebirdConnection, seed?: FirebirdObjectRef) {
    update(recordKey(record), current => ({ ...current, active: "metadata", extraction: { seed } }));
  }
  function open(record: FirebirdConnection, object: FirebirdObjectRef, initialDetail?: FirebirdObjectDetail) {
    const active = objectKey(object);
    update(recordKey(record), current => ({
      ...current, active, tabs: current.tabs.some(t => objectKey(t) === active) ? current.tabs : [...current.tabs, { ...object, initialDetail }],
    }));
  }
  function close(record: FirebirdConnection, key: string) {
    update(recordKey(record), current => {
      if (key === "search") return { ...current, searchOpened: false, active: current.active === key ? "overview" : current.active };
      if (key === "compare") return { ...current, compareOpened: false, active: current.active === key ? "overview" : current.active };
      if (key === "monitor") return { ...current, monitorOpened: false, active: current.active === key ? "overview" : current.active };
      if (key === "metadata") return { ...current, extraction: undefined, active: current.active === key ? "overview" : current.active };
      const oldIndex = current.tabs.findIndex(tab => objectKey(tab) === key);
      const tabs = current.tabs.filter(t => objectKey(t) !== key);
      const next = tabs[Math.min(oldIndex, tabs.length - 1)];
      return { ...current, tabs, active: current.active === key ? (next ? objectKey(next) : "overview") : current.active };
    });
  }
  return { get, login, load, loadNames, update, activate, extract, open, close,
    forget: (record: FirebirdConnection) => forgetKey(recordKey(record)) };
}
