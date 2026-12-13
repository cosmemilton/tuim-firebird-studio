"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { checkFirebirdResultAccessAction } from "@/actions/firebird-catalog";
import type { ActionFailure } from "@/lib/action-result";
import type { FirebirdConnection } from "@/lib/firebird-connections";
import { Copy, Download } from "@/components/ui/catalog-icons";
import { Button, useNotice } from "@/components/ui/controls";
import { Box } from "@/components/ui/primitives";
import { useTextDownload } from "@/components/ui/text-download";
import { ResultAccess } from "./sql-result-grid";
import "./metadata-panel.css";

type PreviewProps = {
  output: { script: string };
  record: FirebirdConnection;
  fileName: string;
  children: ReactNode;
  fail: (error: ActionFailure) => void;
};

function ScriptContent({ output, record, fileName, children, fail }: PreviewProps) {
  const notice = useNotice();
  const { anchor, download } = useTextDownload(fileName, "sql");
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function send(copy: boolean) {
    try {
      const access = await checkFirebirdResultAccessAction(record.id, record.revision);
      if (!mounted.current) return;
      if (!access.ok) { fail(access.error); return; }
      if (copy) {
        await navigator.clipboard.writeText(output.script);
        notice.success("Script copiado.");
      } else {
        download(output.script);
      }
    } catch {
      notice.error(copy ? "Não foi possível copiar. Selecione o texto da prévia." : "Não foi possível baixar o script.");
    }
  }
  return <Box className="meta-output">
    {anchor}
    <Box className="meta-output-bar">
      <Box role="status">{children}</Box>
      <Button type="button" size="sm" variant="outline" icon={<Copy />} onClick={() => void send(true)}>Copiar SQL</Button>
      <Button type="button" size="sm" variant="outline" icon={<Download />} onClick={() => void send(false)}>Baixar .sql</Button>
    </Box>
    <Box as="pre" className="meta-preview" aria-label="Prévia do script SQL" tabIndex={0}><Box as="code">{output.script}</Box></Box>
  </Box>;
}

export function SqlScriptPreview(props: PreviewProps) {
  return <ResultAccess id={props.record.id} revision={props.record.revision} result={props.output} onFailure={props.fail}>
    <ScriptContent {...props} />
  </ResultAccess>;
}
