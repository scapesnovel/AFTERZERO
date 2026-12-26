/** Per-handle retirement must not starve a good token or another pretend request. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseAccountCommand, runAccountCommand, type AccountOwnerConfig } from "../accounts/owner.js";
import { AccountStore } from "../accounts/store.js";
const terms = "e".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, config: AccountOwnerConfig, file: string, server: http.Server, origin: string, posts: number;
const save = (name: string, value: unknown) => {
  const target = path.join(root, name); fs.writeFileSync(target, JSON.stringify(value), { mode: 0o600 }); return target;
};
const run = (kind: string, ...args: string[]) => runAccountCommand(parseAccountCommand([kind, file, ...args]));
const add = (key: string) => run("add", save(`${key}.json`, { version: 1, key, service: "pretend", origin, purpose: "work",
  job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] }));
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-retired-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  config = { version: 1, modelUid, accountsRoot: path.join(root, "registry"), witness: path.join(root, "witness"),
    vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 }); file = save("config.json", config); posts = 0;
  server = http.createServer((request, response) => {
    request.resume(); request.on("end", () => {
      posts++; response.setHeader("content-type", "application/json"); response.writeHead(201);
      response.end(JSON.stringify({ accountRef: `pretend-${posts}`, token: "pretend-token" }));
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await run("init"); await run("scope", save("scope.json", { version: 1, maxPerDay: 3,
    services: [{ service: "pretend", origin, terms: [terms], purposes: ["work"], maxAccounts: 2 }] }));
  await run("enable"); await add("first"); await run("once"); await run("stop");
});
afterEach(async () => {
  vi.unstubAllEnvs(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
  fs.rmSync(root, { recursive: true, force: true });
});
function damagePassword() {
  const store = AccountStore.readOnly(config.accountsRoot, config.witness, modelUid);
  try {
    const handles = store.handles(1);
    const secret = path.join(config.vault, `${handles.secret!}.sealed`), token = path.join(config.vault, `${handles.token!}.sealed`);
    fs.chmodSync(secret, 0o640); return { secret, token };
  } finally { store.close(); }
}
it("shreds a good token even when the password refuses shredding, reports pending, and retries later", async () => {
  const { secret, token } = damagePassword();
  await expect(run("revoke", "1")).resolves.toMatchObject({ accounts: [{ credentials: "revocation-cleanup-pending" }] });
  expect(fs.existsSync(token)).toBe(false); expect(fs.existsSync(secret)).toBe(true);
  fs.chmodSync(secret, 0o600); await run("revoke", "1"); expect(fs.existsSync(secret)).toBe(false);
  expect(await run("status")).toMatchObject({ accounts: [{ credentials: "revoked" }] });
});
it("keeps processing unrelated work despite an unshreddable retired password", async () => {
  damagePassword(); await run("revoke", "1"); await run("enable"); await add("second");
  await expect(run("once")).resolves.toBeDefined(); expect(posts).toBe(2);
});
