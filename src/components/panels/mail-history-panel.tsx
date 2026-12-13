"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { mailHistoryAction, retryMailAction } from "@/actions/mail";
import type { ActionResult } from "@/lib/action-result";
import { formatMailTimeUtc, mailReasons, mailStatuses, mailTypes, type MailEntry } from "@/lib/mail-history";
import { ActionButton, useNotice } from "@/components/ui/controls";
import { Inbox } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { Box, Inline, Section, Text } from "@/components/ui/primitives";
import { useOperation } from "./use-operation";
import "./mail.css";

export type MailPage = { entries: MailEntry[]; hasNext: boolean };
export function MailHistoryPanel({ initial }: { initial: MailPage }) {
  const [page, setPage] = useState<(MailPage & { index: number }) | null>({ ...initial, index: 0 });
  const router = useRouter();
  const notice = useNotice();
  const { busy, run } = useOperation();
  function update(index: number, action: () => Promise<ActionResult<MailPage>>) {
    void run(async () => {
      const result = await action();
      if (!result.ok && ["FORBIDDEN", "UNAUTHENTICATED", "MFA_REQUIRED"].includes(result.error.code)) {
        setPage(null);
        router.refresh();
      }
      return result;
    }, result => setPage({ ...result, index }));
  }
  function read(index: number) {
    update(index, () => mailHistoryAction(index));
  }
  function retry(id: string) {
    update(0, async () => {
      const result = await retryMailAction(id);
      if (!result.ok) return result;
      if (result.data === "sent") notice.success("O servidor SMTP aceitou o reenvio.");
      else notice.error("O reenvio não foi confirmado. Confira a nova tentativa no histórico.");
      return mailHistoryAction(0);
    });
  }
  if (!page) return null;
  return <>
    <PageHeader title="Histórico de e-mail" icon={<Inbox />}
      description="Tentativas dos últimos 90 dias. Destinatários ficam mascarados. Aceite pelo SMTP não comprova a entrega na caixa de entrada."
      actions={<ActionButton type="button" variant="outline" disabled={busy} onClick={() => read(0)}>Atualizar</ActionButton>} />
    <Section className="mail-history" aria-label="Histórico de e-mail">
      {page.entries.length ? <Box className="mail-table" role="table" aria-label="Tentativas de envio">
        <Box className="mail-row mail-columns" role="row"><Box role="columnheader">Evento</Box><Box role="columnheader">Destinatário</Box><Box role="columnheader">Data (UTC)</Box><Box role="columnheader">Situação</Box><Box role="columnheader">Ação</Box></Box>
        {page.entries.map(entry => <Box className="mail-row" role="row" key={entry.id}>
          <Box role="cell" className="mail-primary">{mailTypes[entry.kind]}</Box>
          <Box role="cell">{entry.recipient}</Box>
          <Box role="cell">{formatMailTimeUtc(entry.at)}</Box>
          <Box role="cell"><Inline>{mailStatuses[entry.status]}</Inline>{entry.reason && <Text className="field-help">{mailReasons[entry.reason]}</Text>}</Box>
          <Box role="cell">{entry.retryable && <ActionButton type="button" variant="outline" size="sm" disabled={busy} onClick={() => retry(entry.id)}>Reenviar convite</ActionButton>}</Box>
        </Box>)}
      </Box> : <Text className="field-help">Nenhuma tentativa registrada nesta página.</Text>}
      <Box className="mail-pagination">
        <ActionButton type="button" size="sm" variant="outline" disabled={busy || page.index === 0} onClick={() => read(page.index - 1)}>Anterior</ActionButton>
        <Text className="field-help">Página {page.index + 1}</Text>
        <ActionButton type="button" size="sm" variant="outline" disabled={busy || !page.hasNext} onClick={() => read(page.index + 1)}>Próxima</ActionButton>
      </Box>
    </Section>
  </>;
}
