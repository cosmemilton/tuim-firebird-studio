import { notFound, redirect } from "next/navigation";
import { mailHistoryAction } from "@/actions/mail";
import { FailurePanel } from "@/components/panels/failure-panel";
import { MailHistoryPanel } from "@/components/panels/mail-history-panel";
import { getWorkspaceState } from "../state";

export const dynamic = "force-dynamic";

export default async function MailHistoryPage() {
  const state = await getWorkspaceState();
  if (!state.ok) return <FailurePanel message={state.error.message} />;
  const { viewer, requiresMfaSetup, hasPendingRecoveryCodes, mailHistoryAvailable } = state.data;
  if (!viewer) redirect("/login");
  if (state.data.desktop) redirect("/");
  if (requiresMfaSetup || hasPendingRecoveryCodes) redirect("/seguranca");
  if (!mailHistoryAvailable || viewer.role !== "admin") notFound();

  const history = await mailHistoryAction(0);
  if (!history.ok) {
    if (history.error.code === "FORBIDDEN") notFound();
    return <FailurePanel message={history.error.message} />;
  }
  return <MailHistoryPanel initial={history.data} />;
}
