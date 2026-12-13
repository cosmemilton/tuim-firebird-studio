"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { acceptInvitationAction } from "@/actions/invitations";
import { AppLink, Form } from "@/components/ui/primitives";
import { Button, Input, PasswordInput, useNotice } from "@/components/ui/controls";
import { ArrowRight } from "@/components/ui/icons";
import { PublicShell } from "./public-shell";
import { useOperation } from "./use-operation";

export function ActivationPanel() {
  const router = useRouter();
  const notice = useNotice();
  const { busy, run } = useOperation();
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    function consumeFragment() {
      const url = new URL(window.location.href);
      const fragment = url.hash.slice(1);
      if (fragment) {
        setToken(fragment);
        window.history.replaceState(window.history.state, "", url.pathname + url.search);
      } else {
        setToken(current => current ?? "");
      }
    }
    consumeFragment();
    window.addEventListener("hashchange", consumeFragment);
    return () => window.removeEventListener("hashchange", consumeFragment);
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    const data = new FormData(event.currentTarget);
    void run(() => acceptInvitationAction(token, String(data.get("name") ?? "").trim(), String(data.get("password") ?? "")), () => {
      notice.success("Conta ativada. Entre com seu e-mail e senha.");
      router.replace("/login");
      router.refresh();
    });
  }
  if (!token) {
    const description = token === null ? "Abrindo o convite…" : "Abra o link completo que o administrador enviou para você.";
    return <PublicShell title="Ativar minha conta" description={description}>
      <AppLink href="/login" className="text-link">Voltar para entrar</AppLink>
    </PublicShell>;
  }
  return <PublicShell title="Ativar minha conta" description="Informe seu nome e defina a senha que você usará no console.">
    <Form onSubmit={submit} className="access-form">
      <Input name="name" label="Nome" autoComplete="name" required minLength={2} maxLength={100} />
      <PasswordInput name="password" label="Crie sua senha" autoComplete="new-password" required
        minLength={12} maxLength={128} helperText="Use de 12 a 128 caracteres." />
      <Button type="submit" tone="primary" fullWidth loading={busy} loadingLabel="Ativando…"
        trailingIcon={<ArrowRight size={17} />}>Ativar conta</Button>
    </Form>
    <AppLink href="/login" className="text-link">Voltar para entrar</AppLink>
  </PublicShell>;
}

