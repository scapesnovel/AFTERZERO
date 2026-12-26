/** Report-only probe: does an automatic-payments init that fails halfway lock the owner out? */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AutomaticStore } from "../own-wallet/auto-store.js";

const uid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-init-probe-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it("automatic store init can be retried after a stale lock beside the witness made it fail", () => {
  const registry = path.join(root, "wallet"), witness = path.join(root, "wallet-witness");
  const init = { wallet: `0x${"1".repeat(40)}`, walletCreatedMs: 1_000 };
  fs.writeFileSync(`${witness}.writer-lock`, "{}", { mode: 0o644 }); fs.chmodSync(`${witness}.writer-lock`, 0o644);
  expect(() => new AutomaticStore(registry, witness, { modelUid: uid, initialize: init })).toThrow();
  fs.rmSync(`${witness}.writer-lock`);
  const store = new AutomaticStore(registry, witness, { modelUid: uid, initialize: init });
  store.close();
});
