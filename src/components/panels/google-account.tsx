"use client";

import { useState, type FormEvent } from "react";
import { startGoogleLinkAction } from "@/actions/google";
import { Button } from "@/components/ui/controls";
import { Form, Heading, Inline, Section, Text } from "@/components/ui/primitives";
import { PasswordConfirmation, type ConfirmOperation } from "./password-confirmation";

export function GoogleAccount({ enabled, email }: { enabled: boolean; email: string | null }) {
  const [confirming, setConfirming] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConfirming(true);
  }

  function link(password: string, run: ConfirmOperation) {
    return run(() => startGoogleLinkAction(password), ({ url }) => {
      setConfirming(false);
      window.location.assign(url);
    });
  }

  return <Section className="security-tab-section" aria-labelledby="google-account-heading">
    <Heading level={2} id="google-account-heading" className="panel-title">Conta Google</Heading>
    {email ? <>
      <Inline className="security-status security-active">Conta vinculada</Inline>
      <Text className="google-email">{email}</Text>
      <Text className="panel-description">{enabled
        ? "Você pode usar essa conta para entrar no console."
        : "O login com Google está desativado nesta instalação. Entre usando sua senha local."}</Text>
    </> : <>
      <Text className="panel-description">Confirme a senha do console e escolha a conta Google que deseja usar para entrar.</Text>
      <Form className="invite-form" onSubmit={submit}>
        <Button type="submit" tone="primary">Vincular conta Google</Button>
      </Form>
      {confirming && <PasswordConfirmation title="Vincular conta Google"
        onClose={() => setConfirming(false)} onConfirm={link} />}
    </>}
  </Section>;
}
