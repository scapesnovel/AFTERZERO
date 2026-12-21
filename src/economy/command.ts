/** Direct local operator only. Never interpret stdin as instructions or start a backend. */
import fs from "node:fs";
import Database from "better-sqlite3";
import { commandHint } from "../branding.js";
import { getConfigPath, loadProfileStatus, resolvePath } from "../config.js";
import { readLocalIdentity } from "../identity/local.js";
import { stateDirLocations } from "../state-dir.js";
import { requireOpportunitySchema } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { isOpportunityId, MAX_BYTES, type OpportunityId } from "./discovery.js";
import { estimateFields, type Estimate } from "./review.js";
import { assessOpportunity, importObservations, listOpportunities, planOpportunity } from "./store.js";

export type OpportunityCommand = { action: "--opportunities" } & (
  | { operation: "list" | "import" }
  | { operation: "assess"; id: OpportunityId; revision: string; estimate: Estimate }
  | { operation: "plan"; id: OpportunityId; revision: string }
);

function invalid(): never {
  throw new Error(`Invalid opportunity command. See ${commandHint("--help")} and DOCUMENTATION.md.`);
}

function parseEstimate(args: readonly string[]): Estimate {
  if (args.length !== 6) invalid();
  const fields = new Map<string, string>();
  for (const arg of args) {
    const [key, value, extra] = arg.split("=");
    if (!key || !value || extra !== undefined || fields.has(key)) invalid();
    fields.set(key, value);
  }
  function amount(name: string): number | null {
    const value = fields.get(name);
    if (value === "unknown") return null;
    if (!value || !/^(0|[1-9]\d{0,8})$/.test(value)) invalid();
    return Number(value);
  }
  function choice<T extends string>(name: string, choices: T[]): T {
    return choices.find(item => item === fields.get(name)) ?? invalid();
  }
  const minutes = amount("minutes");
  if (minutes !== null && (minutes < 1 || minutes > 10_080)) invalid();
  return estimateFields({
    fit: choice("fit", ["local", "blocked", "unknown"]),
    scope: choice("scope", ["bounded", "unclear", "unknown"]),
    competition: choice("competition", ["low", "medium", "high", "unknown"]),
    quoteCents: amount("quote_cents"), costCents: amount("cost_cents"), minutes,
  });
}

export function parseOpportunityCommand(options: readonly string[]): OpportunityCommand {
  if (options.length > 9 || options.some(value => value.length > 64)) invalid();
  const [operation = "list", id, revision, ...fields] = options;
  const action = "--opportunities";
  if ((operation === "list" || operation === "import") && options.length <= 1) return { action, operation };
  if (!isOpportunityId(id) || !/^[0-9a-f]{64}$/.test(revision)) invalid();
  if (operation === "plan" && !fields.length) return { action, operation, id, revision };
  if (operation === "assess") return { action, operation, id, revision, estimate: parseEstimate(fields) };
  return invalid();
}

/** Bound bytes before decoding. Latin-1 preserves high bytes for rejection by the ASCII parser. */
async function readExport(input: AsyncIterable<unknown>): Promise<string> {
  let csv = "";
  if (input === process.stdin && process.stdin.isTTY) throw new Error();
  for await (const chunk of input) {
    if (!Buffer.isBuffer(chunk) || chunk.length > MAX_BYTES - csv.length) throw new Error();
    csv += chunk.toString("latin1");
  }
  return csv;
}

function regular(file: string, optional = false): void {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat ? !stat.isFile() || stat.nlink !== 1 : !optional) throw new Error();
}

/** No create-or-repair path, including when a signed or unrelated database happens to exist. */
export function openEconomy(readonly: boolean): Database.Database {
  const { current, legacy } = stateDirLocations();
  if (fs.lstatSync(current, { throwIfNoEntry: false }) && fs.lstatSync(legacy, { throwIfNoEntry: false }) &&
      fs.realpathSync(current) !== fs.realpathSync(legacy)) throw new Error();
  regular(getConfigPath());
  const profile = loadProfileStatus();
  if (profile?.backend !== "local") throw new Error();
  const file = resolvePath(profile.dbPath);
  regular(file);
  for (const suffix of ["-wal", "-shm", "-journal"]) regular(file + suffix, true);
  const db = new Database(file, { fileMustExist: true, readonly });
  try {
    db.pragma("trusted_schema = OFF");
    db.pragma("foreign_keys = ON");
    const version = db.prepare("SELECT max(version) FROM schema_version").pluck().get();
    if (version !== SCHEMA_VERSION || !readLocalIdentity({ raw: db })) throw new Error();
    requireOpportunitySchema(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Only fixed diagnostics cross this boundary. Never log profile, path, CSV, SQL or stream errors. */
export async function runOpportunityCommand(command: OpportunityCommand, input?: AsyncIterable<unknown>) {
  let db: Database.Database;
  try { db = openEconomy(command.operation === "list" || command.operation === "plan"); }
  catch { throw new Error("Opportunities require one existing local profile, identity and current database."); }
  try {
    try {
      switch (command.operation) {
        case "list": return listOpportunities(db);
        case "import": return importObservations(db, await readExport(input ?? process.stdin));
        case "assess": return assessOpportunity(db, command.id, command.revision, command.estimate);
        case "plan": return planOpportunity(db, command.id, command.revision);
      }
    } finally { db.close(); }
  } catch {
    if (command.operation === "import") throw new Error("Import refused. Check coded CSV, size and reference conflicts.");
    if (command.operation === "list") throw new Error("Cannot list opportunities. Check local state, book and UTC clock.");
    throw new Error("Opportunity unavailable or stale. List again and check the revision and reasons.");
  }
}
