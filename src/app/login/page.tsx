import { redirect } from "next/navigation";
import { passwordRecoveryAvailableAction } from "@/actions/mail";
import { getConsoleStateAction } from "@/actions/console";
import { DesktopSetupPanel, LoginPanel } from "@/components/panels/login-panel";
import { FailurePanel } from "@/components/panels/failure-panel";
import { SetupPanel } from "@/components/panels/setup-panel";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const result = await getConsoleStateAction();
  if (!result.ok) return <FailurePanel message={result.error.message} />;
  if (!result.data.installed) return result.data.desktop ? <DesktopSetupPanel /> : <SetupPanel />;
  if (result.data.viewer) redirect("/");
  if (result.data.desktop) return <LoginPanel desktop googleEnabled={false} />;
  const recovery = await passwordRecoveryAvailableAction();
  return <LoginPanel googleEnabled={result.data.googleEnabled} recoveryEnabled={recovery.ok && recovery.data} />;
}

