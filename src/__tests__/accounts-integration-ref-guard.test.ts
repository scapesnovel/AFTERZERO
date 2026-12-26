/** AC1d: malformed trusted-adapter references never reach durable owner output. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AccountStore } from "../accounts/store.js";

it("refuses unsafe/missing reference values and unknown/non-created requests without changing history", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ac1d-ref-guard-")), home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "a".repeat(64);
  const store = new AccountStore(path.join(root, "registry"), path.join(root, "witness"), { modelUid, initialize: true });
  try {
    const need = { version: 1 as const, key: "one", service: "pretend", origin: "http://127.0.0.1:9", purpose: "work",
      job: "job", category: "ordinary" as const, automation: "permitted" as const, termsSha256: terms, costCents: 0, verification: [] };
    store.setScope({ version: 1, maxPerDay: 5, services: [
      { service: "pretend", origin: need.origin, purposes: ["work"], terms: [terms], maxAccounts: 2 },
    ] }); store.enable(); store.register(need); store.classify(); store.beginCreate(1); store.created(1, "original", null, true);
    store.register({ ...need, key: "waiting" });
    const before = { binding: store.binding(), accounts: store.accounts(), events: store.events() };
    // Type assertions deliberately model invalid values from a faulty runtime adapter, not valid callers.
    const invalid: unknown[] = ["", "../key", "private marker", "line\nbreak", "x".repeat(129), undefined, null, 123, {}, ["safe"]];
    for (const value of invalid) expect(() => store.tokenRecoveryMismatch(1, value as string)).toThrow();
    expect(() => store.tokenRecoveryMismatch(999, "safe")).toThrow();
    expect(() => store.tokenRecoveryMismatch(2, "safe")).toThrow();
    expect(() => store.tokenRecoveryMismatch(1, "original")).toThrow();
    expect({ binding: store.binding(), accounts: store.accounts(), events: store.events() }).toEqual(before);
    store.tokenRecoveryMismatch(1, "other-safe"); store.tokenRecoveryMismatch(1, "other-safe");
    expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toMatchObject([{ accountRef: "other-safe", reason: "other-safe" }]);
    expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toHaveLength(1);
    expect(store.accounts()).toEqual(before.accounts);
  } finally { store.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); }
});
