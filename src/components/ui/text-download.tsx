"use client";

import { useEffect, useId, useState } from "react";
import { AppLink, Box } from "./primitives";

export function TextDownload({ text, filename, label }: { text: string; filename: string; label: string }) {
  const [href, setHref] = useState("");
  useEffect(() => {
    const blobUrl = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    setHref(blobUrl);
    return () => URL.revokeObjectURL(blobUrl);
  }, [text]);
  return href ? <AppLink className="download-link" download={filename} prefetch={false} href={href}>{label}</AppLink> : null;
}

const contentTypes = { sql: "application/sql", csv: "text/csv", txt: "text/plain" };

export function useTextDownload(name: string, format: keyof typeof contentTypes) {
  const id = useId();
  const filename = (name.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 100) || "dados") + "." + format;
  function download(text: string) {
    const link = document.getElementById(id);
    if (!(link instanceof HTMLAnchorElement)) return;
    const type = contentTypes[format];
    const url = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
    try {
      link.href = url;
      link.click();
    } finally {
      link.removeAttribute("href");
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  return { anchor: <Box as="a" hidden id={id} download={filename} />, download };
}
