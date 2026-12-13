"use client";

import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import { loginAction } from "@/actions/auth";
import { initializeDesktopAction } from "@/actions/desktop-setup";
import { startGoogleLoginAction } from "@/actions/google";
import { AppLink, Form } from "@/components/ui/primitives";
import { ActionButton, Input, PasswordInput, useNotice } from "@/components/ui/controls";
import { ArrowRight } from "@/components/ui/icons";
import { GoogleFeedback } from "./google-feedback";
import { PublicShell } from "./public-shell";
import { useOperation } from "./use-operation";
import "./mail.css";
import "./login.css";

export function DesktopSetupPanel() {
  const router = useRouter();
  const notice = useNotice();
  const { busy, run } = useOperation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get("password") ?? "");
    const confirmation = String(fields.get("confirmation") ?? "");
    if (password !== confirmation) {
      notice.error("As senhas não coincidem.");
      form.querySelector<HTMLInputElement>('[name="confirmation"]')?.select();
      return;
    }
    void run(() => initializeDesktopAction(password, confirmation), () => {
      form.reset();
      notice.success("Senha criada. Entre com a nova senha.");
      router.refresh();
    });
  }
  return <PublicShell desktop variant="login" title="Configurar o Tuim"
    description="Crie uma senha de 12 a 128 caracteres para o Administrator. Guarde-a em local seguro.">
    <Form onSubmit={submit} className="access-form">
      <PasswordInput name="password" label="Nova senha" autoComplete="new-password"
        minLength={12} maxLength={128} required autoFocus />
      <PasswordInput name="confirmation" label="Confirmar senha" autoComplete="new-password"
        minLength={12} maxLength={128} required />
      <ActionButton type="submit" tone="primary" fullWidth loading={busy} loadingLabel="Criando senha…"
        trailingIcon={<ArrowRight size={17} />}>Criar senha</ActionButton>
    </Form>
  </PublicShell>;
}

export function LoginPanel({ googleEnabled, recoveryEnabled, desktop }: {
  googleEnabled: boolean; recoveryEnabled?: boolean; desktop?: boolean;
}) {
  const router = useRouter();
  const { busy, run } = useOperation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const identifier = desktop ? "Administrator" : String(data.get("identifier") ?? "").trim();
    void run(() => loginAction(identifier, String(data.get("password") ?? "")), ({ challengeRequired }) => {
      router.replace(challengeRequired ? "/login/verificar" : "/");
      router.refresh();
    });
  }
  return <PublicShell desktop={desktop} variant="login" title="Entrar no Tuim" description={desktop
    ? "Use a senha do Administrator deste computador."
    : googleEnabled
    ? "Entre com sua senha local ou com sua conta Google autorizada."
    : "Use sua conta local para acessar o ambiente da equipe."}>
    {!desktop && <GoogleFeedback context="login" />}
    <Form onSubmit={submit} className="access-form">
      {desktop
        ? <Input name="identifier" label="Usuário" autoComplete="username" value="Administrator" readOnly />
        : <Input name="identifier" label="Usuário ou e-mail" autoComplete="username" required maxLength={254} />}
      <PasswordInput name="password" label="Senha" autoComplete="current-password" required maxLength={128} autoFocus={desktop} />
      <ActionButton type="submit" tone="primary" fullWidth loading={busy} loadingLabel="Entrando…"
        trailingIcon={<ArrowRight size={17} />}>Entrar</ActionButton>
    </Form>
    {recoveryEnabled && <AppLink className="mail-access-link" href="/login/recuperar">Esqueci a senha</AppLink>}
    {googleEnabled && <ActionButton type="button" variant="outline" fullWidth className="google-login" disabled={busy}
      onClick={() => void run(startGoogleLoginAction, ({ url }) => window.location.assign(url))}>Entrar com Google</ActionButton>}
  </PublicShell>;
}

