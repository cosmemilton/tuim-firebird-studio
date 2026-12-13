import { redirect } from "next/navigation";
import { getConsoleStateAction } from "@/actions/console";
import { ActivationPanel } from "@/components/panels/activation-panel";

export const dynamic = "force-dynamic";

export default async function InvitePage() {
  const state = await getConsoleStateAction();
  if (!state.ok || state.data.desktop) redirect("/login");
  return <ActivationPanel />;
}
