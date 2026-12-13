"use client";

import { useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";
import { useNotice } from "@/components/ui/controls";

export function useOperation() {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const notice = useNotice();

  async function run<T>(action: () => Promise<ActionResult<T>>, onSuccess: (value: T) => void) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const result = await action();
      if (result.ok) onSuccess(result.data);
      else {
        const reference = result.error.reference ? ` Referência: ${result.error.reference}.` : "";
        notice.error(result.error.message + reference);
      }
    } catch {
      notice.error("O console não respondeu. Verifique a conexão e tente novamente.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return { busy, run };
}

