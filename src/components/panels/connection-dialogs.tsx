"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { removeFirebirdConnectionAction, saveFirebirdConnectionAction, saveFirebirdCredentialsAction, testFirebirdDraftAction } from "@/actions/firebird-connections";
import { canBrowseDatabase, isLocalFirebirdHost, type ExplorerOptions } from "@/lib/explorer-settings";
import type { ConnectionCredentials, ConnectionInput, FirebirdConnection, FirebirdExplorerState, FirebirdLogin } from "@/lib/firebird-connections";
import { Button, DialogIconButton, Input, PasswordInput, Select, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { X } from "@/components/ui/icons";
import { Checkbox, FolderOpen, PlugZap, Save } from "@/components/ui/explorer-controls";
import { Box, Form, Heading, Section, Text } from "@/components/ui/primitives";
import { SettingsSwitch } from "@/components/ui/settings-switch";
import { DatabasePathPicker } from "./database-path-picker";
import { useOperation } from "./use-operation";

const charsets = ["UTF8", "NONE", "WIN1252", "ISO8859_1", "ISO8859_15", "ASCII", "OCTETS", "DOS850", "UNICODE_FSS"];
const charsetOptions = [...charsets.map(value => ({ value, label: value })), { value: "custom", label: "Outro charset" }];

function readCredentials(data: FormData): ConnectionCredentials {
  return { username: String(data.get("username") ?? ""), password: String(data.get("firebirdPassword") ?? ""),
    clearPassword: data.has("clearPassword") };
}

function CredentialFields({ record, sameTarget = true, temporary = false }: {
  record?: FirebirdConnection; sameTarget?: boolean; temporary?: boolean;
}) {
  const [username, setUsername] = useState(record?.username ?? "");
  const [clear, setClear] = useState(false);
  const saved = Boolean(!temporary && record?.hasPassword && sameTarget && username.trim() === record.username);
  return <>
    <Box className="connection-two-cols">
      <Input label="Usuário Firebird" name="username" value={username} autoComplete="off" spellCheck={false} required={temporary}
        onChange={event => setUsername(event.currentTarget.value)} />
      <PasswordInput name="firebirdPassword" label="Senha Firebird" autoComplete="new-password" disabled={clear} required={temporary}
        helperText={saved && !clear ? "Deixe em branco para manter a senha salva." : undefined} />
    </Box>
    {!temporary && record?.hasPassword && <Checkbox label="Remover senha salva" name="clearPassword" checked={clear}
      onChange={event => setClear(event.currentTarget.checked)} />}
  </>;
}

function pickerContext(options: ExplorerOptions, administrator: boolean, host: string, port: string) {
  // The inferred target is only for listing local files. It never enters the connection draft.
  const localHost = host.trim() || "localhost";
  const localPort = port.trim() ? Number(port) : 3050;
  const root = administrator && options.desktopBrowse ? "desktop" as const : options.browseRoot;
  const unavailable = !isLocalFirebirdHost(localHost) ? "Servidor remoto. Informe o caminho ou alias manualmente."
    : !root ? "Pasta autorizada indisponível. Informe o caminho ou alias manualmente."
    : !canBrowseDatabase(options, localHost, localPort) ? "Informe uma porta válida para procurar o banco." : null;
  return { host: localHost, port: localPort, root, unavailable, visible: !!(root || options.navigationEnabled) };
}

type SavedProps = { onClose: () => void; onSaved: (record: FirebirdConnection) => void };
export function ConnectionDialog({ record, users, options, administrator, desktop = false, onSaved, onClose }: SavedProps & {
  desktop?: boolean;
  record?: FirebirdConnection; users: FirebirdExplorerState["users"]; options: ExplorerOptions; administrator: boolean;
}) {
  const { busy, run } = useOperation();
  const notice = useNotice();
  const [host, setHost] = useState(record?.host ?? "");
  const [port, setPort] = useState(String(record?.port ?? 3050));
  const [database, setDatabase] = useState(record?.database ?? "");
  const [browsing, setBrowsing] = useState(false);
  const browseButton = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
  const formId = useId();
  const picker = pickerContext(options, administrator, host, port);
  const browseRoot = picker.unavailable ? null : picker.root;
  const showPicker = browsing && browseRoot !== null;
  const [testing, setTesting] = useState(false);
  const [clientKey, setClientKey] = useState(record?.clientKey ?? "default");
  const [charset, setCharset] = useState(record && !charsets.includes(record.charset) ? "custom" : record?.charset ?? "UTF8");
  const [shared, setShared] = useState(record?.scope === "shared");
  const [recipients, setRecipients] = useState(record?.shareUserIds ?? []);
  const sameTarget = !!record && host.trim().toLowerCase() === record.host.toLowerCase() && Number(port) === record.port
    && database.trim() === record.database && clientKey === record.clientKey;

  useLayoutEffect(() => {
    if (!showPicker) return;
    const parent = browseButton.current?.closest<HTMLElement>('[role="dialog"]');
    if (!parent) return;
    parent.inert = true;
    return () => { parent.inert = false; };
  }, [showPicker]);

  function closePicker() {
    setBrowsing(false);
    requestAnimationFrame(() => browseButton.current?.focus({ preventScroll: true }));
  }

  function readDraft(element: HTMLFormElement): ConnectionInput {
    const form = new FormData(element);
    return {
      id: record?.id, revision: record?.revision, name: String(form.get("name") ?? ""),
      environment: String(form.get("environment") ?? ""), scope: shared ? "shared" : "personal",
      host, port: Number(port), database, clientKey, role: String(form.get("role") ?? ""),
      charset: charset === "custom" ? String(form.get("customCharset") ?? "") : charset,
      shareUserIds: shared ? recipients : [], credentials: readCredentials(form),
    };
  }

  function test(element: HTMLFormElement | null) {
    if (!element || busy || showPicker) return;
    const draft = readDraft(element);
    setTesting(true);
    void run(() => testFirebirdDraftAction(draft), () => {
      notice.success("Conexão testada com sucesso. As alterações ainda não foram salvas.");
    }).finally(() => setTesting(false));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || showPicker) return;
    const draft = readDraft(event.currentTarget);
    void run(() => saveFirebirdConnectionAction(draft), result => {
      notice.success(record ? "Registro atualizado." : "Banco registrado.");
      onSaved(result);
    });
  }
  return <><Dialog open title={record ? "Editar registro" : "Registrar banco"} onClose={onClose} size="lg" portal
    className="connection-dialog connection-record" dismissible={!busy && !showPicker} showClose={false} presentation="compact"
    footer={<>
      <Button type="button" size="sm" variant="outline" icon={<X size={16} aria-hidden="true" />}
        onClick={onClose} disabled={busy}>Cancelar</Button>
      <Box className="connection-record-submit">
        <Button type="button" form={formId} size="sm" variant="outline" icon={<PlugZap size={16} aria-hidden="true" />}
          onClick={event => test(event.currentTarget.form)} disabled={busy} loading={testing} loadingLabel="Testando…">
          Testar conexão
        </Button>
        <Button type="submit" form={formId} size="sm" tone="primary" icon={<Save size={16} aria-hidden="true" />}
          aria-label="Salvar conexão" disabled={busy} loading={busy && !testing}>Salvar</Button>
      </Box>
    </>}>
    <Form id={formId} onSubmit={submit} inert={busy}>
      <Box className="connection-two-cols">
        <Input label="Nome da conexão" name="name" defaultValue={record?.name} required autoComplete="off" />
        <Input label="Ambiente" name="environment" defaultValue={record?.environment} autoComplete="off" />
      </Box>
      <Box className="connection-host-port">
        <Input label="Servidor Firebird" name="host" value={host} autoComplete="off" required spellCheck={false}
          onChange={event => { setBrowsing(false); setHost(event.currentTarget.value); }} />
        <Input label="Porta" type="number" name="port" value={port} min={1} max={65535} required
          onChange={event => { setBrowsing(false); setPort(event.currentTarget.value); }} />
      </Box>
      <Box className="connection-database-field">
        <Input label="Caminho ou alias do banco" name="database" value={database} required autoComplete="off" spellCheck={false}
          helperText={picker.unavailable && picker.visible ? picker.unavailable
            : "Informe o caminho completo no servidor Firebird ou o alias definido nele."}
          onChange={event => setDatabase(event.currentTarget.value)}
          endButton={picker.visible && <DialogIconButton ref={browseButton} variant="ghost" label="Procurar…"
            icon={<FolderOpen size={17} aria-hidden="true" />} open={showPicker} aria-expanded={showPicker}
            hint={picker.unavailable ?? "Procurar…"} aria-disabled={!!picker.unavailable} disabled={busy}
            onClick={() => { if (browseRoot) setBrowsing(true); }} />} />
      </Box>
      <Box className="connection-three-cols">
        <Input label="Role" name="role" defaultValue={record?.role} autoComplete="off" spellCheck={false} />
        <Select label="Charset" value={charset} options={charsetOptions} onChange={setCharset} />
        <Select label="Cliente Firebird" value={clientKey} options={options.clients.map(c => ({value:c.key, label:c.name}))}
          onChange={setClientKey} />
      </Box>
      {charset === "custom" && <Input label="Nome do charset" name="customCharset" defaultValue={record?.charset} required spellCheck={false} />}
      <Section aria-label="Minhas credenciais Firebird" className="connection-group">
        <Heading level={3} className="connection-subheading">Minhas credenciais Firebird</Heading>
        <CredentialFields record={record} sameTarget={sameTarget} />
      </Section>
      {administrator && !desktop && <Section aria-label="Compartilhamento" className="connection-group">
        <SettingsSwitch label="Compartilhar esta conexão" checked={shared} onChange={setShared} />
        {shared && <>
          <Heading level={3} className="connection-subheading">Usuários com acesso</Heading>
          <Text className="field-help">{users.length ? "Cada pessoa selecionada usa as próprias credenciais Firebird." : "Os usuários de suporte aparecem aqui após ativarem a conta."}</Text>
          <Box className="connection-recipients">
            {users.map(user => <Checkbox key={user.id} label={user.name} description={user.email}
              checked={recipients.includes(user.id)} onChange={event => {
                const checked = event.currentTarget.checked;
                setRecipients(current => checked ? [...current, user.id] : current.filter(id => id !== user.id));
              }} />)}
          </Box>
        </>}
      </Section>}
    </Form>
  </Dialog>
  {showPicker && <DatabasePathPicker key={browseRoot === "desktop" ? "desktop" : browseRoot.id} id={pickerId}
    host={picker.host} port={picker.port} root={browseRoot} administrator={administrator} onClose={closePicker}
    onSelect={file => { setDatabase(file); closePicker(); }} />}
  </>;
}

export function CredentialsDialog({ record, onSaved, onClose }: SavedProps & { record: FirebirdConnection }) {
  const { busy, run } = useOperation();
  const notice = useNotice();
  return <Dialog open title="Minhas credenciais" description={record.name} onClose={onClose} portal
    className="connection-dialog" dismissible={!busy} showClose={false} presentation="compact">
    <Form onSubmit={event => {
      event.preventDefault();
      const credentials = readCredentials(new FormData(event.currentTarget));
      void run(() => saveFirebirdCredentialsAction(record.id, record.revision, credentials), result => {
        notice.success("Credenciais atualizadas."); onSaved(result);
      });
    }} actions={<>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>Cancelar</Button>
      <Button type="submit" size="sm" tone="primary" loading={busy}>Salvar credenciais</Button>
    </>}>
      <CredentialFields record={record} />
    </Form>
  </Dialog>;
}

export function TestConnectionDialog({ record, busy, onClose, onTest, catalog = false }: {
  record: FirebirdConnection; busy: boolean; onClose: () => void;
  onTest: (credentials: FirebirdLogin) => void; catalog?: boolean;
}) {
  const title = catalog ? "Abrir catálogo" : "Testar conexão";
  const description = catalog ? `Use suas credenciais Firebird para explorar “${record.name}”. Elas ficam na memória desta página até você desconectar ou sair.`
    : `Informe suas credenciais Firebird para testar “${record.name}”. Elas serão usadas apenas nesta tentativa.`;
  return <Dialog open title={title} description={description}
    onClose={onClose} dismissible={!busy} showClose={false} className="connection-dialog" portal presentation="compact">
    <Form onSubmit={event => {
      event.preventDefault();
      const { username, password } = readCredentials(new FormData(event.currentTarget));
      onTest({ username, password });
    }} actions={<>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancelar</Button>
      <Button type="submit" tone="primary" size="sm" loading={busy} loadingLabel={catalog ? "Abrindo catálogo…" : "Testando conexão…"}>{title}</Button>
    </>}>
      <CredentialFields record={record} temporary />
    </Form>
  </Dialog>;
}

export function RemoveConnectionDialog({ record, onClose, onRemoved }: { record: FirebirdConnection; onClose: () => void; onRemoved: () => void }) {
  const { busy, run } = useOperation();
  const notice = useNotice();
  return <Dialog open title="Remover registro" onClose={onClose} dismissible={!busy} showClose={false} size="sm"
    description={`Remover “${record.name}” do explorador${record.scope === "shared" ? " e encerrar seu compartilhamento" : ""}? O arquivo do banco permanece no servidor Firebird.`}
    portal presentation="compact" footer={<Box className="connection-dialog-actions">
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>Cancelar</Button>
      <Button type="button" size="sm" tone="danger" loading={busy} onClick={() => void run(
        () => removeFirebirdConnectionAction(record.id, record.revision), () => { notice.success("Registro removido."); onRemoved(); }
      )}>Remover registro</Button>
    </Box>} />;
}
