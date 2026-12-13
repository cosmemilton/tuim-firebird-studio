"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createAndSendInvitationAction, createInvitationAction, getInvitationLinkAction, revokeInvitationAction, sendInvitationAction } from "@/actions/invitations";
import type { InvitationLink, InvitationSummary } from "@/lib/action-result";
import { formatMailTimeUtc } from "@/lib/mail-history";
import { Box, Form, Heading, Inline, List, ListItem, Section, Text } from "@/components/ui/primitives";
import { AddDialogButton, Button, Input, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { SettingsSwitch } from "@/components/ui/settings-switch";
import { Clipboard, Inbox, Link2, Mail, X } from "@/components/ui/icons";
import { useOperation } from "./use-operation";
import "./invitations.css";

const statusLabels: Record<InvitationSummary["status"], string> = {
  pending: "Pendente", used: "Utilizado", revoked: "Revogado", expired: "Expirado",
};
const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "UTC" });

export function InvitationsPanel({ invitations, smtpEnabled }: { invitations: InvitationSummary[]; smtpEnabled: boolean }) {
  const router = useRouter();
  const notice = useNotice();
  const { busy, run } = useOperation();
  const [generated, setGenerated] = useState<InvitationLink | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState("");
  const [selectManually, setSelectManually] = useState("");
  const [deliver, setDeliver] = useState(true);
  const sendOnCreate = smtpEnabled && deliver;

  useEffect(() => {
    if (selectManually && selectManually === generated?.url) {
      const input = document.getElementById("generated-invite") as HTMLInputElement | null;
      input?.focus();
      input?.select();
      setSelectManually("");
    }
  }, [generated, selectManually]);

  function displayLink(result: InvitationLink) {
    setGenerated(result);
    setCopiedUrl("");
  }

  function showLink(result: InvitationLink, delivery?: "sent" | "failed") {
    displayLink(result);
    setCreateOpen(false);
    if (delivery === "failed") notice.error("Não foi possível confirmar o envio por e-mail. Copie o link ou tente novamente.");
    else if (delivery === "sent") notice.success("O servidor de e-mail aceitou o convite para envio.");
    else notice.success("Convite criado. Copie o link para entregá-lo.");
    router.refresh();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    if (sendOnCreate) {
      void run(() => createAndSendInvitationAction(email), result => showLink(result, result.delivery));
      return;
    }
    void run(() => createInvitationAction(email), result => showLink(result));
  }

  function send(invitation: InvitationSummary) {
    const token = generated?.id === invitation.id ? generated.token : undefined;
    void run(() => sendInvitationAction(invitation.id, token), result => showLink(result, result.delivery));
  }

  function revoke(invitation: InvitationSummary) {
    void run(() => revokeInvitationAction(invitation.id), () => {
      if (generated?.id === invitation.id) setGenerated(null);
      notice.success("Convite revogado.");
      router.refresh();
    });
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      notice.success("Link do convite copiado.");
    } catch {
      setSelectManually(url);
      notice.error("Copie manualmente o link selecionado.");
    }
  }

  function copyPending(invitation: InvitationSummary) {
    if (generated?.id === invitation.id) {
      void copy(generated.url);
      return;
    }
    void run(() => getInvitationLinkAction(invitation.id), result => {
      displayLink(result);
      void copy(result.url);
    });
  }

  return <>
    <Section className="panel invitations-history" aria-labelledby="invitation-history-title">
      <Box className="history-heading">
        <Box className="invitation-list-title">
          <Heading level={2} className="panel-title" id="invitation-history-title">Histórico de convites</Heading>
          <Inline className="quantity">{invitations.length}</Inline>
        </Box>
        <AddDialogButton label="Novo convite" className="invitation-add" open={createOpen} disabled={busy}
          onOpen={() => { setDeliver(true); setCreateOpen(true); }} />
      </Box>
      {invitations.length === 0 ? <Box className="history-empty">
        <Box className="empty-icon"><Inbox size={28} strokeWidth={1.5} aria-hidden="true" /></Box>
        <Heading level={3} className="empty-title">Nenhum convite criado</Heading>
      </Box> : <List className="invite-list" aria-label="Convites">
        {invitations.map(invitation => <ListItem key={invitation.id} className="invitation-item">
          <Box className="invite-row">
            <Box className="row-icon"><Mail strokeWidth={1.9} aria-hidden="true" /></Box>
            <Box className="invite-recipient">
              <Text className="email">{invitation.email}</Text>
              <Text className="expires">Validade até {dateFormat.format(new Date(invitation.expiresAt))} (UTC)</Text>
              {invitation.lastSentAt && <Text className="expires">Envio aceito em {formatMailTimeUtc(invitation.lastSentAt)} (UTC)</Text>}
            </Box>
            <Box className="invitation-state">
              <Inline className={`status status-${invitation.status}`}>{statusLabels[invitation.status]}</Inline>
              {invitation.status === "pending" && <Box className="invitation-actions" role="group" aria-label={`Ações do convite de ${invitation.email}`}>
                <Button variant="ghost" size="sm" shape="square" iconOnly
                  aria-label={`Copiar link do convite de ${invitation.email}`} title="Copiar link do convite"
                  icon={<Clipboard size={16} />} disabled={busy} onClick={() => copyPending(invitation)} />
                {smtpEnabled && <Button variant="ghost" size="sm" shape="square" iconOnly
                  aria-label={`Enviar convite por e-mail para ${invitation.email}`} title="Enviar por e-mail"
                  icon={<Mail size={16} />} disabled={busy} onClick={() => send(invitation)} />}
                <Button variant="ghost" size="sm" shape="square" iconOnly
                  aria-label={`Revogar convite de ${invitation.email}`} title="Revogar convite"
                  icon={<X size={16} />} disabled={busy} onClick={() => revoke(invitation)} />
              </Box>}
            </Box>
          </Box>
          {generated?.id === invitation.id && invitation.status === "pending" && <Box className="invitation-link">
            <Input id="generated-invite" label="Link do convite" value={generated.url} readOnly
              onFocus={event => event.currentTarget.select()} />
            <Button size="sm" variant="outline" icon={<Clipboard size={16} />} onClick={() => void copy(generated.url)}>
              {copiedUrl === generated.url ? "Copiar novamente" : "Copiar link"}
            </Button>
          </Box>}
        </ListItem>)}
      </List>}
    </Section>
    <Dialog open={createOpen} onClose={() => setCreateOpen(false)} title="Novo convite" presentation="compact"
      size="md" showClose={false} dismissible={!busy} portal>
      <Form onSubmit={submit} actions={<>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setCreateOpen(false)}>Cancelar</Button>
        <Button type="submit" size="sm" tone="primary" icon={sendOnCreate ? <Mail size={16} /> : <Link2 size={16} />} loading={busy}
          loadingLabel="Aguarde…">{sendOnCreate ? "Gerar e enviar convite" : "Gerar convite"}</Button>
      </>}>
        <Input type="email" name="email" label="E-mail da pessoa" required maxLength={254} autoComplete="email" />
        {smtpEnabled && <SettingsSwitch label="Enviar por e-mail" checked={deliver} onChange={setDeliver} disabled={busy} />}
      </Form>
    </Dialog>
  </>;
}

