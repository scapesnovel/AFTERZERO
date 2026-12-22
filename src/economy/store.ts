/** Local operator repository. Each operation owns a single snapshot of the existing database. */
import type Database from "better-sqlite3";
import { financialReport } from "../ledger/reports.js";
import {
  discover, observationKey, parseObservations, type Observation, type OpportunityId,
} from "./discovery.js";
import { assess, draft, evaluate, rank, type Context, type Estimate, type Review } from "./review.js";

type Db = Database.Database;
const observations = `SELECT origin, ref, day, segment, need, evidence, budget_cents AS budgetCents
  FROM opportunity_observations`;
const latestReview = `SELECT id, sequence, day, evidence_version AS evidenceVersion, based_on AS basedOn,
  fit, scope, competition, cost_cents AS costCents, quote_cents AS quoteCents, minutes,
  available_cents AS availableCents, shortfall_cents AS shortfallCents
  FROM opportunity_reviews WHERE id = ? ORDER BY sequence DESC LIMIT 1`;

function independent(db: Db): void {
  if (db.inTransaction) throw new Error("Opportunity operations require a separate transaction.");
}

/** Lock before comparing existing rows. An exact retry does not even issue an INSERT. */
export function importObservations(db: Db, csv: string) {
  independent(db);
  return db.transaction(() => {
    const rows = parseObservations(csv, new Date().toISOString().slice(0, 10));
    const lookup = db.prepare<[string], Observation>(`${observations} WHERE ref = ?`);
    const save = db.prepare(`INSERT INTO opportunity_observations
      (origin, ref, day, segment, need, evidence, budget_cents)
      VALUES (@origin, @ref, @day, @segment, @need, @evidence, @budgetCents)`);
    let inserted = 0;
    for (const row of rows) {
      const prior = lookup.get(row.ref);
      if (prior) {
        if (observationKey(prior) !== observationKey(row)) throw new Error("Conflicting observation reference.");
      } else {
        if (save.run(row).changes !== 1) throw new Error("Observation not stored.");
        inserted++;
      }
    }
    return { inserted, unchanged: rows.length - inserted };
  }).immediate();
}

/** The read of the parent book establishes the snapshot. Do not pool child funds or keep the whole report. */
function contexts(db: Db, book = financialReport(db, "parent")): Context[] {
  const { asOfMs, availableCents, shortfallCents } = book;
  const asOf = new Date(asOfMs).toISOString().slice(0, 10);
  const rows = db.prepare<[], Observation>(observations).all();
  const latest = db.prepare<[OpportunityId], Review>(latestReview);
  return discover(rows, asOf).map(opportunity => ({
    opportunity, asOf, cash: { availableCents, shortfallCents }, review: latest.get(opportunity.id) ?? null,
  }));
}

function current(db: Db, id: OpportunityId): Context {
  const context = contexts(db).find(c => c.opportunity.id === id);
  if (!context) throw new Error("Unknown opportunity. List again.");
  return context;
}

export function listOpportunities(db: Db) {
  independent(db);
  return db.transaction(() => rank(contexts(db).map(evaluate)))();
}

/** A stale assessment must not silently supersede another operator's decision. */
/** E1 and the cash context must agree even at midnight or during a concurrent post. */
export function earningSnapshot(db: Db) {
  independent(db);
  return db.transaction(() => {
    const book = financialReport(db, "parent");
    const opportunities = rank(contexts(db, book).map(evaluate));
    return { book, opportunities };
  })();
}

export function assessOpportunity(db: Db, id: OpportunityId, revision: string, estimate: Estimate) {
  independent(db);
  return db.transaction(() => {
    const context = current(db, id);
    const review = assess(context, revision, estimate);
    const result = db.prepare(`INSERT INTO opportunity_reviews
      (id, sequence, day, evidence_version, based_on, fit, scope, competition,
       quote_cents, cost_cents, minutes, available_cents, shortfall_cents)
      VALUES (@id, @sequence, @day, @evidenceVersion, @basedOn, @fit, @scope, @competition,
       @quoteCents, @costCents, @minutes, @availableCents, @shortfallCents)`).run(review);
    if (result.changes !== 1) throw new Error("Review not stored.");
    return evaluate({ ...context, review });
  }).immediate();
}

/** A draft is a projection, never persisted as a runnable task. */
export function planOpportunity(db: Db, id: OpportunityId, revision: string) {
  independent(db);
  return db.transaction(() => draft(current(db, id), revision))();
}

/** Trial admission and completion must each check the draft in the caller's own snapshot. */
export function trialPlan(db: Db, revision: string) {
  if (!db.inTransaction) throw new Error("Trial review requires a transaction.");
  const context = current(db, "retail:cleanup");
  const advice = evaluate(context);
  if (advice.revision !== revision || !advice.canDraft) return undefined;
  return draft(context, revision);
}
