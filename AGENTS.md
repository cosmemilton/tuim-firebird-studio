# Convenções do Firebird Console

- Implemente em `src/actions` as Server Functions utilizadas pela interface. Os módulos públicos de ações usam `"use server"`, delegam ao domínio e retornam `ActionResult<T>`. Páginas e painéis não fazem chamadas HTTP ao próprio backend.
- Declare erros de negócio com `AppError` e uma mensagem apropriada ao usuário. Passe falhas inesperadas pelo adaptador comum. Nunca devolva exceções brutas, SQL, paths internos, segredos ou stack traces ao navegador.
- Centralize as importações de componentes CM em `src/components/ui`. Defina ali os componentes locais para títulos, texto, botões, formulários e demais elementos básicos. A estrutura obrigatória do documento HTML fica no wrapper local `Document`.
- Componha telas em `src/components/panels` a partir dos componentes locais. As rotas em `src/app` selecionam a composição, sem replicar marcação ou regras de domínio.
- Use o toast da biblioteca CM para avisos, erros e confirmações de operações. Evite elementos que desloquem o conteúdo. Conserve foco, rótulos de campos, temas claro e escuro e navegação por teclado.
- Valide autorização no servidor em cada operação protegida. Identidade e papel vêm da sessão validada. O navegador não fornece o papel que determina as permissões.
- Use `npm run check:architecture`, `npm run typecheck`, `npm test`, `npm run build` e `npm run test:e2e` ao alterar o fluxo de acesso.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
