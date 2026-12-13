"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { saveSmtpSettingsAction } from "@/actions/smtp-settings";
import type { SmtpSecurity, SmtpSettings } from "@/lib/smtp-settings";
import { Input, Select, useNotice } from "@/components/ui/controls";
import { SettingsSave } from "@/components/ui/settings-save";
import { Box, Form, Heading, Section, Text } from "@/components/ui/primitives";
import { SettingsSwitch } from "@/components/ui/settings-switch";
import { PasswordConfirmation, type ConfirmOperation } from "./password-confirmation";
import "./smtp.css";

const modes: { value: SmtpSecurity; label: string }[] = [
  { value: "starttls", label: "STARTTLS" }, { value: "tls", label: "TLS implícito" }, { value: "plain", label: "Sem TLS" },
];
const standardPorts: Record<SmtpSecurity, number> = { starttls: 587, tls: 465, plain: 25 };

export function SmtpPanel({ settings }: { settings: SmtpSettings }) {
  const [saved, setSaved] = useState(settings);
  const [draft, setDraft] = useState(settings);
  const [authenticate, setAuthenticate] = useState(Boolean(settings.username));
  const [confirming, setConfirming] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const notice = useNotice();
  const router = useRouter();
  const useCredentials = draft.security !== "plain" && authenticate;
  const keepPassword = saved.hasPassword && saved.host === draft.host.trim() && saved.port === draft.port
    && saved.security === draft.security && saved.username === draft.username.trim();

  function edit(values: Partial<SmtpSettings>) {
    setDraft(current => ({ ...current, ...values }));
  }

  function changeSecurity(value: string) {
    const mode = modes.find(option => option.value === value)?.value;
    if (mode) edit({ security: mode, port: draft.port === standardPorts[draft.security] ? standardPorts[mode] : draft.port });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConfirming(true);
  }

  async function save(password: string, run: ConfirmOperation) {
    const form = formRef.current;
    if (!form) return;
    // A senha salva está vinculada ao servidor, à porta, à segurança e ao usuário.
    const { host, port, security, senderName, senderEmail, username } = draft.enabled ? draft : saved;
    const smtpPassword = draft.enabled && useCredentials ? String(new FormData(form).get("smtpPassword") ?? "") : "";
    await run(() => saveSmtpSettingsAction({
      enabled: draft.enabled, host, port, security, senderName, senderEmail,
      username: draft.enabled && !useCredentials ? "" : username, smtpPassword, password,
    }), result => {
      setConfirming(false);
      form.reset();
      setSaved(result);
      setDraft(result);
      setAuthenticate(Boolean(result.username));
      notice.success("Configuração de e-mail salva.");
      router.refresh();
    });
  }

  return <>
    <Form ref={formRef} className="smtp-form" onSubmit={submit} autoComplete="off">
      <SettingsSwitch label="Permitir envio de e-mails do console" checked={draft.enabled}
        onChange={enabled => edit({ enabled })} disabled={confirming} />
      <Box className="smtp-columns">
        <Section className="smtp-fields" aria-labelledby="smtp-server-heading">
          <Heading level={2} id="smtp-server-heading" className="panel-title">Servidor SMTP</Heading>
          <Input label="Servidor SMTP" name="host" value={draft.host} autoComplete="off" spellCheck={false} disabled={!draft.enabled} required={draft.enabled}
            onChange={event => edit({ host: event.currentTarget.value })} />
          <Box className="smtp-connection">
            <Select label="Segurança da conexão" options={modes} value={draft.security} onChange={changeSecurity} disabled={!draft.enabled} />
            <Input label="Porta" type="number" name="port" value={draft.port || ""} min={1} max={65535} disabled={!draft.enabled} required={draft.enabled}
              onChange={event => edit({ port: Number(event.currentTarget.value) })} />
          </Box>
          {draft.security === "plain" ? <Text className="field-help">O modo sem TLS usa um relay sem autenticação.</Text> : <>
            <SettingsSwitch label="Autenticar no servidor SMTP" checked={authenticate} onChange={setAuthenticate} disabled={!draft.enabled} />
            {authenticate && <>
              <Input label="Usuário SMTP" name="username" autoComplete="section-smtpservice username" disabled={!draft.enabled} required={draft.enabled} value={draft.username}
                onChange={event => edit({ username: event.currentTarget.value })} />
              <Input label="Senha SMTP" name="smtpPassword" type="password" autoComplete="section-smtpservice new-password"
                disabled={!draft.enabled} required={draft.enabled && !keepPassword}
                helperText={draft.enabled && keepPassword ? "Deixe em branco para manter a senha cadastrada." : undefined} />
            </>}
          </>}
        </Section>
        <Section className="smtp-fields" aria-labelledby="smtp-sender-heading">
          <Heading level={2} id="smtp-sender-heading" className="panel-title">Remetente e entrega</Heading>
          <Input label="Nome do remetente" name="senderName" value={draft.senderName} autoComplete="section-smtpsender name" disabled={!draft.enabled}
            onChange={event => edit({ senderName: event.currentTarget.value })} />
          <Input label="E-mail do remetente" type="email" name="senderEmail" value={draft.senderEmail} disabled={!draft.enabled} required={draft.enabled} autoComplete="section-smtpsender email"
            onChange={event => edit({ senderEmail: event.currentTarget.value })} />
          <Text className="field-help">{draft.enabled !== saved.enabled
            ? (draft.enabled ? "Salve para ativar o envio de e-mails." : "Salve para desativar o envio e manter a configuração cadastrada.")
            : (saved.enabled ? "Envio de e-mails ativado." : "Envio de e-mails desativado.")}</Text>
        </Section>
      </Box>
      <SettingsSave label="Salvar configuração de e-mail" />
    </Form>
    {confirming && <PasswordConfirmation title="Salvar configuração de e-mail" administrator
      onClose={() => setConfirming(false)} onConfirm={save} />}
  </>;
}
