import type { ReactNode } from "react";
import { productBrand, productLine, productName } from "@/lib/product";
import { Box, Heading, Inline, Main, Section, Text } from "@/components/ui/primitives";
import { ThemeButton } from "@/components/ui/controls";
import { Database, Network, Terminal } from "@/components/ui/icons";

export function Brand({ workspace = false }: { workspace?: boolean }) {
  return <>
    <Box className={workspace ? "console-emblem" : "brand-symbol"} aria-hidden="true" />
    <Box className="brand-lines">
      <Inline className={workspace ? "console-brand-name" : "brand-name"}>{productBrand}</Inline>
      <Inline className={workspace ? "console-descriptor" : "brand-subname"}>{productLine}</Inline>
    </Box>
  </>;
}

export function PublicShell({ title, description, children, variant, desktop }: {
  title: string; description: string; children: ReactNode; variant?: "login"; desktop?: boolean;
}) {
  return <Main className={variant === "login" ? "access-layout login-frame" : "access-layout"}>
    <Box className="access-card">
      <Section className="identity-panel" aria-label={productName}>
        <Box className="brand"><Brand /></Box>
        <Box className="diagram" aria-hidden="true">
          <Box className="diagram-track track-top" /><Box className="diagram-track track-bottom" />
          <Box className="diagram-line" />
          <Box className="diagram-node node-top"><Network size={26} /></Box>
          <Box className="diagram-node node-bottom"><Terminal size={26} /></Box>
          <Box className="diagram-database"><Database size={55} strokeWidth={1.3} /></Box>
        </Box>
        <Box className="identity-caption">
          <Box className="identity-rule" aria-hidden="true" />
          <Text className="identity-title">Administração de bancos</Text>
          <Text className="identity-copy">{desktop ? "Gerencie seus bancos Firebird neste computador." : "Gerencie os bancos Firebird e o acesso da sua equipe."}</Text>
        </Box>
      </Section>
      <Section className="access-form-panel">
        <Box className="access-theme"><ThemeButton /></Box>
        <Box className="access-form-body">
          <Heading className="page-title">{title}</Heading>
          <Text className="page-description">{description}</Text>
          {children}
        </Box>
      </Section>
    </Box>
  </Main>;
}

