"use client";

import { useEffect } from "react";
import { useNotice } from "@/components/ui/controls";

export function GoogleFeedback({ context, linked = false }: { context: "login" | "account"; linked?: boolean }) {
  const notice = useNotice();
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("google");
    if (result === null) return;
    url.searchParams.delete("google");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    if (result === "error") {
      notice.error(context === "account"
        ? "Não foi possível vincular a conta Google. Tente novamente."
        : "Não foi possível entrar com o Google. Use sua senha local ou tente novamente.");
    } else if (context === "account" && result === "linked" && linked) {
      notice.success("Conta Google vinculada.");
    }
  }, [context, linked, notice]);
  return null;
}
