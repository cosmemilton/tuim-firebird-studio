import type { ComponentProps, ReactNode } from "react";
import { CmBox, CmForm, CmText } from "cosmemilton-ui/server";
import Link from "next/link";

export const Box = CmBox;
export function Form(props: ComponentProps<typeof CmForm>) {
  return <CmForm method="post" {...props} />;
}
export const AppLink = Link;

type TextProps = { children: ReactNode; className?: string; id?: string };
export function Heading({ children, className, id, level = 1 }: TextProps & { level?: 1 | 2 | 3 }) {
  const tag = level === 1 ? "h1" : level === 2 ? "h2" : "h3";
  return <CmText as={tag} id={id} spacing="none" className={className}>{children}</CmText>;
}

export function Text({ children, className }: TextProps) {
  return <CmText spacing="none" className={className}>{children}</CmText>;
}

export function Inline({ children, className }: TextProps) {
  return <CmText as="span" spacing="none" className={className}>{children}</CmText>;
}

export function Main(props: ComponentProps<"main">) {
  return <CmBox as="main" {...props} />;
}
export function Section(props: ComponentProps<"section">) {
  return <CmBox as="section" {...props} />;
}
export function Header(props: ComponentProps<"header">) {
  return <CmBox as="header" {...props} />;
}
export function List(props: ComponentProps<"ul">) {
  return <CmBox as="ul" {...props} />;
}
export function ListItem(props: ComponentProps<"li">) {
  return <CmBox as="li" {...props} />;
}

