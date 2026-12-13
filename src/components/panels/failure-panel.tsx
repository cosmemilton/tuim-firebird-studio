"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Button, useNotice } from "@/components/ui/controls";
import { PublicShell } from "./public-shell";

export function FailurePanel({ message, reset }: { message: string; reset?: () => void }) {
  const router = useRouter();
  const notice = useNotice();
  const displayed = useRef(false);
  useEffect(() => {
    if (displayed.current) return;
    displayed.current = true;
    notice.error(message);
  }, [notice, message]);
  return <PublicShell title="Acesso ao Tuim" description="Tente carregar o aplicativo novamente.">
    <Button tone="primary" onClick={() => { if (reset) reset(); else router.refresh(); }}>Tentar novamente</Button>
  </PublicShell>;
}

