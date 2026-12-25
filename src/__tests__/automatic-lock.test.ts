/** AP1f.2: writer locks the kernel drops when the holder dies, for the payment store and the account
 * registry. A restart after a hard kill must work where process numbers repeat (containers, reboots);
 * a live holder, in this process or another, is never displaced. Disposable directories only. */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountStore } from "../accounts/store.js";
import { AccountError } from "../accounts/policy.js";
import { AutomaticPaymentError } from "../own-wallet/auto-policy.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const holder = fileURLToPath(new URL("./store-holder.ts", import.meta.url));
let root: string, home: string, child: ChildProcess | undefined;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-lock-"));
  home = path.join(root, "service-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
});
afterEach(() => { child?.kill("SIGKILL"); child = undefined; vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

async function hold(kind: "payments" | "accounts", storeRoot: string, witness: string): Promise<ChildProcess> {
  const proc = spawn(process.execPath, ["--import", "tsx", holder], { env: { ...process.env, HOME: home,
    AFTERZERO_TEST_HOLD: JSON.stringify({ kind, root: storeRoot, witness, modelUid }) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    proc.stdout!.on("data", (chunk: Buffer) => { if (chunk.toString().includes("held")) resolve(); });
    proc.on("exit", code => reject(new Error(`holder exited ${code}`)));
  });
  return proc;
}
async function kill(proc: ChildProcess): Promise<void> {
  const gone = new Promise(resolve => proc.on("exit", resolve));
  proc.kill("SIGKILL"); await gone;
}
/** What a restart in a fresh PID namespace finds: the old lock file naming a process number that is now
 * this very process, or another live one. */
const reused = (file: string, pid: number) => fs.writeFileSync(file, JSON.stringify({ pid, host: os.hostname() }), { mode: 0o600 });

const stores = {
  payments: {
    error: AutomaticPaymentError,
    create: (storeRoot: string, witness: string) => new AutomaticStore(storeRoot, witness, { modelUid,
      initialize: { wallet: privateKeyToAccount(generatePrivateKey()).address, walletCreatedMs: Date.now() - 1_000 } }),
    open: (storeRoot: string, witness: string) => new AutomaticStore(storeRoot, witness, { modelUid, repairWitness: true }),
  },
  accounts: {
    error: AccountError,
    create: (storeRoot: string, witness: string) => new AccountStore(storeRoot, witness, { modelUid, initialize: true }),
    open: (storeRoot: string, witness: string) => new AccountStore(storeRoot, witness, { modelUid, repairWitness: true }),
  },
} as const;

describe.each(["payments", "accounts"] as const)("the %s writer lock", kind => {
  const { error, create, open } = stores[kind];
  it("starts again after a hard kill although the old lock names this process or another live one", async () => {
    const storeRoot = path.join(root, "store"), witness = path.join(root, "witness");
    create(storeRoot, witness).close();
    child = await hold(kind, storeRoot, witness);
    expect(() => open(storeRoot, witness)).toThrow(error);
    await kill(child); child = undefined;
    for (const pid of [process.pid, process.ppid]) {
      reused(path.join(storeRoot, "writer.lock"), pid); reused(`${witness}.writer-lock`, pid);
      const store = open(storeRoot, witness);
      expect(JSON.parse(fs.readFileSync(path.join(storeRoot, "writer.lock"), "utf8")).pid).toBe(process.pid);
      expect(() => open(storeRoot, witness)).toThrow(error); // A live holder in this very process.
      store.close();
    }
    expect(fs.existsSync(path.join(storeRoot, "writer.lock"))).toBe(false);
    expect(fs.existsSync(path.join(storeRoot, "writer.lock.db"))).toBe(true); // Never deleted.
  });
  it("never takes the lock from a live holder in another process, whatever the old lock file says", async () => {
    const storeRoot = path.join(root, "store"), witness = path.join(root, "witness");
    create(storeRoot, witness).close();
    child = await hold(kind, storeRoot, witness);
    fs.rmSync(path.join(storeRoot, "writer.lock")); fs.rmSync(`${witness}.writer-lock`);
    expect(() => open(storeRoot, witness)).toThrow(error);
    reused(path.join(storeRoot, "writer.lock"), 999_999_999);
    expect(() => open(storeRoot, witness)).toThrow(error);
    expect(fs.existsSync(path.join(storeRoot, "writer.lock"))).toBe(true); // Left as the live holder's.
  });
  it("refuses a lock file that is not private", () => {
    const storeRoot = path.join(root, "store"), witness = path.join(root, "witness");
    create(storeRoot, witness).close();
    fs.chmodSync(path.join(storeRoot, "writer.lock.db"), 0o644);
    expect(() => open(storeRoot, witness)).toThrow(error);
    fs.chmodSync(path.join(storeRoot, "writer.lock.db"), 0o600);
    open(storeRoot, witness).close();
  });
});
