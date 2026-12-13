"use client";

import { useEffect, useState } from "react";
import { productName } from "@/lib/product";
import { acknowledgeRecoveryCodesAction, getPendingRecoveryCodesAction } from "@/actions/mfa";
import { Box, Heading, List, ListItem, Text } from "@/components/ui/primitives";
import { Button, useNotice } from "@/components/ui/controls";
import { TextDownload } from "@/components/ui/text-download";
import { useOperation } from "./use-operation";

export function RecoveryCodes({ initialCodes, onAcknowledged }: { initialCodes: string[] | null; onAcknowledged: () => void }) {
  const [restored, setRestored] = useState<string[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const notice = useNotice();
  const { run, busy } = useOperation();
  const codes = initialCodes ?? restored;

  useEffect(() => {
    if (initialCodes) return;
    let active = true;
    void getPendingRecoveryCodesAction().then(result => {
      if (!active) return;
      if (!result.ok) {
        const reference = result.error.reference ? ` Referência: ${result.error.reference}.` : "";
        notice.error(result.error.message + reference);
        setFailed(true);
      } else if (result.data.recoveryCodes) {
        setRestored(result.data.recoveryCodes);
      } else {
        onAcknowledged();
      }
    }).catch(() => {
      if (!active) return;
      notice.error("O console não respondeu. Verifique a conexão e tente novamente.");
      setFailed(true);
    });
    return () => { active = false; };
  }, [initialCodes, attempt, notice, onAcknowledged]);

  if (!codes) return <Box className="security-step">
    <Heading level={2} className="panel-title">Códigos de recuperação</Heading>
    {failed ? <Button variant="outline" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>
      Tentar carregar os códigos novamente
    </Button> : <Text className="panel-description">Carregando os códigos desta sessão…</Text>}
  </Box>;

  const file = [`${productName} — códigos de recuperação`, "Cada código pode ser usado uma única vez.", "", ...codes, ""].join("\n");
  return <Box className="security-step">
    <Heading level={2} className="panel-title">Guarde os códigos de recuperação</Heading>
    <Text className="panel-description">Use um destes códigos para entrar se perder o acesso ao autenticador. A lista fica disponível nesta sessão até você confirmar que a guardou.</Text>
    <List aria-label="Códigos de recuperação" className="recovery-codes">{codes.map(code => <ListItem key={code}>{code}</ListItem>)}</List>
    <Box className="security-actions">
      <TextDownload filename="tuim-firebird-studio-recuperacao.txt" text={file} label="Baixar códigos" />
      <Button tone="primary" loading={busy} loadingLabel="Confirmando…"
        onClick={() => void run(acknowledgeRecoveryCodesAction, onAcknowledged)}>Já guardei os códigos</Button>
    </Box>
  </Box>;
}
