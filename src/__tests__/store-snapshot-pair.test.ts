/** Two actual commits at an exact witness/head boundary; no statistical timing. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountStore } from "../accounts/store.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
type Store = AccountStore | AutomaticStore;
let root: string, source: string, witness: string, writer: Store, reader: Store;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "store-snapshot-pair-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  source = path.join(root, "store"); witness = path.join(root, "witness");
});
afterEach(() => {
  vi.restoreAllMocks(); reader?.close(); writer?.close(); vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

/** Capture real witness bytes, then commit twice before returning them to #fresh().
 * Reentrant reads by the writer are not injected or counted. */
function atWitnessRead(after: (read: number) => void) {
  const open = fs.openSync.bind(fs), close = fs.closeSync.bind(fs), read = fs.readFileSync.bind(fs);
  const witnessFds = new Set<number>();
  let busy = false, reads = 0;
  const wait = vi.spyOn(Atomics, "wait").mockReturnValue("timed-out");
  vi.spyOn(fs, "openSync").mockImplementation((file, flags, mode) => {
    const fd = open(file, flags, mode);
    if (String(file) === witness) witnessFds.add(fd);
    return fd;
  });
  vi.spyOn(fs, "closeSync").mockImplementation(fd => { witnessFds.delete(fd); return close(fd); });
  vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, options?: Parameters<typeof fs.readFileSync>[1]) => {
    const bytes = read(file, options);
    if (!busy && typeof file === "number" && witnessFds.has(file)) {
      busy = true;
      try { after(++reads); } finally { busy = false; }
    }
    return bytes;
  }) as typeof fs.readFileSync);
  return { wait, reads: () => reads };
}

describe.each(["accounts", "wallet"] as const)("%s read-only witness/head snapshots", kind => {
  function openWriter(): Store {
    return kind === "accounts" ? new AccountStore(source, witness, { modelUid }) : new AutomaticStore(source, witness, { modelUid });
  }
  beforeEach(() => {
    writer = kind === "accounts"
      ? new AccountStore(source, witness, { modelUid, initialize: true })
      : new AutomaticStore(source, witness, { modelUid,
        initialize: { wallet: "0x1111111111111111111111111111111111111111", walletCreatedMs: Date.now() - 1_000 } });
    reader = kind === "accounts" ? AccountStore.readOnly(source, witness, modelUid) : AutomaticStore.readOnly(source, witness, modelUid);
  });
  it("rereads after two completed writes between witness bytes and DB head", () => {
    const before = writer.binding().generation;
    const hooks = atWitnessRead(n => { if (n === 1) { writer.stop(); writer.stop(); } });
    expect(() => reader.policy()).not.toThrow();
    expect(hooks.reads()).toBe(2);
    expect(hooks.wait).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
    expect(writer.binding().generation).toBe(before + 2);
  });
  it("accepts a stable pair on the fourth attempt after three two-commit races", () => {
    const hooks = atWitnessRead(n => { if (n < 4) { writer.stop(); writer.stop(); } });
    expect(() => reader.policy()).not.toThrow();
    expect(hooks.reads()).toBe(4);
    expect(hooks.wait).toHaveBeenCalledTimes(3);
    for (const call of hooks.wait.mock.calls) expect(call.slice(1)).toEqual([0, 0, 2]);
  });
  it("refuses persistent two-commit races after four reads and three waits", () => {
    const hooks = atWitnessRead(() => { writer.stop(); writer.stop(); });
    expect(() => reader.policy()).toThrow();
    expect(hooks.reads()).toBe(4);
    expect(hooks.wait).toHaveBeenCalledTimes(3);
  });
  it("keeps the existing one-generation commit-before-witness read-only allowance", () => {
    const previous = fs.readFileSync(witness); writer.stop(); fs.writeFileSync(witness, previous);
    const hooks = atWitnessRead(() => {});
    expect(() => reader.policy()).not.toThrow();
    expect(hooks.reads()).toBe(1);
    expect(hooks.wait).not.toHaveBeenCalled();
    expect(() => writer.policy()).toThrow();
  });
  it("never accepts a persistent witness more than one behind", () => {
    const previous = fs.readFileSync(witness); writer.stop(); writer.stop(); fs.writeFileSync(witness, previous);
    const hooks = atWitnessRead(() => {});
    expect(() => reader.policy()).toThrow();
    expect(hooks.reads()).toBe(4);
    expect(hooks.wait).toHaveBeenCalledTimes(3);
  });
  it("refuses DB rollback behind an independently newer witness immediately", () => {
    const current = JSON.parse(fs.readFileSync(witness, "utf8")) as { generation: number };
    fs.writeFileSync(witness, JSON.stringify({ ...current, generation: current.generation + 2 }));
    const hooks = atWitnessRead(() => {});
    expect(() => reader.policy()).toThrow();
    expect(hooks.reads()).toBe(1);
    expect(hooks.wait).not.toHaveBeenCalled();
    expect(() => writer.policy()).toThrow();
  });
  it("does not accept equality reached by rolling the DB back during a retry", () => {
    const previous = fs.readFileSync(witness), generation = writer.binding().generation;
    const raw = new Database(path.join(source, kind === "accounts" ? "accounts.db" : "releaser.db"));
    try {
      const hooks = atWitnessRead(n => {
        if (n === 1) { writer.stop(); writer.stop(); fs.writeFileSync(witness, previous); }
        if (n === 2) raw.prepare("UPDATE meta SET generation=? WHERE id=1").run(generation);
      });
      expect(() => reader.policy()).toThrow();
      expect(hooks.reads()).toBe(2);
      expect(hooks.wait).toHaveBeenCalledTimes(1);
    } finally { raw.close(); }
  });
  it("refuses an unrelated history immediately", () => {
    const current = JSON.parse(fs.readFileSync(witness, "utf8")) as { store: string; generation: number };
    fs.writeFileSync(witness, JSON.stringify({ ...current, store: "another-history", generation: current.generation - 2 }));
    const hooks = atWitnessRead(() => {});
    expect(() => reader.policy()).toThrow();
    expect(hooks.reads()).toBe(1);
    expect(hooks.wait).not.toHaveBeenCalled();
  });
  it("refuses malformed generation or witness shape immediately", () => {
    const current = JSON.parse(fs.readFileSync(witness, "utf8")) as { generation: number };
    fs.writeFileSync(witness, JSON.stringify({ ...current, generation: "0" }));
    const hooks = atWitnessRead(() => {});
    expect(() => reader.policy()).toThrow();
    expect(hooks.reads()).toBe(1);
    expect(hooks.wait).not.toHaveBeenCalled();
  });
  it("never retries mismatches on a writer opening", () => {
    reader.close(); writer.close();
    const current = JSON.parse(fs.readFileSync(witness, "utf8")) as { generation: number };
    fs.writeFileSync(witness, JSON.stringify({ ...current, generation: current.generation - 2 }));
    const hooks = atWitnessRead(() => {});
    expect(openWriter).toThrow();
    expect(hooks.wait).not.toHaveBeenCalled();
  });
});
