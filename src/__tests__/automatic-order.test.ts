/** AP1f: queued bills and account requests are registered in the order they were queued, also when they
 * were queued within the same millisecond (a hosted-run flake of the AP1e process test). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountStore, requestAccount } from "../accounts/store.js";
import { AutomaticStore, submitObligation } from "../own-wallet/auto-store.js";
import { payee } from "./payment-node.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-order-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it("registers bills queued in one millisecond in the order they were queued", () => {
  const store = new AutomaticStore(path.join(root, "protected"), path.join(root, "witness"), { modelUid,
    initialize: { wallet: privateKeyToAccount(generatePrivateKey()).address, walletCreatedMs: Date.now() - 1_000 } });
  const amounts = [6_000, 2_000, 4_000, 1_000, 3_000];
  for (const [i, amountCents] of amounts.entries()) submitObligation(path.join(root, "protected"), { source: "reviewed-source",
    externalRef: `b${i}`, groupRef: `b${i}`, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
  expect(store.ingest()).toBe(5);
  expect(store.bills().map(each => each.amountCents)).toEqual(amounts);
  store.close();
});
it("registers account requests queued in one millisecond in the order they were queued", () => {
  const accountsRoot = path.join(root, "accounts");
  const store = new AccountStore(accountsRoot, path.join(root, "account-witness"), { modelUid, initialize: true });
  const keys = ["e", "b", "d", "a", "c"];
  for (const key of keys) requestAccount(accountsRoot, { version: 1, key, service: "s", origin: "https://s.example", purpose: "p", job: "j",
    category: "ordinary", automation: "permitted", termsSha256: null, costCents: 0, verification: [] });
  store.ingest();
  expect(store.accounts().map(each => each.key)).toEqual(keys);
  store.close();
});
