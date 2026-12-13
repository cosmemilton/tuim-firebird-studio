import type { Metadata } from "next";
import { productName } from "@/lib/product";
import type { ReactNode } from "react";
import { Document } from "@/components/ui/document";
import "./globals.css";

export const metadata: Metadata = {
  title: productName,
  applicationName: productName,
  description: "Administração, consultas e desenvolvimento de bancos de dados Firebird.",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <Document>{children}</Document>;
}

