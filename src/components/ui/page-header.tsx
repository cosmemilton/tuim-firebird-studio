import type { ReactNode } from "react";
import { Box, Header, Heading, Text } from "./primitives";
import "./page-header.css";

type PageHeaderProps = {
  title: string;
  icon?: ReactNode;
  description?: string;
  actions?: ReactNode;
};

export function PageHeader({ title, icon, description, actions }: PageHeaderProps) {
  return <Header className="page-header">
    {icon && <Box className="page-header-icon" aria-hidden="true">{icon}</Box>}
    <Box className="page-header-copy">
      <Heading className="page-header-title">{title}</Heading>
      {description && <Text className="page-header-description">{description}</Text>}
    </Box>
    {actions && <Box className="page-header-actions">{actions}</Box>}
  </Header>;
}
