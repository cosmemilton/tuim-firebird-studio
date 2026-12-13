import { redirect } from "next/navigation";
import { getWorkspaceState } from "../state";
import { getMfaStateAction } from "@/actions/mfa";
import { getGoogleLinkStatusAction } from "@/actions/google";
import { getGoogleSettingsAction } from "@/actions/google-settings";
import { FailurePanel } from "@/components/panels/failure-panel";
import { SecurityPanel } from "@/components/panels/security-panel";

export const dynamic = "force-dynamic";

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const state = await getWorkspaceState();
  if (!state.ok) return <FailurePanel message={state.error.message} />;
  if (!state.data.viewer) redirect("/login");
  if (state.data.desktop) redirect("/");
  const { viewer, requiresMfaSetup, hasPendingRecoveryCodes, googleEnabled } = state.data;
  const canConfigure = !requiresMfaSetup && !hasPendingRecoveryCodes;
  const [mfa, googleLink, googleSettings] = await Promise.all([
    getMfaStateAction(),
    canConfigure ? getGoogleLinkStatusAction() : null,
    canConfigure && viewer.role === "admin" ? getGoogleSettingsAction() : null,
  ]);
  if (!mfa.ok) return <FailurePanel message={mfa.error.message} />;
  if (googleLink && !googleLink.ok) return <FailurePanel message={googleLink.error.message} />;
  if (googleSettings && !googleSettings.ok) return <FailurePanel message={googleSettings.error.message} />;
  const { google } = await searchParams;
  return <SecurityPanel viewer={viewer} enabled={mfa.data.enabled} required={mfa.data.required} googleFeedback={google === "linked" || google === "error"}
    hasPendingRecoveryCodes={hasPendingRecoveryCodes} googleEnabled={googleEnabled}
    googleEmail={googleLink?.data?.email ?? null} googleSettings={googleSettings?.data ?? null} />;
}
