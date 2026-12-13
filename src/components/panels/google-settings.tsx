"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { saveGoogleSettingsAction } from "@/actions/google-settings";
import type { GoogleSettings } from "@/lib/google-settings";
import { Input, useNotice } from "@/components/ui/controls";
import { SettingsSave } from "@/components/ui/settings-save";
import { SettingsSwitch } from "@/components/ui/settings-switch";
import { Form, Heading, Section, Text } from "@/components/ui/primitives";
import { PasswordConfirmation, type ConfirmOperation } from "./password-confirmation";

export function GoogleSettingsPanel({ settings }: { settings: GoogleSettings }) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [clientId, setClientId] = useState(settings.clientId);
  const [saved, setSaved] = useState(settings);
  const [confirming, setConfirming] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const notice = useNotice();
  const router = useRouter();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConfirming(true);
  }

  async function save(password: string, run: ConfirmOperation) {
    const form = formRef.current;
    if (!form) return;
    // Desligar o provedor deve preservar o par salvo, mesmo com alterações em rascunho.
    const credentials = enabled
      ? { clientId, clientSecret: String(new FormData(form).get("clientSecret") ?? "") }
      : { clientId: saved.clientId, clientSecret: "" };
    await run(() => saveGoogleSettingsAction({ enabled, ...credentials, password }), result => {
      setConfirming(false);
      form.reset();
      setSaved(result);
      setClientId(result.clientId);
      setEnabled(result.enabled);
      notice.success("Configuração do Google salva.");
      router.refresh();
    });
  }

  return <Section className="security-tab-section security-google-settings" aria-labelledby="google-settings-heading">
    <Heading level={2} className="panel-title" id="google-settings-heading">Configuração do Google</Heading>
    <Text className="panel-description">Cadastre a URI abaixo no cliente OAuth do tipo aplicativo da Web no Google Cloud.</Text>
    <Form ref={formRef} className="invite-form" onSubmit={submit} autoComplete="off">
      <SettingsSwitch label="Permitir login com Google" checked={enabled} onChange={setEnabled} disabled={confirming} />
      <Input label="URI de redirecionamento" value={settings.redirectUri} readOnly disabled={!enabled} spellCheck={false}
        onFocus={event => event.currentTarget.select()} />
      <Input name="clientId" label="Client ID do Google" value={clientId} onChange={event => setClientId(event.currentTarget.value)}
        disabled={!enabled} required={enabled} autoComplete="off" spellCheck={false} />
      <Input name="clientSecret" type="password" label="Client secret do Google" disabled={!enabled}
        required={enabled && !saved.hasClientSecret} autoComplete="section-googleoauth new-password" spellCheck={false}
        helperText={enabled && saved.hasClientSecret ? "Deixe em branco para manter o segredo cadastrado." : undefined} />
      <SettingsSave label="Salvar configuração do Google" />
    </Form>
    {confirming && <PasswordConfirmation title="Salvar configuração do Google" administrator
      onClose={() => setConfirming(false)} onConfirm={save} />}
  </Section>;
}
