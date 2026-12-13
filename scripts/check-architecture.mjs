import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const root = process.cwd();
const problems = [];
function check(file) {
  const name = path.relative(root, file).split(path.sep).join('/');
  const txt = readFileSync(file, 'utf8');
  const ast = ts.createSourceFile(name, txt, ts.ScriptTarget.Latest, true, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const ui = name.startsWith('src/components/ui/');
  // Provider callbacks are server-side protocol entry points, not UI components.
  const isProtocolRoute = ['src/app/login/google/callback/route.ts', 'src/app/firebird/metadata-download/route.ts'].includes(name);
  const presentation = (name.startsWith('src/app/') || name.startsWith('src/components/')) && !isProtocolRoute;
  function issue(node, text) {
    problems.push(name + ':' + (ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1) + ' ' + text);
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (/^(?:cosmemilton-ui|@cosmemilton\/ui)(?:\/|$)/.test(spec) && !ui)
        issue(node, 'Encapsule a biblioteca CM em src/components/ui.');
      if (presentation && /^(?:@\/|\.{1,2}\/).*\bserver(?:\/|$)/.test(spec))
        issue(node, 'Use src/actions para operações de servidor.');
      if (node.importClause?.getText().includes('CmAlert')) issue(node, 'Use os avisos flutuantes do projeto.');
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(ast);
      const hiddenDownloadPayload = name === 'src/components/ui/metadata-download-payload.tsx' && tag === 'input';
      if (/^[a-z]/.test(tag) && !hiddenDownloadPayload && !(name === 'src/components/ui/document.tsx' && ['html','body'].includes(tag)))
        issue(node, 'Use um componente local para ' + tag + '.');
    }
    if (ts.isCallExpression(node) && /(?:^|\.)createElement$/.test(node.expression.getText(ast)) &&
        node.arguments[0] && ts.isStringLiteral(node.arguments[0]) &&
        !(name === 'src/components/ui/document.tsx' && ['html','head','body'].includes(node.arguments[0].text)))
      issue(node, 'Use um componente local em vez de criar a tag diretamente.');
    if (presentation && ts.isCallExpression(node) && ['fetch','axios'].includes(node.expression.getText(ast)))
      issue(node, 'Chame uma Server Action em vez de fazer request na interface.');
    if (ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression) && node.expression.text === 'use server' && !name.startsWith('src/actions/'))
      issue(node, 'Declare Server Actions em src/actions.');
    ts.forEachChild(node, visit);
  }
  visit(ast);
}
function walk(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) walk(file); else if (/\.tsx?$/.test(item.name)) check(file);
  }
}
walk(path.join(root, 'src'));
if (problems.length) { console.error(problems.join('\n')); process.exitCode = 1; }
else console.log('Camadas de interface e Server Actions verificadas.');
