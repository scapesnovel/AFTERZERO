/** Private staging only. Never put the runtime's create-or-repair path on a backup source. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import Database from "better-sqlite3";
import { readLocalIdentity } from "../identity/local.js";
import { isValidAddress, normalizeAddress } from "../identity/chain.js";
import { hostingReview } from "../hosting/review.js";
import { financialReport } from "../ledger/reports.js";
import { retireRestoredApprovals } from "../approvals/queue.js";
import { voidOpenPayments } from "../own-wallet/payments.js";
import { readOwnWallet } from "../own-wallet/record.js";
import { voidOpenProposals } from "../proposals/store.js";
import { checkDeliveryViews } from "../economy/work/delivery-views.js";
import { checkExecutionViews } from "../economy/work/execution-views.js";
import { checkCommands, rotateWorkEpoch } from "../economy/work/commands.js";
import { checkReads, markRestored } from "../economy/work/reads.js";
import { checkWork, holdRestoredWork } from "../economy/work/store.js";
import {
  applyMigrations, requireOpportunitySchema, requirePaymentSchema, requireProposalSchema, requireTrialSchema,
  requireWalletHistorySchema, requireWalletSchema, requireWorkCommandSchema, requireWorkReadsSchema, requireWorkSchema,
} from "./database.js";
import { SCHEMA_VERSION } from "./schema.js";

export type CheckpointOwner = { backend: "local" | "conway"; subject: string };
type Profile = { backend: "local" | "conway"; walletAddress?: string };
const MAX_DB_BYTES = 512 * 1024 * 1024;

// A valid SQLite file or a version row alone is not a recoverable installation.
const required = [
  "identity", "turns", "tool_calls", "kv", "goals", "task_graph", "event_stream", "knowledge_store",
  "heartbeat_entries", "heartbeat_schedule", "heartbeat_history", "heartbeat_dedup", "wake_events",
  "transactions", "spend_tracking", "installed_tools", "skills", "modifications", "soul_history",
  "working_memory", "episodic_memory", "semantic_memory", "procedural_memory", "relationship_memory",
  "session_summaries", "inference_costs", "model_registry", "children", "child_lifecycle_events",
  "registry", "reputation", "inbox_messages", "onchain_transactions", "discovered_agents_cache",
  "metric_snapshots", "policy_decisions", "ledger_entities", "ledger_accounts", "ledger_entries",
  "ledger_holds", "approvals",
];

function validate(db: Database.Database, backend: CheckpointOwner["backend"]): CheckpointOwner {
  const version = db.prepare<[], number>("SELECT max(version) FROM schema_version").pluck().get();
  if (!version || version < 13 || version > SCHEMA_VERSION) throw new Error("Unsupported checkpoint schema");
  if (db.pragma("integrity_check", { simple: true }) !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) {
    throw new Error("State integrity check failed");
  }
  const tables = new Set(db.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table'").pluck().all());
  if (required.some(name => !tables.has(name))) throw new Error("Incomplete state database");
  db.prepare("SELECT id,tool,fingerprint,created,expires,decision,decided,consumed FROM approvals LIMIT 0");
  if (version >= 14) {
    db.prepare("SELECT invalidated_by_restore_ms FROM approvals LIMIT 0");
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='approvals_retired'").get()) {
      throw new Error("Missing approval protection");
    }
  }
  if (version >= 15) requireOpportunitySchema(db);
  if (version >= 16) {
    requireTrialSchema(db);
    const packages = db.prepare<[], { archive: Buffer; digest: string }>(
      "SELECT archive, archive_sha256 AS digest FROM work_trials WHERE outcome = 'verified_for_review'",
    );
    for (const { archive, digest } of packages.iterate()) {
      if (createHash("sha256").update(archive).digest("hex") !== digest) throw new Error("Trial package mismatch");
    }
  }
  if (version >= 17) {
    requireWalletSchema(db);
    readOwnWallet(db);
  }
  if (version >= 18) requireWalletHistorySchema(db);
  if (version >= 19) requireProposalSchema(db);
  if (version >= 20) requirePaymentSchema(db);
  if (version >= 22) {
    requireWorkSchema(db);
    checkWork(db);
  }
  if (version >= 23) {
    requireWorkReadsSchema(db);
    checkReads(db);
  }
  if (version >= 24) { requireWorkCommandSchema(db); checkCommands(db); }
  if (version >= 25) checkExecutionViews(db);
  if (version >= 26) checkDeliveryViews(db);
  financialReport(db);
  const children = db.prepare<[], string>("SELECT id FROM ledger_entities WHERE id <> 'parent'").pluck().all();
  for (const id of children) financialReport(db, id);

  if (backend === "local") {
    const identity = readLocalIdentity({ raw: db });
    if (!identity) throw new Error("Missing local identity");
    hostingReview(db); // Validate if present; do not initialize older snapshots.
    return { backend, subject: `${identity.id}/${identity.createdAt}` };
  }
  const read = db.prepare<[string], string>("SELECT value FROM identity WHERE key = ?").pluck();
  const address = read.get("address");
  const chain = read.get("chainType");
  if (backend !== "conway" || !address || (chain !== "evm" && chain !== "solana") || !isValidAddress(address, chain)) {
    throw new Error("Missing or invalid signed identity");
  }
  return { backend, subject: `${chain}/${normalizeAddress(address, chain)}` };
}

function checkPath(file: string, existing: boolean): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat ? (!existing || !stat.isFile() || stat.nlink !== 1) : existing && !suffix) {
      throw new Error("Expected a regular state file and an unused staging path");
    }
  }
}

/** Consolidate committed WAL frames with SQLite itself, never by copying sidecars. */
export async function checkpointDatabase(source: string, file: string, profile: Profile): Promise<CheckpointOwner> {
  checkPath(source, true);
  checkPath(file, false);
  const live = new Database(source, { readonly: true, fileMustExist: true });
  try {
    const pageSize = Number(live.pragma("page_size", { simple: true }));
    const checkSize = (pages: number) => {
      if (pages * pageSize > MAX_DB_BYTES) throw new Error("Database exceeds checkpoint limit");
    };
    checkSize(Number(live.pragma("page_count", { simple: true })));
    await live.backup(file, { progress: ({ totalPages }) => { checkSize(totalPages); return 256; } });
  } finally { live.close(); }
  fs.chmodSync(file, 0o600);
  const copy = new Database(file, { fileMustExist: true });
  try {
    copy.pragma("trusted_schema = OFF");
    if (copy.pragma("journal_mode = DELETE", { simple: true }) !== "delete") throw new Error("Incomplete backup");
    const owner = validate(copy, profile.backend);
    if (profile.backend === "conway") {
      const chain = owner.subject.startsWith("evm/") ? "evm" : "solana";
      if (!profile.walletAddress || owner.subject !== `${chain}/${normalizeAddress(profile.walletAddress, chain)}`) {
        throw new Error("Signed profile does not match this database");
      }
    }
    return owner;
  } finally { copy.close(); }
}

/** Only call on an authenticated copy in a new private staging directory. */
export function prepareRecoveredDatabase(file: string, expected: CheckpointOwner): number {
  checkPath(file, true);
  const db = new Database(file, { fileMustExist: true });
  try {
    db.pragma("trusted_schema = OFF");
    db.pragma("foreign_keys = ON");
    if (db.pragma("journal_mode = DELETE", { simple: true }) !== "delete") throw new Error("Incomplete recovery");
    return db.transaction(() => {
      const owner = validate(db, expected.backend);
      if (owner.subject !== expected.subject) throw new Error("Checkpoint identity mismatch");
      applyMigrations(db);
      const retired = retireRestoredApprovals(db);
      voidOpenProposals(db);
      voidOpenPayments(db);
      holdRestoredWork(db);
      markRestored(db);
      rotateWorkEpoch(db);
      validate(db, expected.backend);
      return retired;
    }).immediate();
  } finally { db.close(); }
}
