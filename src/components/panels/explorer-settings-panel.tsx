"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { saveFirebirdClientsAction, saveFolderNavigationAction } from "@/actions/explorer-settings";
import type { ExplorerSettings, FirebirdClientProfile } from "@/lib/explorer-settings";
import { Button, Input, useNotice } from "@/components/ui/controls";
import { Plus, X } from "@/components/ui/icons";
import { Box, Form, Heading, Section, Text } from "@/components/ui/primitives";
import { SettingsSave } from "@/components/ui/settings-save";
import { SettingsSwitch } from "@/components/ui/settings-switch";
import { PasswordConfirmation, type ConfirmOperation } from "./password-confirmation";
import "./explorer-settings.css";

const saveLabels = {
  clients: "Salvar clientes Firebird",
  navigation: "Salvar navegação por pastas",
};

export function ExplorerSettingsPanel({ settings, desktop }: { settings: ExplorerSettings; desktop?: boolean }) {
  const [clients, setClients] = useState(settings.clients);
  const [enabled, setEnabled] = useState(settings.enabled);
  const [revision, setRevision] = useState(settings.revision);
  const [confirming, setConfirming] = useState<keyof typeof saveLabels | null>(null);
  const notice = useNotice();
  const router = useRouter();

  function editClient(key: string, values: Partial<FirebirdClientProfile>) {
    setClients(current => current.map(client => client.key === key ? { ...client, ...values } : client));
  }

  function submit(event: FormEvent<HTMLFormElement>, section: keyof typeof saveLabels) {
    event.preventDefault();
    setConfirming(section);
  }

  function save(password: string, run: ConfirmOperation) {
    const savingClients = confirming === "clients";
    return run(() => savingClients
      ? saveFirebirdClientsAction({ clients, revision, password })
      : saveFolderNavigationAction({ enabled, revision, password }), saved => {
      // A revisão é compartilhada, mas cada formulário mantém seu próprio rascunho.
      setRevision(saved.revision);
      if (savingClients) setClients(saved.clients);
      else setEnabled(saved.enabled);
      setConfirming(null);
      notice.success(savingClients ? "Clientes Firebird salvos." : "Navegação por pastas salva.");
      router.refresh();
    });
  }

  return <>
    <Section className="explorer-settings">
      <Form className="explorer-settings-form" aria-labelledby="firebird-clients-heading" onSubmit={event => submit(event, "clients")}>
        <Box className="explorer-settings-section">
          <Box className="explorer-client-heading">
            <Heading level={2} className="panel-title" id="firebird-clients-heading">Clientes Firebird</Heading>
            <Button type="button" size="sm" variant="outline" icon={<Plus size={15} />} disabled={!!confirming}
              onClick={() => setClients([...clients, { key: crypto.randomUUID(), name: "", path: "" }])}>Adicionar cliente</Button>
          </Box>
          <Text className="field-help">O perfil Padrão da instalação já está disponível. Para adicionar outro cliente fbclient 3 ou superior, informe o nome e o caminho da biblioteca {desktop ? "neste computador" : "no servidor do console"}.</Text>
          {clients.map((client, index) => <Box className="explorer-client-row" key={client.key}>
            <Input label="Nome do cliente" value={client.name} required maxLength={100} autoComplete="off"
              onChange={event => editClient(client.key, { name: event.currentTarget.value })} />
            <Input label="Caminho da biblioteca" value={client.path} required autoComplete="off" spellCheck={false}
              onChange={event => editClient(client.key, { path: event.currentTarget.value })} />
            <Button type="button" iconOnly shape="square" variant="ghost" icon={<X size={16} />} disabled={!!confirming}
              title="Remover perfil" aria-label={`Remover perfil ${client.name || index + 1}`}
              onClick={() => setClients(clients.filter(item => item.key !== client.key))} />
          </Box>)}
        </Box>
        <SettingsSave label={saveLabels.clients} />
      </Form>
      {!desktop && <Form className="explorer-settings-form" aria-labelledby="browse-settings-heading" onSubmit={event => submit(event, "navigation")}>
        <Box className="explorer-settings-section">
          <Heading level={2} className="panel-title" id="browse-settings-heading">Navegação por pastas</Heading>
          <SettingsSwitch label="Permitir navegar pelas pastas do servidor" checked={enabled} onChange={setEnabled} disabled={!!confirming} />
          <Text className="field-help">{settings.desktopBrowse
            ? "Na janela pessoal, o Administrator pode procurar bancos em unidades locais com as permissões da conta do Windows."
            : settings.usesInstallationFolder
            ? "Em conexões locais, o seletor abre a subpasta “bancos” do diretório de dados do console."
            : "Em conexões locais, o seletor abre a pasta já autorizada na instalação."}</Text>
        </Box>
        <SettingsSave label={saveLabels.navigation} />
      </Form>}
    </Section>
    {confirming && <PasswordConfirmation title={saveLabels[confirming]} administrator
      onClose={() => setConfirming(null)} onConfirm={save} />}
  </>;
}
