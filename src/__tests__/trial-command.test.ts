import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { helpText } from "../branding.js";
import { getConfigPath, resolvePath, saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import * as wallet from "../identity/wallet.js";
import * as provision from "../identity/provision.js";
import * as local from "../agent/local-runtime.js";
import { createDatabase } from "../state/database.js";
import { stateDirLocations } from "../state-dir.js";
import { parseRuntimeCommand as parse } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { CSV_HEADER } from "../economy/discovery.js";
import * as packaging from "../economy/package.js";
import { assessOpportunity, importObservations, listOpportunities } from "../economy/store.js";
import { parseTrialCommand, runTrialCommand } from "../economy/trial-command.js";

const flag = "--trial", id = "retail:cleanup", version = "a".repeat(64);
const invoke = (...args: string[]) => runTrialCommand(parseTrialCommand(args));
let home: string, file: string, current: string, legacy: string;
const originalExit = process.exitCode;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T13:00:00Z"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "trial cmd-"));
  vi.stubEnv("HOME", home);
  ({ current, legacy } = stateDirLocations());
  file = path.join(home, "afterzero-trial-1.zip");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected transport")));
  vi.spyOn(wallet, "readStoredWallet");
  vi.spyOn(wallet, "getWallet");
  vi.spyOn(provision, "loadApiKeyFromConfig");
  vi.spyOn(local, "runLocal").mockRejectedValue(new Error("Unexpected runtime"));
});

afterEach(() => {
  const calls = [fetch, wallet.getWallet, wallet.readStoredWallet, provision.loadApiKeyFromConfig, local.runLocal]
    .map(fn => vi.mocked(fn).mock.calls.length);
  process.exitCode = originalExit;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(calls).toEqual([0, 0, 0, 0, 0]);
});

function init() {
  const config = saveNewLocalConfig();
  const db = createDatabase(resolvePath(config.dbPath));
  try {
    getOrCreateLocalIdentity(db);
    importObservations(db.raw, CSV_HEADER + "\no0001,r000001,2026-12-21,retail,duplicates,request,100");
    return assessOpportunity(db.raw, id, listOpportunities(db.raw)[0].revision, {
      fit: "local", scope: "bounded", quoteCents: 100, costCents: 0, competition: "low", minutes: 1,
    }).revision;
  } finally { db.close(); }
}

it("defaults to history and accepts only explicit work and fixed-name exports", () => {
  expect(parse([flag])).toEqual({ action: flag, operation: "history" });
  expect(parse([flag, "history"])).toEqual(parse([flag]));
  expect(parse([flag, "run", id, version])).toEqual({ action: flag, operation: "run", revision: version });
  expect(parse([flag, "export", "256"])).toEqual({ action: flag, operation: "export", attempt: 256 });
  expect(parse([flag, "run", "-v"])).toEqual({ action: "--version" });
  expect(parse([flag, "--help"])).toEqual({ action: "--help" });
  expect(helpText()).toContain("--trial run retail:cleanup REVISION");
  expect(fs.readdirSync(home)).toEqual([]);
});

it.each([
  ["history", "more"], ["--run"], ["run"], ["run", id], ["run", id, version, "--wallet"],
  ["run", id, version, "source.csv"], ["run", "services:cleanup", version], ["run", "retail:report", version],
  ["run", id, version.toUpperCase()], ["run", id, version + "\n"], ["run", id, version.slice(1)],
  ["export", "1", "out.zip"], ["export", "01"], ["export", "0"], ["export", "1.0"], ["export", "257"],
  ["export", "-1"], ["export", "../1"], ["deliver"], ["import"],
])("rejects unsupported or mixed options %# before opening state", (...args) => {
  expect(() => parse([flag, ...args])).toThrow(/Invalid trial/);
  expect(fs.readdirSync(home)).toEqual([]);
});

it("refuses to initialize, migrate or touch credentials on signed or ambiguous profiles", () => {
  expect(() => invoke()).toThrow(/local installation/);
  expect(fs.readdirSync(home)).toEqual([]);
  const revision = init();
  expect(() => invoke("run", id, version)).toThrow(/refused/);
  fs.mkdirSync(legacy);
  expect(() => invoke("run", id, revision)).toThrow(/refused/);
  fs.rmdirSync(legacy);
  fs.writeFileSync(getConfigPath(), JSON.stringify({ backend: "conway", walletEnabled: true }));
  expect(() => invoke("run", id, revision)).toThrow(/refused/);
  expect(() => invoke()).toThrow(/local installation/);
});

it("dispatches history before migration and never starts the agent", async () => {
  fs.mkdirSync(legacy);
  init();
  const output: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { output.push(String(chunk)); return true; });
  const signed = vi.fn();
  await runCommand(parse([flag]), signed);
  expect(output).toEqual(["[]\n"]);
  expect(signed).not.toHaveBeenCalled();
  expect(fs.existsSync(current)).toBe(false);
  expect(fs.lstatSync(legacy).isDirectory()).toBe(true);
});

it("exits nonzero with a fixed failure receipt and no exportable file after processing failure", async () => {
  const revision = init();
  const output: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { output.push(String(chunk)); return true; });
  vi.spyOn(packaging, "buildReview").mockImplementationOnce(() => { throw new Error("private-fixture"); });
  await runCommand(parse([flag, "run", id, revision]), vi.fn());
  expect(process.exitCode).toBe(1);
  expect(JSON.parse(output[0])).toMatchObject({ receipt: { outcome: "processing_failed", archiveSha256: null } });
  expect(output[0]).not.toContain("private-fixture");
  expect(() => invoke("export", "1")).toThrow(/refused/);
  expect(fs.existsSync(file)).toBe(false);
});

it("publishes only a complete digest-checked ZIP once, with private permissions and no loose state files", () => {
  const revision = init();
  expect(invoke("run", id, revision)).toMatchObject({ ok: true, output: { reused: false } });
  expect(invoke("run", id, revision)).toMatchObject({ ok: true, output: { reused: true } });
  expect(fs.readdirSync(home)).toEqual([path.basename(current)]);
  expect(() => invoke("export", "2")).toThrow(/refused/);
  const first = invoke("export", "1");
  const bytes = fs.readFileSync(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  expect(first.output).toEqual({ file: path.basename(file), bytes: bytes.length, sha256 });
  expect(invoke().output).toMatchObject([{ attempt: 1, archiveSha256: sha256 }]);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(fs.statSync(file).nlink).toBe(1);
  fs.writeFileSync(file, "keep");
  expect(() => invoke("export", "1")).toThrow(/refused/);
  expect(fs.readFileSync(file, "utf8")).toBe("keep");
  fs.unlinkSync(file);
  fs.symlinkSync(path.join(home, "nonexistent"), file);
  expect(() => invoke("export", "1")).toThrow(/refused/);
  expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
  expect(fs.readdirSync(home)).toHaveLength(2);
});

it("cleans up incomplete writes, never publishes damaged bytes, and allows retry", () => {
  invoke("run", id, init());
  const sync = vi.spyOn(fs, "fsyncSync").mockImplementationOnce(() => { throw new Error("private-fixture"); });
  expect(() => invoke("export", "1")).toThrow(/^Trial export refused\..*destination\.$/);
  sync.mockRestore();
  expect(fs.readdirSync(home)).toEqual([path.basename(current)]);
  expect(invoke("export", "1").ok).toBe(true);
});
