import { redirect } from "next/navigation";
import { getWorkspaceState } from "../state";
import { FailurePanel } from "@/components/panels/failure-panel";
import { InvitationsWorkspace } from "@/components/panels/workspace-panel";

export const dynamic = "force-dynamic";

export default async function InvitationsPage() {
  const result = await getWorkspaceState(true);
  if (!result.ok) return <FailurePanel message={result.error.message} />;
  const { viewer, invitations } = result.data;
  if (!viewer) redirect("/login");
  if (result.data.desktop) redirect("/");
  if (result.data.requiresMfaSetup || result.data.hasPendingRecoveryCodes) redirect("/seguranca");
  if (viewer.role !== "admin") redirect("/");
  return <InvitationsWorkspace invitations={invitations} smtpEnabled={result.data.smtpEnabled} />;
}


