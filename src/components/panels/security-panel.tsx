"use client";

import { useCallback, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { beginMfaSetupAction, disableMfaAction } from "@/actions/mfa";
import type { Viewer } from "@/lib/action-result";
import type { GoogleSettings } from "@/lib/google-settings";
import { SettingsSwitch } from "@/components/ui/settings-switch";
import { useNotice } from "@/components/ui/controls";
import { FolderTabs } from "@/components/ui/folder-tabs";
import { Shield } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { Box, Heading, Inline, Section, Text } from "@/components/ui/primitives";
import { MfaEnrollment, type Enrollment } from "./mfa-enrollment";
import { PasswordConfirmation, type ConfirmOperation } from "./password-confirmation";
import { MfaPolicy } from "./mfa-policy";
import { GoogleAccount } from "./google-account";
import { GoogleSettingsPanel } from "./google-settings";
import { GoogleFeedback } from "./google-feedback";
import { RecoveryCodes } from "./recovery-codes";
import { useWorkspaceLock } from "./workspace-shell";
import "./security-panel.css";

export function SecurityPanel({ viewer, enabled, required, hasPendingRecoveryCodes, googleEnabled, googleEmail, googleSettings, googleFeedback = false }: {
  viewer: Viewer; enabled: boolean; required: boolean; hasPendingRecoveryCodes: boolean;
  googleEnabled: boolean; googleEmail: string | null; googleSettings: GoogleSettings | null; googleFeedback?: boolean;
}) {
  const [tab, setTab] = useState(googleFeedback ? "conta-google" : "autenticador");
  const [mfaEnabled, setMfaEnabled] = useState(enabled);
  const [target, setTarget] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<Enrollment | null>(null);
  const trigger = useId();
  const [mfaRequired, setMfaRequired] = useState(required);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const notice = useNotice();
  const router = useRouter();
  const mustEnroll = mfaRequired && !mfaEnabled;
  const savingCodes = Boolean(codes) || (hasPendingRecoveryCodes && !acknowledged);
  const showAccountOptions = !mustEnroll && !savingCodes;
  const admin = viewer.role === "admin";
  const showPolicy = admin && showAccountOptions && mfaEnabled;
  const legacy = admin && mustEnroll;
  const showGoogleAccount = showAccountOptions && (googleEnabled || Boolean(googleEmail));
  useWorkspaceLock(savingCodes ? "recovery" : mustEnroll ? "enrollment" : null);

  function returnToSwitch() {
    setSetup(null);
    setTarget(null);
    requestAnimationFrame(() => document.getElementById(trigger)?.querySelector<HTMLButtonElement>('[role="switch"]')?.focus());
  }

  async function confirmPassword(password: string, run: ConfirmOperation) {
    if (target === true) {
      await run(() => beginMfaSetupAction(password), enrollment => {
        setTarget(null);
        setSetup(enrollment);
      });
    } else if (target === false) {
      await run(() => disableMfaAction(password), () => {
        setMfaEnabled(false);
        returnToSwitch();
        notice.success("MFA desativado nesta conta.");
        router.refresh();
      });
    }
  }

  function activated(recoveryCodes: string[]) {
    setSetup(null);
    setMfaEnabled(true);
    setAcknowledged(false);
    setCodes(recoveryCodes);
    notice.success("Autenticação em dois fatores ativada.");
  }

  const acknowledgeCodes = useCallback(() => {
    setAcknowledged(true);
    setCodes(null);
    router.refresh();
  }, [router]);

  const authenticator = <Section className="security-tab-section" aria-label="Autenticação em dois fatores">
    {savingCodes ? <RecoveryCodes initialCodes={codes} onAcknowledged={acknowledgeCodes} /> : <>
      <Heading level={2} className="panel-title">Aplicativo autenticador</Heading>
      <Inline className={mfaEnabled ? "security-status security-active" : "security-status"}>
        {mfaEnabled ? "MFA ativo" : "MFA desativado"}
      </Inline>
      <Text className="panel-description">{legacy
        ? "Ative o MFA com uma nova chave, confirme o código e guarde os códigos de recuperação. Depois, se desejar, abra Política de MFA e desligue a exigência para os usuários."
        : mfaEnabled && mfaRequired
          ? admin
            ? "Para desativar o MFA desta conta, primeiro desligue a exigência na aba Política de MFA."
            : "Para desativar o MFA desta conta, peça ao Administrator que desligue a exigência na Política de MFA."
          : mfaEnabled
            ? "Ao entrar, use um código do aplicativo autenticador ou um código de recuperação."
            : "Use um aplicativo autenticador para confirmar sua identidade ao entrar no console."}</Text>
      <Box id={trigger} className="account-mfa-switch">
        <SettingsSwitch label="MFA da minha conta" checked={mfaEnabled} disabled={mfaRequired && mfaEnabled}
          onChange={setTarget} />
      </Box>
      {target !== null && <PasswordConfirmation title={target ? "Ativar MFA da minha conta" : "Desativar MFA da minha conta"}
        onClose={returnToSwitch} onConfirm={confirmPassword} />}
      {setup && <MfaEnrollment setup={setup} onClose={returnToSwitch} onActivated={activated} />}
    </>}
  </Section>;

  function changePolicy(next: boolean) {
    setMfaRequired(next);
    router.refresh();
  }

  const tabs = [{ value: "autenticador", label: "Autenticador", content: authenticator }];
  if (showGoogleAccount) tabs.push({ value: "conta-google", label: "Conta Google",
    content: <GoogleAccount enabled={googleEnabled} email={googleEmail} /> });
  if (showPolicy) tabs.push({ value: "politica-mfa", label: "Política de MFA",
    content: <MfaPolicy required={mfaRequired} onChange={changePolicy} /> });
  if (admin && showAccountOptions && googleSettings) tabs.push({ value: "configuracao-google", label: "Configuração do Google",
    content: <GoogleSettingsPanel settings={googleSettings} /> });

  return <>
    <GoogleFeedback context="account" linked={Boolean(googleEmail)} />
    <PageHeader title="Segurança da conta" icon={<Shield />} description={legacy
      ? "Esta instalação já exige MFA. Conclua a ativação do Administrator para recuperar o acesso ao console."
      : mustEnroll ? "O Administrator exige MFA para acessar o console. Ative seu autenticador para continuar."
      : undefined} />
    <FolderTabs label="Segurança da conta" items={tabs} value={tab} onValueChange={setTab} />
  </>;
}
