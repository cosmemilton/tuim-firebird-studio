"use client";

import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { checkFirebirdResultAccessAction, readFirebirdMonitorAction } from "@/actions/firebird-catalog";
import type { ActionFailure, ActionResult } from "@/lib/action-result";
import type { FirebirdMonitor } from "@/lib/firebird-catalog";
import type { FirebirdConnection, FirebirdLogin } from "@/lib/firebird-connections";
import { Layers3, PlugZap, RefreshCw } from "@/components/ui/catalog-icons";
import { Button, useNotice } from "@/components/ui/controls";
import { Box, Heading, Section, Text } from "@/components/ui/primitives";
import "./database-monitor.css";

type Props = {
  record: FirebirdConnection; temporary?: FirebirdLogin; active: boolean;
  ownerId: string; onAuthorizationFailure: () => void;
};
type View = { status: "loading" | "checking" | "failed" } | { status: "ready"; data: FirebirdMonitor };
const timestamp = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: "UTC" });
const count = new Intl.NumberFormat("pt-BR");

function MonitorCounts({ data }: { data: FirebirdMonitor }) {
  const metrics = [
    { label: "Conexões", value: data.attachments, icon: PlugZap },
    { label: "Transações", value: data.transactions, icon: Layers3 },
  ];
  return <Section aria-label="Contagens visíveis">
    <Box as="dl" className="database-monitor-counts">
      {metrics.map(({ label, value, icon: Icon }) => <Box className="fb-fact" key={label}>
        <Box as="dt"><Box as="span" className="fb-fact-symbol">
          <Icon size={22} strokeWidth={1.7} aria-hidden="true" />
        </Box>{label}</Box>
        <Box as="dd">{count.format(value)}</Box>
      </Box>)}
    </Box>
    <Box role="status" className="database-monitor-status">
      Última coleta <Box as="time" dateTime={data.collectedAt}>{timestamp.format(new Date(data.collectedAt))} UTC</Box>
    </Box>
  </Section>;
}

function MonitorPanel({ record, temporary, active, ownerId, onAuthorizationFailure }: Props) {
  const { id, revision } = record;
  const [view, setView] = useState<View>({ status: "loading" });
  const [refresh, setRefresh] = useState(0);
  const snapshot = useRef<Promise<ActionResult<FirebirdMonitor>> | null>(null);
  const failed = view.status === "failed";
  const busy = view.status === "loading" || view.status === "checking";
  const notice = useNotice();
  const fail = useEffectEvent((error: ActionFailure) => {
    snapshot.current = null;
    setView({ status: "failed" });
    notice.error(error.message);
    if (["UNAUTHENTICATED", "MFA_REQUIRED", "FORBIDDEN", "NOT_FOUND", "CONFLICT"].includes(error.code)) {
      onAuthorizationFailure();
    }
  });

  useLayoutEffect(() => {
    if (!active || failed) return;
    let generation = 0;
    async function reveal() {
      const current = ++generation;
      setView({ status: snapshot.current ? "checking" : "loading" });
      if (document.hidden) return;
      try {
        const access = await checkFirebirdResultAccessAction(id, revision, ownerId);
        if (current !== generation) return;
        if (!access.ok) { fail(access.error); return; }
        // Share the in-flight or completed read across tab and window switches.
        // Only the explicit refresh button can invalidate a successful snapshot.
        snapshot.current ??= readFirebirdMonitorAction(id, revision, temporary);
        const result = await snapshot.current;
        if (current !== generation) return;
        if (result.ok) setView({ status: "ready", data: result.data });
        else fail(result.error);
      } catch {
        if (current === generation) fail({ code: "INTERNAL", message: "Não foi possível consultar o monitor deste banco." });
      }
    }
    void reveal();
    window.addEventListener("focus", reveal);
    document.addEventListener("visibilitychange", reveal);
    return () => {
      ++generation;
      window.removeEventListener("focus", reveal);
      document.removeEventListener("visibilitychange", reveal);
    };
  }, [active, failed, id, revision, ownerId, temporary, refresh]);

  if (!active) return null;
  return <Section className="database-monitor obj-surface" aria-label="Monitor do banco">
    <Box className="database-monitor-header">
      <Heading level={2}>Monitor do banco</Heading>
      <Button type="button" size="sm" variant="outline" icon={<RefreshCw size={16} aria-hidden="true" />}
        aria-label="Atualizar" loading={busy} onClick={() => {
          snapshot.current = null;
          setView({ status: "loading" });
          setRefresh(value => value + 1);
        }}>Atualizar</Button>
    </Box>
    <Text>Contadores visíveis ao usuário Firebird neste banco. A conexão e a transação da própria coleta ficam de fora.
      {" "}O total do servidor pode ser maior.</Text>
    {view.status === "ready" ? <MonitorCounts data={view.data} />
      : <Box role="status" className="database-monitor-status">
        {failed ? "Monitor indisponível. Use Atualizar para tentar novamente."
          : view.status === "loading" ? "Coletando contagens…" : "Verificando acesso ao monitor…"}
      </Box>}
  </Section>;
}

export function DatabaseMonitor(props: Props) {
  const { id, revision, username, hasPassword } = props.record;
  return <MonitorPanel key={JSON.stringify([props.ownerId, id, revision, username, hasPassword, props.temporary?.username])}
    {...props} />;
}
