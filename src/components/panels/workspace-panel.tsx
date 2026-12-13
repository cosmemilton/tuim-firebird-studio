import type { ConsoleState } from "@/lib/action-result";
import { AppLink } from "@/components/ui/primitives";
import { Mail } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { InvitationsPanel } from "./invitations-panel";

export function InvitationsWorkspace({ invitations, smtpEnabled }: Pick<ConsoleState, "invitations" | "smtpEnabled">) {
  return <>
    <PageHeader title="Convites de acesso" icon={<Mail />}
      description="Gerencie os convites de acesso a esta instalação."
      actions={<AppLink href="/configuracoes" className="settings-link">
        <Mail size={16} aria-hidden="true" />Configurar e-mail
      </AppLink>} />
    <InvitationsPanel invitations={invitations} smtpEnabled={smtpEnabled} />
  </>;
}

