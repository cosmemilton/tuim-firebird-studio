"use client";

import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import { verifyMfaAction } from "@/actions/mfa";
import { ActionButton, Input, TotpInput } from "@/components/ui/controls";
import { AppLink, Form } from "@/components/ui/primitives";
import { PublicShell } from "./public-shell";
import { useOperation } from "./use-operation";

export function ChallengePanel({ recovery }: { recovery: boolean }) {
  const { busy, run } = useOperation();
  const router = useRouter();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
    void run(() => verifyMfaAction(code, recovery ? "recovery" : "totp"), () => {
      router.replace("/");
      router.refresh();
    });
  }

  return <PublicShell title="Verificar identidade" description={recovery
    ? "Digite um dos códigos de recuperação que você guardou. Cada código pode ser usado uma vez."
    : "Abra seu aplicativo autenticador e digite o código de seis dígitos da sua conta."}>
    <Form onSubmit={submit} className="access-form">
      {recovery
        ? <Input key="recovery" name="code" label="Código de recuperação" autoComplete="off" spellCheck={false} maxLength={128} required />
        : <TotpInput key="totp" />}
      <ActionButton type="submit" tone="primary" fullWidth loading={busy} loadingLabel="Verificando…">Verificar e entrar</ActionButton>
    </Form>
    <AppLink href={recovery ? "/login/verificar" : "/login/verificar?metodo=recuperacao"} prefetch={false}
      className="text-link method-switch">
      {recovery ? "Usar aplicativo autenticador" : "Usar código de recuperação"}
    </AppLink>
    <AppLink href="/login" className="text-link restart-login">Voltar para entrar</AppLink>
  </PublicShell>;
}
