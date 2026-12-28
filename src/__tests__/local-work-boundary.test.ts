/** New proof strengthens the old boundary test without editing any of its assertions. */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

function reachable(start: string) {
  const found = new Set<string>();
  function walk(file: string) {
    if (found.has(file)) return; found.add(file);
    function visit(node: ts.Node) {
      if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) return;
      let name: string | undefined;
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)) name = node.moduleSpecifier.text;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          ts.isIdentifier(node.expression) && node.expression.text === "require") &&
          node.arguments[0] && ts.isStringLiteral(node.arguments[0])) name = node.arguments[0].text;
      if (name?.startsWith(".")) {
        const target = resolve(dirname(file), name.replace(/\.js$/, ".ts"));
        if (existsSync(target)) walk(target);
      }
      ts.forEachChild(node, visit);
    }
    visit(ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  }
  walk(resolve(start)); return found;
}
it.each(["src/index.ts", "src/agent/local-cycle.ts", "src/agent/local-tools.ts"])("%s still cannot reach work sources, limits or decisions", root => {
  const graph = reachable(root);
  expect([...graph].map(file => relative(resolve("src"), file))).toContain("economy/work/views.ts");
  for (const file of ["find", "source", "rules", "owner", "protected-store", "policy", "judge", "decide", "questions", "service", "main"]) {
    expect(graph.has(resolve(`src/economy/work/${file}.ts`)), file).toBe(false);
  }
});
