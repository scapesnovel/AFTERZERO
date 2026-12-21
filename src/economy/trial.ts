/** Offline terminal history. No producer has a database handle or can make an approval. */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../identity/local.js";
import { requireOpportunitySchema, requireTrialSchema } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { ORACLE, RECIPE } from "./orders.js";
import { buildReview, MAX_PACKAGE_BYTES } from "./package.js";
import { trialPlan } from "./store.js";

type Db = Database.Database;
type Outcome = "verified_for_review" | "processing_failed" | "limit_exceeded" | "superseded";
export interface TrialReceipt {
  attempt: number;
  review: number;
  revision: string;
  recipe: typeof RECIPE;
  sourceSha256: string;
  finishedMs: number;
  elapsedMs: number;
  outcome: Outcome;
  archiveSha256: string | null;
}
const select = `SELECT attempt, review, revision, recipe, source_sha256 AS sourceSha256,
  finished_ms AS finishedMs, elapsed_ms AS elapsedMs, outcome, archive_sha256 AS archiveSha256
  FROM work_trials WHERE owner = ?`;
const cap = 256;

function independent(db: Db): void {
  if (db.inTransaction) throw new Error("Trial operations require a separate transaction.");
}

function ownerOf(db: Db): string {
  const identity = readLocalIdentity({ raw: db });
  if (!identity || db.prepare("SELECT max(version) FROM schema_version").pluck().get() !== SCHEMA_VERSION) {
    throw new Error("Current local installation required.");
  }
  requireOpportunitySchema(db);
  requireTrialSchema(db);
  return identity.id;
}

function next(db: Db): number {
  const last = db.prepare<[], number>("SELECT coalesce(max(attempt), 0) FROM work_trials").pluck().get();
  if (last === undefined || last >= cap) throw new Error("Trial history full.");
  return last + 1;
}

function checked(archive: Buffer, sha256: string | null): Buffer {
  if (!Buffer.isBuffer(archive) || archive.length > MAX_PACKAGE_BYTES ||
      createHash("sha256").update(archive).digest("hex") !== sha256) throw new Error("Invalid trial package.");
  return archive;
}

function packageFor(db: Db, owner: string, receipt: TrialReceipt): Buffer {
  if (receipt.outcome !== "verified_for_review" || receipt.recipe !== RECIPE ||
      receipt.sourceSha256 !== ORACLE.sourceSha256) throw new Error("No verified package.");
  const file = db.prepare<[string, number], Buffer>(
    "SELECT archive FROM work_trials WHERE owner = ? AND attempt = ?",
  ).pluck().get(owner, receipt.attempt);
  if (!file) throw new Error("Missing trial package.");
  return checked(file, receipt.archiveSha256);
}

function previous(db: Db, owner: string, revision: string): TrialReceipt | undefined {
  const receipt = db.prepare<[string, string, string], TrialReceipt>(
    select + " AND recipe = ? AND revision = ? AND outcome = 'verified_for_review'",
  ).get(owner, RECIPE, revision);
  if (receipt) packageFor(db, owner, receipt);
  return receipt;
}

export function trialHistory(db: Db): TrialReceipt[] {
  independent(db);
  return db.transaction(() => db.prepare<[string], TrialReceipt>(select + " ORDER BY attempt DESC").all(ownerOf(db)))();
}

/** Inspection, not execution: past packages remain exportable after their review expires. */
export function readTrial(db: Db, attempt: number) {
  independent(db);
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > cap) throw new Error("Invalid attempt.");
  return db.transaction(() => {
    const owner = ownerOf(db);
    const receipt = db.prepare<[string, number], TrialReceipt>(select + " AND attempt = ?").get(owner, attempt);
    if (!receipt) throw new Error("Unknown attempt.");
    return { receipt, archive: packageFor(db, owner, receipt) };
  })();
}

/** Recheck after isolated work. A racing success wins once; a changed decision cannot publish. */
export function runTrial(db: Db, revision: string) {
  independent(db);
  const admitted = db.transaction(() => {
    const owner = ownerOf(db);
    const plan = trialPlan(db, revision);
    if (!plan || plan.maxSpendCents !== 0 || !plan.advice.review) throw new Error("Ineligible or stale trial.");
    const prior = previous(db, owner, revision);
    if (!prior) next(db);
    return { owner, prior, review: plan.advice.review.sequence, limitMs: Math.min(20_000, plan.maxMinutes * 60_000) };
  })();
  if (admitted.prior) return { receipt: admitted.prior, reused: true };

  // No database transaction or write lock during compute. No partial state on interruption.
  const started = performance.now();
  let result: ReturnType<typeof buildReview> | undefined;
  try {
    const built = buildReview();
    checked(built.archive, built.sha256);
    result = built;
  } catch { /* Record only the fixed failure category, never producer input or diagnostics. */ }

  return db.transaction(() => {
    const owner = ownerOf(db);
    if (owner !== admitted.owner) throw new Error("Trial owner changed.");
    const current = trialPlan(db, revision);
    const prior = previous(db, owner, revision);
    if (prior) {
      if (!current) throw new Error("Review superseded.");
      return { receipt: prior, reused: true };
    }
    const elapsedMs = Math.ceil(performance.now() - started);
    const outcome: Outcome = !current || current.advice.review?.sequence !== admitted.review ? "superseded"
      : elapsedMs >= admitted.limitMs ? "limit_exceeded" : result ? "verified_for_review" : "processing_failed";
    const verified = outcome === "verified_for_review" ? result : undefined;
    const receipt: TrialReceipt = {
      attempt: next(db), review: admitted.review, revision, recipe: RECIPE, sourceSha256: ORACLE.sourceSha256,
      finishedMs: Date.now(), elapsedMs, outcome, archiveSha256: verified?.sha256 ?? null,
    };
    const saved = db.prepare(`INSERT INTO work_trials
      (attempt, owner, opportunity, review, revision, recipe, source_sha256, finished_ms, elapsed_ms,
       outcome, archive_sha256, archive) VALUES (@attempt, @owner, 'retail:cleanup', @review, @revision,
       @recipe, @sourceSha256, @finishedMs, @elapsedMs, @outcome, @archiveSha256, @archive)`)
      .run({ ...receipt, owner, archive: verified?.archive ?? null });
    if (saved.changes !== 1) throw new Error("Trial outcome not stored.");
    return { receipt, reused: false };
  }).immediate();
}
