/** AC1b: the model's tools have no path to account creation, the vault or the registry. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
/** Every file the local tool catalog reaches, following each relative import, static or not. */
function reached(start: string): Set<string> {
  const seen = new Set<string>(), left = [start];
  for (let file = left.pop(); file; file = left.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (file === "agent/tools.ts") continue; // The signed catalog, which local mode never builds; checked below.
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const [, target] of text.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)\.js"/g)) left.push(path.join(path.dirname(file), `${target}.ts`));
  }
  return seen;
}
describe("account boundary", () => {
  it("keeps every accounts module and the protected-file helpers out of the model's tools", () => {
    const seen = reached("agent/local-tools.ts");
    expect(seen.size).toBeGreaterThan(5);
    const accounts = fs.readdirSync(path.join(root, "accounts")).filter(name => name.endsWith(".ts")).map(name => `accounts/${name}`);
    expect(accounts).toEqual(expect.arrayContaining(["accounts/policy.ts", "accounts/store.ts", "accounts/secrets.ts", "accounts/http.ts"]));
    for (const file of [...accounts, "state/protected-files.ts"]) expect(seen, file).not.toContain(file);
    expect(fs.readFileSync(path.join(root, "agent/tools.ts"), "utf8")).not.toMatch(/accounts\/|protected-files/);
  });
  it("keeps the account modules away from the model's tool catalogs", () => {
    for (const name of fs.readdirSync(path.join(root, "accounts"))) {
      const text = fs.readFileSync(path.join(root, "accounts", name), "utf8");
      expect(text, name).not.toMatch(/from "\.\.\/agent\//);
    }
  });
});
