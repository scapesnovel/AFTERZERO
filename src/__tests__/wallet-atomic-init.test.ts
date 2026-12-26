/** Atomic, exclusive root wallet publication. Disposable local keys, never a node or funds. */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWalletOnly } from "../runtime-command.js";
import { readStoredWallet } from "../identity/wallet.js";
import { migrateStateDir } from "../state-dir.js";

let home: string, dir: string, wallet: string;
const init = () => initWalletOnly(migrateStateDir(home));
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-atomic-init-"));
  vi.stubEnv("HOME", home); dir = path.join(home, ".afterzero"); wallet = path.join(dir, "wallet.json");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });
function chain(kind: string): void {
  fs.mkdirSync(dir, { mode: 0o700 }); fs.writeFileSync(path.join(dir, "genesis.json"), JSON.stringify({ chainType: kind }));
}
describe.each(["evm", "solana"])("exclusive atomic %s wallet initialization", kind => {
  it("a forced partial write never reaches the final path and retry creates one complete private wallet", async () => {
    chain(kind); const write = fs.writeFileSync.bind(fs); let cut = false;
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation((...args) => {
      if (!cut && (typeof args[0] === "number" || String(args[0]) === wallet || path.basename(String(args[0])).startsWith(".wallet-init-"))) {
        cut = true; write(args[0], '{"chainType":'); throw new Error("pretend partial write");
      }
      return write(...args);
    });
    await expect(init()).rejects.toThrow(); spy.mockRestore();
    expect(cut).toBe(true); expect(fs.existsSync(wallet)).toBe(false);
    const first = await init();
    expect(readStoredWallet()?.chainType).toBe(kind);
    expect(fs.statSync(wallet).mode & 0o777).toBe(0o600);
    expect(await init()).toEqual({ ...first, isNew: false });
    expect(fs.readdirSync(dir).filter(name => name.startsWith(".wallet-init-"))).toEqual([]);
  });
  it.each(["write", "publish", "published", "cleanup"])("survives actual SIGKILL at %s", boundary => {
    chain(kind);
    const runtime = fileURLToPath(new URL("../runtime-command.ts", import.meta.url));
    const state = fileURLToPath(new URL("../state-dir.ts", import.meta.url));
    const script = path.join(home, "kill-wallet.mjs");
    fs.writeFileSync(script, `
      import fs from "node:fs";
      import { initWalletOnly } from ${JSON.stringify(runtime)};
      import { migrateStateDir } from ${JSON.stringify(state)};
      const boundary=${JSON.stringify(boundary)}, wallet=${JSON.stringify(wallet)};
      const kill=()=>process.kill(process.pid,"SIGKILL");
      const write=fs.writeFileSync.bind(fs), link=fs.linkSync.bind(fs), unlink=fs.unlinkSync.bind(fs);
      fs.writeFileSync=(...a)=>{if(boundary==="write"&&typeof a[0]==="number"){write(a[0],'{"chainType":');kill();}return write(...a);};
      fs.linkSync=(...a)=>{if(a[1]===wallet&&boundary==="publish")kill();const r=link(...a);if(a[1]===wallet&&boundary==="published")kill();return r;};
      fs.unlinkSync=(...a)=>{if(boundary==="cleanup"&&String(a[0]).includes("/.wallet-init-"))kill();return unlink(...a);};
      await initWalletOnly(migrateStateDir(${JSON.stringify(home)}));
    `, { mode: 0o600 });
    const child = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: process.cwd(), encoding: "utf8" });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    const before = fs.existsSync(wallet) ? fs.readFileSync(wallet) : undefined;
    for (const name of fs.readdirSync(dir).filter(name => name.startsWith(".wallet-init-") || name === "wallet.json")) {
      expect(fs.statSync(path.join(dir, name)).mode & 0o777).toBe(0o600);
    }
    if (before) expect(() => JSON.parse(before.toString())).not.toThrow();
    return init().then(() => {
      if (before) expect(fs.readFileSync(wallet)).toEqual(before);
      expect(readStoredWallet()?.chainType).toBe(kind);
      expect(fs.statSync(wallet).mode & 0o777).toBe(0o600);
      expect(fs.statSync(wallet).nlink).toBe(1);
      expect(fs.readdirSync(dir).filter(name => name.startsWith(".wallet-init-"))).toEqual([]);
    });
  });
  it("never replaces a wallet published by another creator immediately before publication", async () => {
    chain(kind); await init();
    const original = fs.readFileSync(wallet); fs.unlinkSync(wallet);
    const link = fs.linkSync.bind(fs); let raced = false;
    vi.spyOn(fs, "linkSync").mockImplementation((...args) => {
      if (String(args[1]) === wallet && !raced) { raced = true; fs.writeFileSync(wallet, original, { flag: "wx", mode: 0o600 }); }
      return link(...args);
    });
    await expect(init()).rejects.toThrow();
    expect(raced).toBe(true); expect(fs.readFileSync(wallet)).toEqual(original);
    expect(fs.readdirSync(dir).filter(name => name.startsWith(".wallet-init-"))).toEqual([]);
  });
});
it("never deletes or repairs an existing damaged final wallet", async () => {
  chain("evm"); fs.writeFileSync(wallet, '{"chainType":', { mode: 0o600 });
  const before = fs.readFileSync(wallet);
  await expect(init()).rejects.toThrow(); expect(fs.readFileSync(wallet)).toEqual(before);
});
it("only exact owned private initialization temporaries are cleaned on retry", async () => {
  chain("evm");
  const temporary = path.join(dir, `.wallet-init-${randomUUID()}`); fs.writeFileSync(temporary, "partial", { mode: 0o600 });
  await init(); expect(fs.existsSync(temporary)).toBe(false);
});
it.each(["unknown", ".wallet-init-not-a-uuid", ".wallet-init-00000000-0000-0000-0000-000000000000.extra"])(
  "unknown file %s still refuses without deleting anything", async name => {
    chain("evm"); const file = path.join(dir, name); fs.writeFileSync(file, "keep", { mode: 0o600 });
    await expect(init()).rejects.toThrow(); expect(fs.readFileSync(file, "utf8")).toBe("keep");
    expect(fs.existsSync(wallet)).toBe(false);
  },
);
it.each(["permissive", "symlink", "hardlink"])("unsafe %s temporary never gets cleaned or accepted", async kind => {
  chain("evm");
  const file = path.join(dir, `.wallet-init-${randomUUID()}`), other = path.join(home, "other");
  fs.writeFileSync(other, "keep", { mode: 0o600 });
  if (kind === "symlink") fs.symlinkSync(other, file);
  else if (kind === "hardlink") fs.linkSync(other, file);
  else fs.writeFileSync(file, "keep", { mode: 0o644 });
  await expect(init()).rejects.toThrow();
  expect(fs.lstatSync(file)).toBeTruthy(); expect(fs.readFileSync(other, "utf8")).toBe("keep");
  expect(fs.existsSync(wallet)).toBe(false);
});
