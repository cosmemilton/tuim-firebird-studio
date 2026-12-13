import { redirect } from "next/navigation";
import { getSmtpSettingsAction } from "@/actions/smtp-settings";
import { getExplorerSettingsAction } from "@/actions/explorer-settings";
import { FailurePanel } from "@/components/panels/failure-panel";
import { SettingsPanel } from "@/components/panels/settings-panel";
import { getWorkspaceState } from "../state";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const state = await getWorkspaceState();
  if (!state.ok) return <FailurePanel message={state.error.message} />;
  const { viewer, requiresMfaSetup, hasPendingRecoveryCodes, desktop } = state.data;
  if (!viewer) redirect("/login");
  if (requiresMfaSetup || hasPendingRecoveryCodes) redirect("/seguranca");
  if (viewer.role !== "admin") return <SettingsPanel />;
  const [settings, explorer] = await Promise.all([desktop ? null : getSmtpSettingsAction(), getExplorerSettingsAction()]);
  if (settings && !settings.ok) return <FailurePanel message={settings.error.message} />;
  if (!explorer.ok) return <FailurePanel message={explorer.error.message} />;
  return <SettingsPanel desktop={desktop} smtp={settings?.data} explorer={explorer.data} />;
}
