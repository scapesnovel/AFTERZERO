import { readdirSync, readFileSync, existsSync } from "node:fs";
import { resolve, dirname, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const root = resolve("src"), work = resolve(root, "economy/work");
function files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? entry.name === "__tests__" ? [] : files(resolve(folder, entry.name)) :
      entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [resolve(folder, entry.name)] : []);
}
function imports(file: string): string[] {
  const result: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) && !(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)) result.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      ts.isIdentifier(node.expression) && node.expression.text === "require") && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) result.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  return result;
}
function edges(file: string): string[] {
  return imports(file).filter(name => name.startsWith(".")).map(name => resolve(dirname(file), name.replace(/\.js$/, ".ts"))).filter(existsSync);
}
function reachable(start: string): Set<string> {
  const found = new Set<string>();
  function walk(file: string) { if (found.has(file)) return; found.add(file); edges(file).forEach(walk); }
  walk(start); return found;
}
it("no production file outside work can reach intake, source protocol or owner rules", () => {
  const forbidden = ["find.ts", "source.ts", "rules.ts"].map(file => resolve(work, file));
  for (const file of files(root).filter(file => !file.startsWith(work + "/"))) {
    const graph = reachable(file);
    expect(forbidden.filter(target => graph.has(target)), relative(root, file)).toEqual([]);
  }
});
it("backup reaches work validation but no network module through work", () => {
  const graph = reachable(resolve(root, "state/checkpoint-db.ts"));
  const workRoots = [...graph].filter(file => file.startsWith(work + "/"));
  expect(workRoots).toContain(resolve(work, "reads.ts"));
  for (const file of workRoots) for (const reached of reachable(file)) {
    expect(relative(root, reached), relative(root, file)).not.toMatch(/^(net|accounts)\//);
    expect(imports(reached).filter(name => /^(?:node:)?(?:https?|http2|net|tls|dns)(?:\/|$)|^(?:undici|axios)$/.test(name)),
      relative(root, reached)).toEqual([]);
  }
});
