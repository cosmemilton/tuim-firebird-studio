"use client";

import { FailurePanel } from "@/components/panels/failure-panel";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <FailurePanel message="Não foi possível carregar o console." reset={reset} />;
}

