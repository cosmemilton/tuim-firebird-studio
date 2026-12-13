"use client";

import { useEffect, useState, type FormEvent } from "react";
import { replaceRecoveredPasswordAction, requestPasswordRecoveryAction } from "@/actions/mail";
import { ActionButton, Input, PasswordInput, useNotice } from "@/components/ui/controls";
import { AppLink, Form, Text } from "@/components/ui/primitives";
import { PublicShell } from "./public-shell";
import { useOperation } from "./use-operation";
import "./mail.css";

const message = "Se o e-mail estiver cadastrado e habilitado para recuperação, você receberá um link.";
export function PasswordRecoveryPanel() {
  const [complete, setComplete] = useState(false);
  const { busy, run } = useOperation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(() => requestPasswordRecoveryAction(String(data.get("email") ?? "")), () => setComplete(true));
  }
  return <PublicShell title="Esqueci a senha" description="A recuperação está disponível para contas com e-mail verificado. A senha do Administrator não pode ser redefinida por aqui.">
    {complete ? <Text className="field-help">{message}</Text> : <Form onSubmit={submit} className="access-form">
      <Input type="email" name="email" label="E-mail" autoComplete="email" required maxLength={254} />
      <ActionButton type="submit" tone="primary" fullWidth loading={busy} loadingLabel="Solicitando.">Solicitar recuperação</ActionButton>
    </Form>}
    <AppLink className="mail-access-link" href="/login">Voltar para o login</AppLink>
  </PublicShell>;
}

export function ResetPasswordPanel() {
  const [token, setToken] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const notice = useNotice();
  const { busy, run } = useOperation();
  useEffect(() => {
    const fragment = window.location.hash.slice(1);
    if (!fragment) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    setToken(/^[A-Za-z0-9_-]{43}$/.test(fragment) ? fragment : "");
  }, []);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const password = String(data.get("password") ?? "");
    if (password !== data.get("confirmation")) { notice.error("As senhas não coincidem."); return; }
    if (!token) return;
    void run(() => replaceRecoveredPasswordAction(token, password), () => {
      form.reset(); setToken(""); setDone(true);
    });
  }
  return <PublicShell title="Redefinir senha" description="Escolha uma nova senha de 12 a 128 caracteres.">
    {done ? <Text className="field-help">Senha redefinida. Entre novamente para continuar.</Text> : token ?
      <Form onSubmit={submit} className="access-form">
        <PasswordInput name="password" label="Nova senha" autoComplete="new-password" minLength={12} maxLength={128} required />
        <PasswordInput name="confirmation" label="Confirme a nova senha" autoComplete="new-password" minLength={12} maxLength={128} required />
        <ActionButton type="submit" tone="primary" fullWidth loading={busy} loadingLabel="Salvando.">Redefinir minha senha</ActionButton>
      </Form> : <Text className="field-help">Abra o link do e-mail de recuperação nesta janela.</Text>}
    {!done && <AppLink className="mail-access-link" href="/login/recuperar">Solicitar outro link</AppLink>}
    <AppLink className="mail-access-link" href="/login">Voltar para o login</AppLink>
  </PublicShell>;
}
