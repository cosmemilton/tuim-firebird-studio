"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useState, type KeyboardEvent } from "react";
import { browseDatabaseFilesAction } from "@/actions/explorer-settings";
import type { ActionResult } from "@/lib/action-result";
import { browseDesktop } from "@/lib/desktop-picker";
import type { BrowseRoot } from "@/lib/explorer-settings";
import { ArrowLeft, Database, HardDrive, RefreshCw, Search, ShieldCheck } from "@/components/ui/catalog-icons";
import { Button, Input, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { ArrowUp, ChevronRight, Folder, FolderOpen } from "@/components/ui/explorer-controls";
import { Box, List, ListItem, Section, Text } from "@/components/ui/primitives";
import "./database-path-picker.css";

type PickerProps = {
  id: string; host: string; port: number; root: BrowseRoot | "desktop"; administrator: boolean;
  onClose: () => void; onSelect: (database: string) => void;
};

type Entry = { name: string; kind: "drive" | "folder" | "file"; database?: string };
type Location = { segments: string[]; pick?: string };

async function readLocation(host: string, port: number, rootId: string | null, { segments, pick }: Location)
  : Promise<ActionResult<{ entries: Entry[]; path?: string }>> {
  if (rootId === null) {
    return pick ? browseDesktop(host, port, "pick", [...segments, pick]) : browseDesktop(host, port, "list", segments);
  }
  const result = await browseDatabaseFilesAction(host, port, rootId, segments);
  if (!result.ok) return result;
  const { directories, files } = result.data;
  return { ok: true, data: { entries: [
    ...directories.map(name => ({ kind: "folder" as const, name })),
    ...files.map(file => ({ kind: "file" as const, ...file })),
  ] } };
}

function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  if (event.altKey || !["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(event.key)) return;
  const buttons = event.currentTarget.querySelectorAll("button");
  const current = event.target;
  if (!(current instanceof HTMLButtonElement)) return;
  event.preventDefault();
  const page = Math.max(1, Math.floor(event.currentTarget.clientHeight / current.offsetHeight));
  const step = event.key.startsWith("Page") ? page : 1;
  const index = Array.from(buttons).indexOf(current);
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : index + (event.key.endsWith("Down") ? step : -step);
  buttons[Math.max(0, Math.min(next, buttons.length - 1))]?.focus();
}

const entryTypes = {
  drive: { icon: HardDrive, action: "Abrir unidade", type: "Unidade local" },
  folder: { icon: Folder, action: "Abrir pasta", type: "Pasta" },
  file: { icon: Database, action: "Escolher", type: "Banco" },
};

function DirectoryEntries({ entries, selected, open }: {
  entries: Entry[]; selected: string | null; open: (entry: Entry) => void;
}) {
  return <List className="directory-entries" onKeyDown={moveFocus} onFocus={event => {
    // Uma parada de Tab para toda a lista, mesmo com milhares de itens.
    const current = event.target;
    if (!(current instanceof HTMLButtonElement)) return;
    const previous = event.currentTarget.querySelector<HTMLButtonElement>('button[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    current.tabIndex = 0;
  }}>
    {entries.map((entry, index) => {
      const { name, kind } = entry;
      const { icon: Icon, action, type } = entryTypes[kind];
      return <ListItem key={name}>
        <Button type="button" size="sm" variant="ghost" icon={<Icon size={17} aria-hidden="true" />}
          tabIndex={index === 0 ? 0 : -1} aria-label={action + " " + name} title={name}
          aria-pressed={kind === "file" ? selected === name : undefined} onClick={() => open(entry)}>
          <Box as="span" className="directory-name" dir="auto">{name}</Box>
          <Box as="span" className="directory-kind">{type}</Box>
          {kind !== "file" && <ChevronRight size={14} aria-hidden="true" />}
        </Button>
      </ListItem>;
    })}
  </List>;
}

function PickerScope({ desktop, shared }: { desktop: boolean; shared: boolean }) {
  const Icon = desktop ? HardDrive : ShieldCheck;
  return <Box className="directory-scope">
    <Box className="directory-scope-icon"><Icon size={20} aria-hidden="true" /></Box>
    <Box>
      <Text className="directory-scope-title">{desktop ? "Unidades locais" : "Pasta autorizada"}</Text>
      <Text className="directory-scope-detail">
        {desktop ? "Acesso conforme as permissões da sua conta no computador."
          : shared ? "Esta instalação compartilhada permite navegar apenas na pasta autorizada e em suas subpastas."
          : "No navegador, você pode explorar somente esta pasta e suas subpastas."}
      </Text>
    </Box>
  </Box>;
}

export function DatabasePathPicker({ id, host, port, root, administrator, onClose, onSelect }: PickerProps) {
  const desktop = root === "desktop";
  const rootId = desktop ? null : root.id;
  const rootLabel = desktop ? "Este computador" : root.label;
  // Aqui a presença da janela só determina o texto. O servidor já delimitou o acesso.
  const shared = !desktop && administrator && typeof window !== "undefined" && !!window.firebirdLocalPicker;
  const [location, setLocation] = useState<Location>({ segments: [] });
  const [history, setHistory] = useState<string[][]>([]);
  const [entries, setEntries] = useState<Entry[] | "failed" | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const { segments, pick } = location;
  const search = filter.trim().toLowerCase();
  const visible = Array.isArray(entries) ? entries.filter(entry => entry.name.toLowerCase().includes(search)) : [];
  const notice = useNotice();
  const accept = useEffectEvent(onSelect);
  const showError = useEffectEvent((message: string) => {
    setSelected(null);
    setEntries("failed");
    notice.error(message);
  });

  function navigate(next: string[], action: "open" | "back" | "retry" = "open") {
    if (action === "open") setHistory(current => [...current.slice(-63), segments]);
    if (action === "back") setHistory(current => current.slice(0, -1));
    setFilter("");
    setSelected(null);
    setEntries(null);
    setLocation({ segments: next });
  }
  function back() {
    const last = history.at(-1);
    if (last) navigate(last, "back");
  }
  function up() {
    if (segments.length) navigate(segments.slice(0, -1));
  }
  function open(entry: Entry) {
    if (entry.kind === "file") setSelected(entry.name);
    else navigate([...segments, entry.name]);
  }
  function confirm() {
    if (!selected || !Array.isArray(entries)) return;
    setEntries(null);
    setLocation({ segments, pick: selected });
  }

  useEffect(() => {
    // Revalide o arquivo na confirmação. Cancelar invalida até uma resposta em trânsito.
    let current = true;
    void readLocation(host, port, rootId, location).then(result => {
      if (!current) return;
      if (!result.ok) return showError(result.error.message);
      if (!location.pick) return setEntries(result.data.entries);
      const file = result.data.path ?? result.data.entries.find(item => item.kind === "file" && item.name === location.pick)?.database;
      if (file) accept(file);
      else showError("O arquivo não está mais disponível. Atualize a pasta.");
    }, () => {
      if (current) showError("Não foi possível consultar as pastas. Tente novamente.");
    });
    return () => { current = false; };
  }, [host, port, rootId, location]);

  useLayoutEffect(() => {
    const panel = document.getElementById(id);
    if (!panel) return;
    const first = panel.querySelector<HTMLButtonElement>(".directory-entries button, .directory-retry");
    (first ?? panel).focus({ preventScroll: true });
    const trail = panel.querySelector(".directory-trail");
    if (trail) trail.scrollLeft = trail.scrollWidth;
  }, [entries, id]);

  return <Dialog open portal title="Selecionar banco de dados" size="lg" presentation="compact"
    className="database-picker-dialog" onClose={onClose} footer={<>
      <Box className="directory-selection" role="status">
        <Database size={16} aria-hidden="true" />
        <Box as="span" title={selected ?? undefined} dir="auto">{selected ?? "*.fdb, *.gdb, *.ib"}</Box>
      </Box>
      <Button type="button" size="sm" variant="outline" onClick={onClose}>Cancelar</Button>
      <Button type="button" size="sm" tone="primary" disabled={!selected || !Array.isArray(entries)}
        loading={!!pick && entries === null} loadingLabel="Verificando…" onClick={confirm}>Selecionar</Button>
    </>}>
    <Section className="directory-content" id={id} aria-busy={entries === null}
      aria-label={desktop ? "Unidades e pastas locais" : "Pastas do servidor"} tabIndex={-1} onKeyDown={event => {
        if (!event.altKey || !["ArrowUp", "ArrowLeft"].includes(event.key)) return;
        event.preventDefault();
        if (event.key === "ArrowUp") up();
        else back();
      }}>
      <PickerScope desktop={desktop} shared={shared} />
      <Box className="directory-toolbar">
        <Box className="directory-location">
          <Button type="button" size="sm" variant="ghost" shape="square" iconOnly icon={<ArrowLeft size={17} />}
            aria-label="Voltar" title="Voltar (Alt + ←)" disabled={!history.length} onClick={back} />
          <Button type="button" size="sm" variant="ghost" shape="square" iconOnly icon={<ArrowUp size={17} />}
            aria-label="Pasta superior" title="Pasta superior (Alt + ↑)" disabled={!segments.length} onClick={up} />
          <Box as="nav" className="directory-trail" aria-label="Caminho atual">
            {[rootLabel, ...segments].map((name, index) => index === segments.length
              ? <Box as="span" key={index} aria-current="location" title={name}>{name}</Box>
              : <Button type="button" size="sm" variant="ghost" key={index} title={name}
                  onClick={() => navigate(segments.slice(0, index))}>{name}</Button>)}
          </Box>
        </Box>
        <Input label="Filtrar nesta pasta" value={filter} autoComplete="off" spellCheck={false}
          startIcon={<Search size={16} aria-hidden="true" />} disabled={!Array.isArray(entries)}
          onChange={event => { setFilter(event.currentTarget.value); setSelected(null); }}
          onKeyDown={event => {
            if (event.altKey || !["Enter", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            document.getElementById(id)?.querySelector<HTMLButtonElement>(".directory-entries button")?.focus();
          }} />
      </Box>
      <Box className="directory-browser">
        <Box className="directory-column-head" aria-hidden="true">
          <Box as="span">Nome</Box><Box as="span">Tipo</Box>
        </Box>
        {visible.length > 0
          ? <DirectoryEntries entries={visible} key={search} selected={selected} open={open} />
          : <Box className="directory-status">
            {entries === "failed"
              ? <Button type="button" size="sm" variant="outline" className="directory-retry" icon={<RefreshCw size={16} />}
                  onClick={() => navigate(segments, "retry")}>Tentar novamente</Button>
              : <>
                <FolderOpen size={34} aria-hidden="true" />
                <Text>{!entries ? (pick ? "Verificando banco…" : "Carregando pastas…")
                  : search ? "Nenhum nome corresponde ao filtro."
                  : desktop && !segments.length ? "Nenhuma unidade local disponível." : "Pasta sem bancos ou subpastas."}</Text>
              </>}
          </Box>}
        <Box className="directory-count" role="status">
          {Array.isArray(entries) && <>{search ? visible.length + " de " : ""}{entries.length} {entries.length === 1 ? "item" : "itens"}</>}
        </Box>
      </Box>
    </Section>
  </Dialog>;
}
