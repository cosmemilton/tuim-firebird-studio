import { redirect } from "next/navigation";
import { getConsoleStateAction } from "@/actions/console";
import { FailurePanel } from "@/components/panels/failure-panel";
import { ChallengePanel } from "@/components/panels/challenge-panel";

export const dynamic = "force-dynamic";

export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ metodo?: string | string[] }> }) {
  const state = await getConsoleStateAction();
  if (!state.ok) return <FailurePanel message={state.error.message} />;
  if (!state.data.installed || state.data.desktop) redirect("/login");
  if (state.data.viewer) redirect(state.data.requiresMfaSetup || state.data.hasPendingRecoveryCodes ? "/seguranca" : "/");
  const { metodo } = await searchParams;
  return <ChallengePanel recovery={metodo === "recuperacao"} />;
}
