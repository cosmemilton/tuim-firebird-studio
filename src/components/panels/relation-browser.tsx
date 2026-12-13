"use client";

import { useEffect, useState } from "react";
import { getFirebirdRowsAction } from "@/actions/firebird-catalog";
import type { FirebirdGrid, FirebirdRelation } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { Button, Select, useNotice } from "@/components/ui/controls";
import { Box, Text } from "@/components/ui/primitives";
import { CatalogGrid } from "./catalog-presentation";

type Props = {
  record: FirebirdConnection;
  links: FirebirdRelation[];
  temporary?: FirebirdLogin;
  master?: FirebirdGrid;
  onAuthorizationFailure?: () => void;
};

function LinkedRows({ record, temporary, master, link, row, onAuthorizationFailure }: Props & {
  master: FirebirdGrid; link: FirebirdRelation; row: (string | null)[];
}) {
  const [grid, setGrid] = useState<FirebirdGrid>();
  const [status, setStatus] = useState("Consultando registros relacionados…");
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  const notice = useNotice();
  useEffect(() => {
    let current = true;
    const matches = [];
    for (const { local, remote } of link.fields) {
      const value = row[master.columns.indexOf(local)];
      if (value === null) { setStatus("Sem vínculo. A chave contém NULL."); return; }
      if (value === undefined || Array.from(value).length > 512 || ["[Binário]", "[Array]"].includes(value)) {
        setStatus("O valor da chave não está disponível por inteiro nesta amostra.");
        return;
      }
      matches.push({ column: remote, value });
    }
    setFailed(false);
    const target = { kind:"table" as const, name:link.table };
    void getFirebirdRowsAction(record.id, record.revision, target, temporary, { matches }).then(reply => {
      if (!current) return;
      if (reply.ok) { setGrid(reply.data); return; }
      setFailed(true);
      notice.error(reply.error.message);
      if (["UNAUTHENTICATED","FORBIDDEN","MFA_REQUIRED","NOT_FOUND","CONFLICT"].includes(reply.error.code)) onAuthorizationFailure?.();
    }).catch(() => { if (current) { setFailed(true); notice.error("Não foi possível consultar os registros vinculados."); } });
    return () => { current = false; };
  }, [master, link, row, retry, record.id, record.revision, temporary]);
  if (failed) return <Button type="button" variant="outline" size="sm" onClick={() => setRetry(n => n+1)}>Recarregar detalhes</Button>;
  if (!grid) return <Box role="status">{status}</Box>;
  return <>
    <CatalogGrid grid={grid} label={"Registros relacionados de " + link.table} emptyText="Nenhum registro relacionado." />
    {grid.truncated && <Text className="fb-grid-footer">Primeiras 50 linhas. Há outros registros relacionados.</Text>}
  </>;
}

export function RelationBrowser(props: Props) {
  const { links, master } = props;
  const [relation, setRelation] = useState(0);
  const [current, setCurrent] = useState(0);
  const link = links[relation] ?? links[0];
  if (!master || !link) return null;
  if (!master.rows.length) return <Text className="object-state">A tabela não possui registros para relacionar.</Text>;
  const index = Math.min(current, master.rows.length - 1);
  const row = master.rows[index];
  const columns = link.fields.map(f => f.local);
  return <Box className="fb-object-section">
    <Box className="connection-two-cols">
      <Select label="Relacionamento" value={String(links.indexOf(link))} onChange={v => setRelation(Number(v))}
        options={links.map((entry,i) => ({ value:String(i), label:(entry.incoming ? "Detalhes em " : "Referência em ") + entry.table + " · " + entry.constraint }))} />
      <Select label="Registro da amostra" value={String(index)} onChange={v => setCurrent(Number(v))}
        options={master.rows.map((values,i) => ({ value:String(i), label:(i+1) + " · " + columns.map(name => name + " = " + (values[master.columns.indexOf(name)] ?? "NULL")).join(", ") }))} />
    </Box>
    <CatalogGrid grid={{ columns:master.columns, rows:[row], truncated:false }} label="Registro selecionado" emptyText="" />
    <Text className="fb-object-note">{link.fields.map(f => f.local + " → " + link.table + "." + f.remote).join(" · ")}</Text>
    <LinkedRows key={JSON.stringify([index, link.constraint, link.incoming, row])} {...props} master={master} link={link} row={row} />
  </Box>;
}
