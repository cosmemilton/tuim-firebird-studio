import type { SmtpSettings } from "@/lib/smtp-settings";
import type { ExplorerSettings } from "@/lib/explorer-settings";
import { ThemeButton } from "@/components/ui/controls";
import { Heading, Section, Text } from "@/components/ui/primitives";
import { FolderTabs } from "@/components/ui/folder-tabs";
import { Database, Mail, Settings } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { SmtpPanel } from "./smtp-panel";
import { ExplorerSettingsPanel } from "./explorer-settings-panel";

export function SettingsPanel({ smtp, explorer, desktop }: { smtp?: SmtpSettings; explorer?: ExplorerSettings; desktop?: boolean }) {
  const appearance = { value: "aparencia", label: "Aparência", content:
    <Section className="explorer-settings-section" aria-labelledby="appearance-heading">
      <Heading level={2} id="appearance-heading" className="panel-title">Aparência</Heading>
      <Text className="field-help">Escolha o estilo do console e alterne entre claro e escuro. As preferências ficam salvas neste {desktop ? "computador" : "navegador"}.</Text>
      <ThemeButton compact={false} />
    </Section>,
  };
  return <>
    <PageHeader title="Configurações" icon={<Settings />} />
    <FolderTabs label="Configurações" items={[
      ...(smtp ? [{ value: "email", label: "Envio de e-mail", icon: <Mail aria-hidden="true" />, content: <SmtpPanel settings={smtp} /> }] : []),
      ...(explorer ? [{ value: "explorador", label: "Explorador de bancos", icon: <Database aria-hidden="true" />, content: <ExplorerSettingsPanel settings={explorer} desktop={desktop} /> }] : []),
      appearance,
    ]} />
  </>;
}
