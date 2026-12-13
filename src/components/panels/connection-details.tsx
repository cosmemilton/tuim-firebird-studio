import { useState, type Ref } from "react";
import { Database, X } from "@/components/ui/catalog-icons";
import { Button } from "@/components/ui/controls";
import { Box, Heading, Section } from "@/components/ui/primitives";
import type { FirebirdConnection } from "@/lib/firebird-connections";
import type { FirebirdCatalog } from "@/lib/firebird-catalog";
import { ConnectionDetailValue } from "./connection-detail-value";

const number = new Intl.NumberFormat("pt-BR");
const sizes = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
function formatSize(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const unit = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(bytes || 1) / Math.log(1024))));
  return sizes.format(bytes / (1024 ** unit)) + " " + units[unit];
}

export function ConnectionDetails({ record, catalog, client, toggleRef, onClose }: {
  record: FirebirdConnection; catalog: FirebirdCatalog | null; client?: string;
  toggleRef: Ref<HTMLButtonElement>; onClose: () => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const m = catalog?.metadata;
  const host = record.host.includes(":") ? "[" + record.host + "]" : record.host;
  const facts: [string, string][] = [
    ["Servidor e porta", host + ":" + record.port], ["Cliente Firebird", client ?? "Padrão da instalação"],
    ["Meu usuário Firebird", record.username || "Não informado"], ["Caminho ou alias do banco", record.database],
    ["Role", record.role || "Padrão do usuário"], ["Charset do registro", record.charset],
  ];
  if (m?.version) facts.push(["Versão do servidor", m.version]);
  if (m?.ods) facts.push(["ODS", m.ods]);
  if (m?.pageSize != null) facts.push(["Tamanho da página", number.format(m.pageSize) + " B"]);
  if (m?.pages != null) facts.push(["Páginas alocadas", number.format(m.pages)]);
  if (m?.allocatedBytes != null) facts.push(["Tamanho alocado (estimado)", formatSize(m.allocatedBytes)]);
  if (m?.charset) facts.push(["Charset do banco", m.charset]);
  if (m?.dialect != null) facts.push(["Dialeto SQL", String(m.dialect)]);
  return <Section key={record.id} tabIndex={-1} id="explorer-connection-details" aria-label="Detalhes da conexão" className="explorer-details" data-testid="connection-details">
    <Box className="explorer-details-heading"><Database size={18} aria-hidden="true" />
      <Box className="explorer-detail-summary"><Heading level={2}>Detalhes da conexão</Heading><Box className="explorer-detail-name">
        <ConnectionDetailValue value={record.name} activeId={activeId} setActiveId={setActiveId} />
      </Box></Box>
      <Button ref={toggleRef} type="button" iconOnly variant="ghost" size="sm" shape="square"
        className="explorer-details-close" aria-label="Fechar detalhes da conexão" title="Fechar detalhes da conexão"
        icon={<X size={15} aria-hidden="true" />} onClick={onClose} />
    </Box>
    <Box as="dl" className="explorer-details-list" aria-label="Propriedades da conexão" tabIndex={0}>
      {facts.map(([label, value]) => <Box key={label}>
        <Box as="dt">{label}</Box><Box as="dd"><ConnectionDetailValue value={value} activeId={activeId} setActiveId={setActiveId} /></Box>
      </Box>)}
    </Box>
  </Section>;
}
