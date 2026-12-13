"use client";

import { useId, useRef, type FormEvent } from "react";
import { Button, PasswordInput, ToastProvider } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { Form } from "@/components/ui/primitives";
import { useOperation } from "./use-operation";
import "./password-confirmation.css";

export type ConfirmOperation = ReturnType<typeof useOperation>["run"];
type ConfirmationProps = {
  title: string;
  administrator?: boolean;
  onClose: () => void;
  onConfirm: (password: string, run: ConfirmOperation) => Promise<void>;
};

export function PasswordConfirmation(props: ConfirmationProps) {
  // Failed attempts belong only to this prompt. Success messages belong to the caller.
  return <ToastProvider><PasswordPrompt {...props} /></ToastProvider>;
}

function PasswordPrompt({ title, administrator = false, onClose, onConfirm }: ConfirmationProps) {
  const { busy, run } = useOperation();
  const id = useId();
  const pending = useRef(false);

  function close() {
    if (busy || pending.current) return;
    const input = document.getElementById(id);
    if (input instanceof HTMLInputElement) input.value = "";
    onClose();
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (pending.current || busy) return;
    const input = event.currentTarget.elements.namedItem("password");
    if (!(input instanceof HTMLInputElement)) return;
    pending.current = true;
    try {
      // Only the current action receives the password. Never put it into a draft.
      const operation = onConfirm(input.value, run);
      input.value = "";
      await operation;
    } finally {
      pending.current = false;
      requestAnimationFrame(() => { if (input.isConnected) input.focus(); });
    }
  }

  return <Dialog open portal size="sm" presentation="compact" className="connection-dialog account-confirmation"
    title={title} description="Confirme sua senha para continuar." dismissible={!busy} showClose={!busy} onClose={close}
    footer={<>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>Cancelar</Button>
      <Button type="submit" size="sm" tone="primary" form={id + "-form"} loading={busy}
        disabled={busy} loadingLabel="Confirmando…">Confirmar</Button>
    </>}>
    <Form id={id + "-form"} onSubmit={confirm}>
      <PasswordInput autoFocus id={id} name="password" label={administrator ? "Senha atual do Administrator" : "Senha atual"}
        autoComplete="section-consoleadmin current-password" required readOnly={busy} maxLength={128} />
    </Form>
  </Dialog>;
}
