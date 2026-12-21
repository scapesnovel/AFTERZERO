import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getConfigPath, resolvePath, saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import * as wallet from "../identity/wallet.js";
import * as provision from "../identity/provision.js";
import * as local from "../agent/local-runtime.js";
import { createDatabase } from "../state/database.js";
import { installThrough } from "./schema-fixture.js";
import { stateDirLocations } from "../state-dir.js";
import { parseRuntimeCommand as parse } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { CSV_HEADER, MAX_BYTES } from "../economy/discovery.js";
import { parseOpportunityCommand, runOpportunityCommand } from "../economy/command.js";
import { helpText } from "../branding.js";

const flag = "--opportunities";
const id = "nonprofit:form";
const version = "a".repeat(64);
const fields = ["fit=local", "competition=medium", "minutes=120", "cost_cents=0", "quote_cents=500", "scope=bounded"];
const csv = CSV_HEADER + "\no0001,r000001,2024-01-01,nonprofit,intake,request,500\n";
let home: string, current: string, legacy: string, file: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "opportunity-cmd-"));
  vi.stubEnv("HOME", home);
  ({ current, legacy } = stateDirLocations());
  file = path.join(current, "state.db");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network call")));
  vi.spyOn(wallet, "readStoredWallet");
  vi.spyOn(wallet, "getWallet");
  vi.spyOn(provision, "loadApiKeyFromConfig");
  vi.spyOn(local, "runLocal").mockRejectedValue(new Error("Unexpected local runtime"));
});
afterEach(() => {
  const calls = [fetch, wallet.getWallet, wallet.readStoredWallet, provision.loadApiKeyFromConfig, local.runLocal]
    .map(fn => vi.mocked(fn).mock.calls.length);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(calls).toEqual([0, 0, 0, 0, 0]);
});

function init() {
  const config = saveNewLocalConfig();
  const db = createDatabase(resolvePath(config.dbPath));
  try { return getOrCreateLocalIdentity(db); } finally { db.close(); }
}
async function* chunks(...parts: Buffer[]) { yield* parts; }
const list = () => runOpportunityCommand(parseOpportunityCommand([]));
const ingest = (input: AsyncIterable<unknown>) => runOpportunityCommand(parseOpportunityCommand(["import"]), input);

it("parses all four commands without touching state; version and help retain precedence", () => {
  expect(parse([flag])).toEqual({ action: flag, operation: "list" });
  expect(parse([flag, "list"])).toEqual(parse([flag]));
  expect(parse([flag, "import"])).toEqual({ action: flag, operation: "import" });
  expect(parse([flag, "plan", id, version])).toEqual({ action: flag, operation: "plan", id, revision: version });
  expect(parse([flag, "assess", id, version, ...fields])).toMatchObject({ action: flag, operation: "assess",
    id, revision: version, estimate: { fit: "local", scope: "bounded", competition: "medium", quoteCents: 500, costCents: 0, minutes: 120 } });
  expect(parse([flag, "assess", id, version, ...fields.map(f => f.split("=")[0] + "=unknown")])).toMatchObject({
    estimate: { fit: "unknown", scope: "unknown", competition: "unknown", minutes: null, costCents: null, quoteCents: null },
  });
  expect(parse([flag, "import", "--help"])).toEqual({ action: "--help" });
  expect(parse([flag, "plan", "-v"])).toEqual({ action: "--version" });
  expect(helpText()).toContain("--opportunities import");
  expect(fs.readdirSync(home)).toEqual([]);
});

const assess = [flag, "assess", id, version];
it.each([
  ["execute"], ["import", "path"], ["--run"], ["plan", id], ["list", "--wallet"], ["list", "--init"],
  ["plan", "anything", version], ["plan", id, "a".repeat(63)], ["plan", id, version.toUpperCase()],
  ["plan", id, version, "--run"], ["assess", id, version], ["assess", id, version, ...fields, "--backend"],
])("rejects ambiguous options %#", (...args) => {
  expect(() => parse([flag, ...args])).toThrow(/^Invalid opportunity command/);
  expect(fs.readdirSync(home)).toEqual([]);
});

it.each(["minutes=0", "minutes=10081", "quote_cents=+5", "cost_cents=-1", "cost_cents=1.2", "quote_cents=03",
  "quote_cents=1e2", "quote_cents=1000000000", "competition=", "fit=remote", "scope=all", "minutes=1=1",
  "fit=" + "x".repeat(70), "__proto__=example", "note=private-fixture", "fit=local"])("rejects invalid field %#", bad => {
  const args = [...fields];
  const index = args.findIndex(arg => arg.split("=")[0] === bad.split("=")[0]);
  args[bad === "fit=local" || index < 0 ? 1 : index] = bad;
  expect(() => parse([...assess, ...args])).toThrow(/^Invalid opportunity command\. See afterzero --help and DOCUMENTATION.md\.$/);
});

it("never creates or moves an installation or reads stdin on a missing profile", async () => {
  const read = vi.fn(() => chunks(Buffer.from(csv)));
  await expect(ingest({ [Symbol.asyncIterator]: read })).rejects.toThrow(/existing local/);
  expect(read).not.toHaveBeenCalled();
  expect(fs.readdirSync(home)).toEqual([]);
  saveNewLocalConfig();
  await expect(list()).rejects.toThrow(/existing local/);
  expect(fs.existsSync(file)).toBe(false);
  createDatabase(file).close();
  await expect(list()).rejects.toThrow(/existing local/);
  const db = new Database(file, { readonly: true });
  try { expect(db.prepare("SELECT * FROM identity").all()).toEqual([]); } finally { db.close(); }
});

it.each([{}, { backend: "conway", walletEnabled: true }, { backend: "local", walletEnabled: true },
  { backend: "unknown" }, { backend: "local", dbPath: "private-fixture" }])("refuses a nonlocal or invalid profile %#", async profile => {
  init();
  fs.writeFileSync(getConfigPath(), JSON.stringify(profile));
  await expect(list()).rejects.toThrow(/^Opportunities require one existing local profile, identity and current database\.$/);
});

it("rejects an old database with a real local identity without implicitly migrating it", async () => {
  const identity = init();
  fs.unlinkSync(file);
  const db = new Database(file);
  try {
    installThrough(db, 14);
    db.prepare("INSERT INTO identity(key, value) VALUES ('localId',?), ('localCreatedAt',?)").run(identity.id, identity.createdAt);
    await expect(ingest(chunks(Buffer.from(csv)))).rejects.toThrow(/existing local/);
    expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(14);
    expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='opportunity_reviews'").get()).toBeUndefined();
  } finally { db.close(); }
});

it("refuses conflicting homes and linked database files, but accepts the compatibility directory link", async () => {
  init();
  fs.mkdirSync(legacy);
  await expect(list()).rejects.toThrow(/existing local/);
  fs.rmdirSync(legacy);
  fs.symlinkSync(path.basename(current), legacy, "dir");
  await expect(list()).resolves.toEqual([]);
  fs.renameSync(file, file + ".other");
  fs.symlinkSync(file + ".other", file);
  await expect(list()).rejects.toThrow(/existing local/);
});

it("dispatches a read-only list in a legacy directory without migrating, loading a model or starting a runtime", async () => {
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

it("stops at the byte cap and reports only a fixed error for stream, decoding or content failures", async () => {
  init();
  let continued = false;
  async function* big() {
    yield Buffer.alloc(MAX_BYTES, 97);
    yield Buffer.alloc(1);
    continued = true;
  }
  async function* broken() { yield Buffer.from(csv); throw new Error("private-fixture"); }
  for (const input of [big(), broken(), chunks(Buffer.from(csv), Buffer.from([0xb0])),
    chunks(Buffer.from(csv + "private-fixture")), chunks()]) {
    await expect(ingest(input)).rejects.toThrow(/^Import refused\. Check coded CSV, size and reference conflicts\.$/);
  }
  expect(continued).toBe(false);
  await expect(list()).resolves.toEqual([]);
  await expect(ingest(chunks(Buffer.from(csv.slice(0, 10)), Buffer.from(csv.slice(10)))))
    .resolves.toEqual({ inserted: 1, unchanged: 0 });
});

it("does not copy database errors to diagnostics", async () => {
  init();
  const db = new Database(file);
  try {
    db.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON opportunity_observations
      BEGIN SELECT RAISE(ABORT, 'private-fixture'); END;`);
    await expect(ingest(chunks(Buffer.from(csv)))).rejects.toThrow(/^Import refused\. Check coded CSV, size and reference conflicts\.$/);
    expect(db.prepare("SELECT * FROM opportunity_observations").all()).toEqual([]);
  } finally { db.close(); }
});
