/** Fixed public diagnostics for wallet protected-file failures; no private path/system detail. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AutomaticPaymentError } from "../own-wallet/auto-policy.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const refusal = "Automatic payment is withheld. Check the protected owner status; no replacement was sent.";
let base: string, root: string, witness: string;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "private-wallet-path-"));
  const home = path.join(base, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  root = path.join(base, "secret-protected-root"); witness = path.join(base, "secret-witness");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(base, { recursive: true, force: true }); });
function fixed(open: () => unknown): void {
  let caught: unknown;
  try { open(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(AutomaticPaymentError);
  expect((caught as Error).message).toBe(refusal);
  expect(String(caught)).not.toContain(base);
}
function initialized(): void {
  new AutomaticStore(root, witness, { modelUid, initialize: { wallet: `0x${"1".repeat(40)}`, walletCreatedMs: 1 } }).close();
}
it("missing private root gives only the fixed refusal", () => {
  fixed(() => AutomaticStore.readOnly(root, witness, modelUid));
});
it("missing private database gives only the fixed refusal", () => {
  initialized(); fs.unlinkSync(path.join(root, "releaser.db"));
  fixed(() => AutomaticStore.readOnly(root, witness, modelUid));
});
it("witness removed after named stat and before open gives only the fixed refusal", () => {
  initialized(); const open = fs.openSync.bind(fs); let removed = false;
  vi.spyOn(fs, "openSync").mockImplementation((...args) => {
    if (String(args[0]) === witness && !removed) { removed = true; fs.unlinkSync(witness); }
    return open(...args);
  });
  fixed(() => AutomaticStore.readOnly(root, witness, modelUid));
  expect(removed).toBe(true);
});
