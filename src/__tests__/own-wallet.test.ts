/** Disposable wallets, key files and homes only. No network and no old signer in any case. */
import { execFileSync, spawn } from "node:child_process";
import { createDecipheriv, createECDH, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { getAddress, keccak256 } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isSensitiveFile } from "../agent/policy-rules/path-protection.js";
import { getConfigPath, saveNewLocalConfig } from "../config.js";
import { createConwayClient } from "../conway/client.js";
import { initStateRepo } from "../git/state-versioning.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import * as signer from "../identity/wallet.js";
import { StructuredLogger } from "../observability/logger.js";
import { OwnWalletError, parseOwnWalletCommand, runOwnWalletCommand } from "../own-wallet/command.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { isProtectedFile } from "../self-mod/code.js";
import { stateDirLocations } from "../state-dir.js";
import { runCheckpoint } from "../state/checkpoint.js";
import { createDatabase } from "../state/database.js";

const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
let root: string, home: string, state: string, legacy: string;
let backups: string, backup: string, keyFile: string, sealedKey: string;

function useHome(name: string) {
  home = path.join(root, name);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  vi.stubEnv("HOME", home);
  ({ current: state, legacy } = stateDirLocations(home));
  sealedKey = path.join(state, "own-wallet.key");
}
function initialize() {
  saveNewLocalConfig();
  const db = createDatabase(path.join(state, "state.db"));
  try { getOrCreateLocalIdentity(db); } finally { db.close(); }
}
function newKeyFile(name: string) {
  const file = path.join(root, "keys", name);
  fs.writeFileSync(file, randomBytes(32), { mode: 0o600 });
  return file;
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "own wallet-")));
  backups = path.join(root, "backups");
  for (const dir of [backups, path.join(root, "keys")]) fs.mkdirSync(dir, { mode: 0o700 });
  backup = path.join(backups, "agent.wallet");
  keyFile = newKeyFile("operator.key");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
  vi.spyOn(signer, "getWallet");
  vi.spyOn(signer, "readStoredWallet");
  useHome("home");
  initialize();
});
afterEach(() => {
  const calls = [fetch, signer.getWallet, signer.readStoredWallet].map(fn => vi.mocked(fn).mock.calls.length);
  StructuredLogger.resetSink();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
  expect(calls).toEqual([0, 0, 0]);
});

/** What the operator would read: undefined fields do not exist in the printed JSON. */
async function run(operation?: string, archive = backup, key = keyFile): Promise<Record<string, unknown>> {
  const options = operation ? [operation, archive, "--key-file", key] : [];
  return JSON.parse(JSON.stringify(await runOwnWalletCommand(parseOwnWalletCommand(options))));
}
function query<T>(sql: string): T[] {
  const db = new Database(path.join(state, "state.db"), { readonly: true });
  try { return db.prepare<[], T>(sql).all(); } finally { db.close(); }
}
const record = () => query("SELECT * FROM own_wallet")[0];
/** Read a sealed file by its documented layout and derive the address without the code under test. */
function unseal(file: string, key = keyFile) {
  const data = fs.readFileSync(file);
  expect(data).toHaveLength(85);
  const decipher = createDecipheriv("aes-256-gcm", fs.readFileSync(key), data.subarray(17, 29));
  decipher.setAAD(Buffer.from("AFTERZERO-WALLET\x01"));
  decipher.setAuthTag(data.subarray(69));
  const plain = Buffer.concat([decipher.update(data.subarray(29, 69)), decipher.final()]);
  const curve = createECDH("secp256k1");
  curve.setPrivateKey(plain.subarray(0, 32));
  const address = getAddress(`0x${keccak256(curve.getPublicKey().subarray(1)).slice(-40)}`);
  return { key: plain.toString("hex", 0, 32), createdMs: Number(plain.readBigUInt64BE(32)), address };
}
/** Every file below the test directory with its content, without the SQLite files. */
function files(): Record<string, string> {
  const found = fs.readdirSync(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(found.filter(f => !f.isDirectory() && !f.name.startsWith("state.db")).map(f => {
    const file = path.join(f.parentPath, f.name);
    return [file, f.isFile() ? fs.readFileSync(file, "hex") : "other"];
  }));
}

it("creates a sealed key with an equal backup, records the wallet and keeps the address back", async () => {
  const created = await run("create");
  const { address, key, createdMs } = unseal(backup);
  expect(created).toEqual({ action: "create", wallet: "backup_not_tested", keyFile: "present",
    createdAt: new Date(createdMs).toISOString(), next: expect.stringContaining("--own-wallet verify") });
  for (const file of [backup, sealedKey]) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(fs.readFileSync(sealedKey)).toEqual(fs.readFileSync(backup));
  expect(record()).toEqual({ id: 1, address, created_ms: createdMs, tested_ms: null });
  const { action, ...status } = created;
  expect(await run()).toEqual(status);
  for (const secret of [address, key, root]) expect(JSON.stringify(created).toLowerCase()).not.toContain(secret.toLowerCase());
});

it("shows the address only after a separate run has opened, compared and signed with the backup", async () => {
  await run("create");
  const { address } = unseal(backup);
  const verified = await run("verify");
  expect(verified).toEqual({ action: "verify", wallet: "ready", address, receives: "USDC on Base", keyFile: "present",
    createdAt: expect.any(String), backupTestedAt: expect.any(String) });
  const first = record();
  expect(await run("verify")).toEqual(verified);
  expect(record()).toEqual(first);
  const { action, ...status } = verified;
  expect(await run()).toEqual(status);
});

it("refuses a wrong key file, any changed byte, a cut or longer file and another wallet's backup", async () => {
  await run("create");
  const good = fs.readFileSync(backup);
  const damaged = path.join(backups, "damaged");
  const changed = [0, 16, 17, 28, 29, 60, 61, 68, 69, 84].map(at => {
    const data = Buffer.from(good);
    data[at] ^= 1;
    return data;
  });
  for (const data of [...changed, good.subarray(0, 84), Buffer.alloc(0), Buffer.concat([good, Buffer.alloc(1)])]) {
    fs.writeFileSync(damaged, data);
    for (const operation of ["verify", "restore"]) {
      await expect(run(operation, damaged)).rejects.toThrow(/does not open|no complete sealed wallet/);
    }
  }
  for (const operation of ["verify", "restore"]) {
    await expect(run(operation, backup, newKeyFile("wrong.key"))).rejects.toThrow(/does not open with this key file/);
    await expect(run(operation, path.join(backups, "missing"))).rejects.toThrow(/no complete sealed wallet/);
  }
  const mine = home, other = path.join(backups, "other.wallet");
  useHome("other");
  initialize();
  await run("create", other);
  vi.stubEnv("HOME", mine);
  useHome("home");
  for (const operation of ["verify", "restore"]) {
    await expect(run(operation, other)).rejects.toThrow(/belongs to another wallet/);
  }
  expect(record()).toMatchObject({ tested_ms: null });
  expect(await run()).not.toHaveProperty("address");
  expect(await run("verify")).toHaveProperty("address", unseal(backup).address);
});

it("never replaces a wallet, a sealed key or a file at the backup path", async () => {
  fs.writeFileSync(backup, "something of the operator");
  await expect(run("create")).rejects.toThrow(/already exists at the backup path/);
  expect(fs.readFileSync(backup, "utf8")).toBe("something of the operator");
  fs.rmSync(backup);
  fs.symlinkSync("dangling", backup);
  await expect(run("create")).rejects.toThrow(/already exists at the backup path/);
  fs.rmSync(backup);
  expect(fs.existsSync(sealedKey)).toBe(false);
  fs.writeFileSync(sealedKey, "of unknown origin");
  expect(await run()).toMatchObject({ wallet: "none", keyFile: "unusable" });
  await expect(run("create")).rejects.toThrow(/sealed key without a record/);
  expect(fs.readFileSync(sealedKey, "utf8")).toBe("of unknown origin");
  expect(record()).toBeUndefined();
  fs.rmSync(sealedKey);

  await run("create");
  const before = [files(), record()];
  await expect(run("create", path.join(backups, "second"))).rejects.toThrow(/already has a wallet/);
  await expect(run("create")).rejects.toThrow(/already has a wallet/);
  expect([files(), record()]).toEqual(before);
});

it("gives commands that run at the same time exactly one wallet", async () => {
  const start = (target: string) => new Promise<{ code: number | null; text: string }>((resolve, reject) => {
    const args = ["--import", "tsx", entry, "--own-wallet", "create", target, "--key-file", keyFile];
    const proc = spawn(process.execPath, args, { env: { HOME: home, PATH: process.env.PATH } });
    let text = "";
    for (const pipe of [proc.stdout, proc.stderr]) pipe.on("data", chunk => { text += chunk; });
    proc.once("error", reject);
    proc.once("close", code => resolve({ code, text }));
  });
  const targets = ["one", "two", "three"].map(name => path.join(backups, name));
  const results = await Promise.all(targets.map(start));
  expect(results.map(r => r.code).sort()).toEqual([0, 1, 1]);
  for (const { code, text } of results) {
    if (code === 0) expect(JSON.parse(text)).toMatchObject({ wallet: "backup_not_tested" });
    else expect(text).toBe("This installation already has a wallet. It is never replaced.\n");
  }
  const winner = targets.filter(file => fs.existsSync(file));
  expect(winner).toEqual([targets[results.findIndex(r => r.code === 0)]]);
  expect(fs.readFileSync(sealedKey)).toEqual(fs.readFileSync(winner[0]));
  expect(record()).toMatchObject({ address: unseal(winner[0]).address });
}, 60_000);

it("writes nothing while another program holds the database", async () => {
  const other = new Database(path.join(state, "state.db"));
  const before = files();
  other.exec("BEGIN IMMEDIATE");
  try { await expect(run("create")).rejects.toThrow(/busy\. Nothing was changed/); }
  finally { other.exec("ROLLBACK"); other.close(); }
  expect(files()).toEqual(before);
  expect(record()).toBeUndefined();
});

it("restores a missing key file, repeats safely and never overwrites one that does not fit", async () => {
  await run("create");
  const good = fs.readFileSync(backup);
  fs.rmSync(sealedKey);
  expect(await run()).toMatchObject({ wallet: "backup_not_tested", keyFile: "missing", next: expect.stringContaining("restore") });
  const restored = await run("restore");
  expect(restored).toMatchObject({ action: "restore", wallet: "ready", address: unseal(backup).address, keyFile: "present" });
  expect(fs.readFileSync(sealedKey)).toEqual(good);
  expect(fs.statSync(sealedKey).mode & 0o777).toBe(0o600);
  expect(await run("restore")).toEqual(restored);

  const foreign = path.join(backups, "foreign");
  useHome("other");
  initialize();
  await run("create", foreign);
  useHome("home");
  for (const wrong of [Buffer.from("cut"), fs.readFileSync(foreign)]) {
    fs.writeFileSync(sealedKey, wrong);
    expect(await run("verify")).toMatchObject({ keyFile: "unusable", next: expect.stringContaining("restore") });
    await expect(run("restore")).rejects.toThrow(/never overwritten\. Move it aside/);
    expect(fs.readFileSync(sealedKey)).toEqual(wrong);
  }
  fs.renameSync(sealedKey, path.join(backups, "aside"));
  expect(await run("restore")).toEqual(restored);
});

it.each([true, false])("takes over a wallet that has no record here (sealed key left behind: %s)", async left => {
  await run("create");
  const { address, createdMs } = unseal(backup);
  useHome("next");
  initialize();
  if (left) fs.copyFileSync(backup, sealedKey);
  expect(await run()).toMatchObject({ wallet: "none", next: expect.stringContaining(left ? "restore" : "create") });
  await expect(run("verify")).rejects.toThrow(/No wallet is recorded here/);
  expect(await run("restore")).toMatchObject({ wallet: "ready", address, keyFile: "present" });
  expect(record()).toEqual({ id: 1, address, created_ms: createdMs, tested_ms: expect.any(Number) });
  await expect(run("create", path.join(backups, "second"))).rejects.toThrow(/already has a wallet/);
});

it("refuses to test a backup while the clock is earlier than the wallet", async () => {
  await run("create");
  const clock = vi.spyOn(Date, "now").mockReturnValue(unseal(backup).createdMs - 1);
  for (const operation of ["verify", "restore"]) await expect(run(operation)).rejects.toThrow(/clock/);
  clock.mockRestore();
  expect(record()).toMatchObject({ tested_ms: null });
});

it("parses a closed grammar and never repeats what was typed", () => {
  const flag = "--own-wallet";
  expect(parseRuntimeCommand([flag])).toEqual({ action: flag, operation: "status" });
  for (const operation of ["create", "verify", "restore"] as const) {
    expect(parseRuntimeCommand([flag, operation, "/b", "--key-file", "/k"])).toEqual({ action: flag, operation, backup: "/b", keyFile: "/k" });
  }
  for (const line of ["create", "status", "create /b", "create /b /k", "create /b --key /k", "create b --key-file /k",
    "create /b --key-file k", "create /b --key-file /b", "create /b/../c --key-file /k", "create / --key-file /k",
    "create /b --key-file /k --run", "delete /b --key-file /k", "--run", "/b --key-file /k create"]) {
    expect(() => parseRuntimeCommand([flag, ...line.split(" ")])).toThrow(
      "Invalid wallet command. Use afterzero --own-wallet alone or " +
      "afterzero --own-wallet create|verify|restore /absolute/backup --key-file /absolute/key, " +
      "or afterzero --own-wallet sync, afterzero --own-wallet reject NUMBER, " +
      "or afterzero --own-wallet pay NUMBER RECIPIENT AMOUNT --key-file /absolute/key, " +
      "or afterzero --own-wallet auto OP /absolute/private-config");
  }
});

it("accepts only a private key file and paths outside the state directory and any checkout", async () => {
  const inside = path.join(state, "backup"), checkout = path.join(root, "project"), link = path.join(root, "keys", "link");
  fs.mkdirSync(path.join(checkout, ".git"), { recursive: true });
  fs.mkdirSync(path.join(checkout, "sub"));
  const short = newKeyFile("short"), open = newKeyFile("open"), inState = path.join(state, "operator");
  fs.truncateSync(short, 31);
  fs.chmodSync(open, 0o644);
  fs.copyFileSync(keyFile, inState);
  fs.symlinkSync(keyFile, link);
  const before = files();
  for (const [target, key] of [[inside, keyFile], [path.join(checkout, "b"), keyFile], [path.join(checkout, "sub", "b"), keyFile],
    [path.join(root, "nowhere", "b"), keyFile], [backup, inState]]) {
    await expect(run("create", target, key)).rejects.toThrow(/checking HOME, the backup path and the key file path/);
  }
  for (const key of [short, open, link, path.join(root, "keys", "none")]) {
    await expect(run("create", backup, key)).rejects.toThrow(/reading the private 32-byte key file/);
  }
  fs.chmodSync(home, 0o770);
  await expect(run("create")).rejects.toThrow(/checking HOME/);
  fs.chmodSync(home, 0o700);
  expect(files()).toEqual(before);
  expect(record()).toBeUndefined();
});

it("needs one initialized local installation and changes nothing in any other", async () => {
  const refusal = /^The wallet needs one initialized local installation/;
  const attempts = async () => {
    const before = files();
    for (const operation of [undefined, "create"]) await expect(run(operation)).rejects.toThrow(refusal);
    expect(files()).toEqual(before);
  };
  const profile = fs.readFileSync(getConfigPath());
  for (const saved of [{ backend: "conway", walletEnabled: true }, {}, { backend: "local", walletEnabled: true }]) {
    fs.writeFileSync(getConfigPath(), JSON.stringify(saved));
    await attempts();
  }
  fs.writeFileSync(getConfigPath(), profile);
  fs.mkdirSync(legacy);
  await attempts();
  fs.rmdirSync(legacy);
  const db = new Database(path.join(state, "state.db"));
  db.exec("INSERT INTO schema_version(version) VALUES (12345)");
  await attempts();
  db.exec("DELETE FROM schema_version WHERE version = 12345; DELETE FROM identity");
  await attempts();
  db.close();
  useHome("empty");
  await attempts();
  expect(fs.readdirSync(home)).toEqual([]);
});

it("keeps the key, the early address and every path out of output, errors and logs", async () => {
  const lines: string[] = [];
  StructuredLogger.setSink(entry => lines.push(JSON.stringify(entry)));
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { lines.push(String(chunk)); return true; });
  vi.spyOn(console, "error").mockImplementation((...args) => { lines.push(args.join(" ")); });
  const signed = vi.fn();
  const typed = async (...args: string[]) => {
    try { await runCommand(parseRuntimeCommand(args), signed); }
    catch (error) { lines.push(String((error as Error).stack), String((error as Error).message)); }
  };
  const act = (operation: string, archive = backup, key = keyFile) => typed("--own-wallet", operation, archive, "--key-file", key);
  await act("create");
  const { address, key } = unseal(backup);
  await act("create");
  await act("create", path.join(backups, "again"));
  await act("verify", backup, newKeyFile("wrong.key"));
  await act("verify", keyFile, backup);
  await act("restore", path.join(root, "nowhere", "b"));
  await typed("--own-wallet");
  await typed("--status");
  const db = new Database(path.join(state, "state.db"));
  db.exec("DROP TRIGGER own_wallet_once");
  await act("verify");
  db.close();
  const text = lines.join("\n").replace(/^ +at .*$/gm, "").toLowerCase();
  for (const secret of [key, address, address.slice(2, 12), root, "operator.key", "agent.wallet",
    fs.readFileSync(keyFile, "hex"), fs.readFileSync(backup, "hex")]) expect(text).not.toContain(secret.toLowerCase());
  expect(text).toContain("own wallet: created, backup not tested (afterzero --own-wallet)");
  expect(signed).not.toHaveBeenCalled();
});

it("stays out of Git, checkpoints and file reads, and is found missing after a recovery", async () => {
  await run("create");
  const { address } = await run("verify");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: state, encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(state, "notes.md"), "kept");
  await initStateRepo(createConwayClient({ sandboxId: "", apiUrl: "https://unused.invalid", apiKey: "" }));
  expect(git("ls-files").split("\n")).toEqual([".gitignore", "notes.md"]);
  expect(git("check-ignore", "own-wallet.key")).toBe("own-wallet.key");
  expect([isSensitiveFile(sealedKey), isProtectedFile(sealedKey)]).toEqual([true, true]);

  const archive = path.join(backups, "state.azsnap");
  await runCheckpoint({ action: "--snapshot", archive, keyFile });
  useHome("next");
  await runCheckpoint({ action: "--restore", archive, keyFile });
  expect(fs.readdirSync(state)).toContain("notes.md");
  expect(fs.existsSync(sealedKey)).toBe(false);
  const lost = { wallet: "ready", address, keyFile: "missing", next: expect.stringContaining("Bring it back before anything is paid in") };
  expect(await run()).toMatchObject(lost);
  expect(await run("verify")).toMatchObject(lost);
  expect(await run("restore")).toMatchObject({ wallet: "ready", address, keyFile: "present" });
  expect(fs.readFileSync(sealedKey)).toEqual(fs.readFileSync(backup));
  expect(await run()).not.toHaveProperty("next");
});

it("uses fixed refusals of its own type, so that the program prints them as they are", async () => {
  await expect(run("verify")).rejects.toBeInstanceOf(OwnWalletError);
  fs.writeFileSync(path.join(state, "state.db"), "not a database");
  await expect(run()).rejects.toBeInstanceOf(OwnWalletError);
  await expect(run("create")).rejects.toBeInstanceOf(OwnWalletError);
});
