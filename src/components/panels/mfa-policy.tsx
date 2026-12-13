"use client";

import { useState } from "react";
import { setMfaPolicyAction } from "@/actions/mfa";
import { useNotice } from "@/components/ui/controls";
import { Heading, Section, Text } from "@/components/ui/primitives";
import { SettingsSwitch } from "@/components/ui/settings-switch";
import { PasswordConfirmation } from "./password-confirmation";

export function MfaPolicy({ required, onChange }: { required: boolean; onChange: (next: boolean) => void }) {
  const [target, setTarget] = useState<boolean | null>(null);
  const notice = useNotice();

  return <Section className="security-tab-section" aria-labelledby="policy-heading">
    <Heading level={2} className="panel-title" id="policy-heading">Política de MFA da instalação</Heading>
    <Text className="panel-description">{required
      ? "Todas as contas precisam de MFA. Tornar a política opcional mantém os autenticadores já ativados."
      : "Cada pessoa decide se ativa o MFA. Ao exigir a verificação, as contas sem autenticador precisarão configurar um para continuar."}</Text>
    <SettingsSwitch label="Exigir MFA dos usuários" checked={required} onChange={setTarget} />
    {target !== null && <PasswordConfirmation title={target ? "Exigir MFA dos usuários" : "Tornar MFA opcional"}
      administrator onClose={() => setTarget(null)}
      onConfirm={(password, run) => run(() => setMfaPolicyAction(target, password), () => {
        setTarget(null);
        onChange(target);
        notice.success("Política de MFA atualizada.");
      })} />}
  </Section>;
}
