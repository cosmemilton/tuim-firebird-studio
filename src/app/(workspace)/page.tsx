import { redirect } from "next/navigation";
import { getExplorerOptionsAction } from "@/actions/explorer-settings";
import { getFirebirdExplorerAction } from "@/actions/firebird-connections";
import { ExplorerPanel } from "@/components/panels/explorer-panel";
import { FailurePanel } from "@/components/panels/failure-panel";
import { getWorkspaceState } from "./state";

export default async function Home() {
  const session = await getWorkspaceState();
  if (!session.ok) return <FailurePanel message={session.error.message} />;
  const { viewer, hasPendingRecoveryCodes, requiresMfaSetup } = session.data;
  if (!viewer) redirect("/login");
  if (requiresMfaSetup || hasPendingRecoveryCodes) redirect("/seguranca");
  const [state, options] = await Promise.all([getFirebirdExplorerAction(), getExplorerOptionsAction()]);
  if (!state.ok) return <FailurePanel message={state.error.message} />;
  if (!options.ok) return <FailurePanel message={options.error.message} />;
  return <ExplorerPanel key={viewer.id} ownerId={viewer.id} state={state.data} options={options.data}
    administrator={viewer.role === "admin"} desktop={session.data.desktop} />;
}

