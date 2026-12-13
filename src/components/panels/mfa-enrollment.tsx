"use client";

import { useCallback, useEffect, useId, useRef, type FormEvent } from "react";
import { cancelMfaSetupAction, confirmMfaSetupAction } from "@/actions/mfa";
import { AuthenticatorQr } from "@/components/ui/authenticator-qr";
import { Button, Input, ToastProvider, TotpInput, useNotice } from "@/components/ui/controls";
import { Dialog } from "@/components/ui/dialog";
import { Box, Form, Text } from "@/components/ui/primitives";
import { useOperation } from "./use-operation";

export type Enrollment = { totpURI: string; enrollmentId: string; expiresAt: number };

type EnrollmentProps = { setup: Enrollment; onActivated: (codes: string[]) => void };

export function MfaEnrollment({ setup, onClose, onActivated }: EnrollmentProps & { onClose: () => void }) {
  const { busy: cancelling, run } = useOperation();
  const notice = useNotice();
  async function onCancel(expired: boolean) {
    await run(() => cancelMfaSetupAction(setup.enrollmentId), () => {
      if (expired) notice.warning("O tempo de configuração acabou. Ative o MFA novamente para gerar uma nova chave.");
    });
    onClose();
  }
  return <ToastProvider>
    <EnrollmentPrompt setup={setup} cancelling={cancelling} onCancel={onCancel} onActivated={onActivated} />
  </ToastProvider>;
}

function EnrollmentPrompt({ setup, cancelling, onCancel, onActivated }: EnrollmentProps & {
  cancelling: boolean; onCancel: (expired: boolean) => Promise<void>;
}) {
  const id = useId();
  const { busy: verifying, run } = useOperation();
  const busy = cancelling || verifying;
  const inFlight = useRef(false);
  const { enrollmentId, expiresAt, totpURI } = setup;

  const cancel = useCallback(async (expired = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    await onCancel(expired);
  }, [onCancel]);

  useEffect(() => {
    if (busy) return;
    const timeout = setTimeout(() => void cancel(true), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [busy,expiresAt,cancel]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    if (Date.now() >= expiresAt) { await cancel(true); return; }
    const form = event.currentTarget;
    const code = String(new FormData(form).get("code") ?? "").trim();
    inFlight.current = true;
    try {
      await run(() => confirmMfaSetupAction(code, enrollmentId), result => onActivated(result.recoveryCodes));
    } finally {
      inFlight.current = false;
      if (form.isConnected) {
        form.reset();
        form.querySelector<HTMLInputElement>('input[name="code"]')?.focus();
      }
    }
  }

  return <Dialog open portal size="md" presentation="compact" className="connection-dialog account-enrollment"
    title="Configurar autenticador" description="Escaneie o QR Code ou digite a chave no seu aplicativo. Depois, informe o código de seis dígitos."
    dismissible={!busy} showClose={!busy} onClose={() => void cancel()}
    footer={<>
      <Button type="button" className="enrollment-back" size="sm" variant="ghost" disabled={busy} onClick={() => void cancel()}>Voltar</Button>
      <Box className="enrollment-actions">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void cancel()}>Cancelar</Button>
        <Button type="submit" form={id} size="sm" tone="primary" disabled={busy} loading={verifying} loadingLabel="Confirmando…">
          Confirmar
        </Button>
      </Box>
    </>}>
    <Box className="authenticator-setup">
      <AuthenticatorQr uri={totpURI} />
      <Box className="manual-key">
        <Input label="Chave de configuração" value={new URL(totpURI).searchParams.get("secret") ?? ""}
          readOnly autoComplete="off" spellCheck={false} onFocus={event => event.currentTarget.select()} />
        <Text className="field-help">Ao voltar ou cancelar, esta chave será descartada.</Text>
      </Box>
    </Box>
    <Form id={id} onSubmit={submit}><TotpInput autoFocus /></Form>
  </Dialog>;
}
