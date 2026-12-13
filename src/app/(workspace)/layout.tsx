import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { FailurePanel } from "@/components/panels/failure-panel";
import { SetupPanel } from "@/components/panels/setup-panel";
import { WorkspaceShell } from "@/components/panels/workspace-shell";
import { getWorkspaceState } from "./state";
import "@/components/panels/workspace-management.css";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const state = await getWorkspaceState();
  if (!state.ok) return <FailurePanel message={state.error.message} />;
  const { installed, viewer, hasPendingRecoveryCodes, requiresMfaSetup, desktop } = state.data;
  if (desktop && !installed) redirect("/login");
  if (!installed) return <SetupPanel />;
  if (!viewer) redirect("/login");
  const restriction = hasPendingRecoveryCodes ? "recovery" : requiresMfaSetup ? "enrollment" : null;
  return <WorkspaceShell viewer={viewer} desktop={desktop} restriction={restriction} mfaEnabled={state.data.mfaEnabled}
    mailHistoryAvailable={state.data.mailHistoryAvailable}>{children}</WorkspaceShell>;
}
