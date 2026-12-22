/** One local, durable operator reminder. No schedule, model capability or authorization. */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assessEarnings, type IncomeEvidence } from "./earnings.js";
import { readLocalIdentity } from "../identity/local.js";

export const HOSTING_POLICY = Object.freeze({
  first: "stay_or_better_free_no_card_deposit_or_hold",
  verification: "comparison_only",
  paid: "proven_benefit_and_verified_surplus_only",
  spendLimitCents: 0, migrationAuthorized: false,
} as const);

const KEY = "local_hosting_v1";
const MINUTE = 60_000;
const WEEK = 7 * 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REASONS = ["memory_pressure", "disk_pressure", "outage", "terms_changed", "verified_income"] as const;
type Reason = typeof REASONS[number];
export type Incident = "outage" | "terms_changed";
export interface Capacity { memoryUsedPct: number | null; diskUsedPct: number | null }
export interface Sensor { usedPct: number | null; streak: number; latched: boolean }
interface State {
  version: 1;
  owner: string;
  policy: typeof HOSTING_POLICY;
  sampledAtMs: number | null;
  memory: Sensor;
  disk: Sensor;
  last: Record<Exclude<Reason, "verified_income">, number | null> & { verified_income?: number };
  pending: { revision: string; openedAtMs: number; reasons: Reason[] } | null;
  acknowledgedAtMs: number | null;
}

function ensure(ok: boolean): asserts ok {
  if (!ok) throw new Error("Invalid hosting state or observation. Check identity, clock and revision.");
}

function date(ms: number, now: number) {
  ensure(Number.isSafeInteger(ms) && ms >= 0 && ms <= now);
}
function percent(value: number | null) {
  ensure(value === null || (Number.isInteger(value) && value >= 0 && value <= 100));
}
function emptySensor(): Sensor { return { usedPct: null, streak: 0, latched: false }; }
function read(db: Database.Database, now: number): State {
  const identity = readLocalIdentity({ raw: db });
  ensure(!!identity);
  const owner = `${identity.id}/${identity.createdAt}`;
  const raw = db.prepare<[string], string>("SELECT value FROM kv WHERE key = ?").pluck().get(KEY);
  const base: State = {
    version: 1, owner, policy: HOSTING_POLICY, sampledAtMs: null, memory: emptySensor(), disk: emptySensor(),
    last: { memory_pressure: null, disk_pressure: null, outage: null, terms_changed: null },
    pending: null, acknowledgedAtMs: null,
  };
  if (raw === undefined) return base;
  // Only our bounded canonical encoding is accepted. Never replace an unreadable reminder.
  try {
    ensure(typeof raw === "string" && raw.length < 2048);
    const row: State = JSON.parse(raw);
    for (const key of ["sampledAtMs", "acknowledgedAtMs"] as const) {
      if (row[key] !== null) date(row[key], now);
      base[key] = row[key];
    }
    for (const reason of REASONS) {
      const at = row.last[reason];
      if (reason === "verified_income") {
        // Optional in v1: a missing watermark means no receipt has triggered a review yet.
        if (at === undefined) continue;
        ensure(at !== null);
        date(at, now);
        base.last.verified_income = at;
      } else {
        ensure(at !== undefined);
        if (at !== null) date(at, now);
        base.last[reason] = at;
      }
    }
    for (const key of ["memory", "disk"] as const) {
      const { usedPct, streak, latched } = row[key];
      percent(usedPct);
      const high = usedPct !== null && usedPct >= 90;
      ensure(Number.isInteger(streak) && (high ? streak >= 1 && streak <= 3 : streak === 0));
      const at = base.last[`${key}_pressure`];
      ensure(typeof latched === "boolean" && (streak !== 3 || latched));
      if (latched) ensure(at !== null && (usedPct === null || high));
      if (at !== null) ensure(base.sampledAtMs !== null && at <= base.sampledAtMs);
      if (base.sampledAtMs === null) ensure(usedPct === null);
      base[key] = { usedPct, streak, latched };
    }
    if (row.pending !== null) {
      const { revision, openedAtMs, reasons } = row.pending;
      date(openedAtMs, now);
      ensure(typeof revision === "string" && UUID.test(revision));
      ensure(Array.isArray(reasons) && reasons.length > 0 && new Set(reasons).size === reasons.length);
      ensure(reasons.every(r => REASONS.includes(r) && base.last[r] != null));
      base.pending = { revision, openedAtMs, reasons };
    }
    for (const reason of REASONS) {
      const at = base.last[reason];
      if (at != null && !base.pending?.reasons.includes(reason)) {
        ensure(base.acknowledgedAtMs !== null && at <= base.acknowledgedAtMs);
      }
    }
    ensure(raw === JSON.stringify(base));
    return base;
  } catch { throw new Error("Unreadable hosting review. Inspect local state and clock."); }
}

function view(state: State) {
  const { policy, sampledAtMs, memory, disk, pending, acknowledgedAtMs } = state;
  // Acknowledging an incident cannot make a pre-incident comparison current again.
  const signals = [state.last.memory_pressure, state.last.disk_pressure, state.last.outage, state.last.terms_changed]
    .filter((ms): ms is number => ms !== null);
  return {
    policy, sampledAtMs, memory, disk, acknowledgedAtMs,
    lastOperationalSignalMs: signals.length ? Math.max(...signals) : null,
    pending: pending && {
      revision: pending.revision, openedAtMs: pending.openedAtMs,
      reasons: pending.reasons.map(reason => ({ reason, observedAtMs: state.last[reason]! })),
    },
  };
}

export function hostingReview(db: Database.Database) {
  return db.transaction(() => view(read(db, Date.now())))();
}

function update(db: Database.Database, change: (state: State, now: number) => void) {
  return db.transaction(() => {
    const now = Date.now();
    const state = read(db, now);
    const before = JSON.stringify(state);
    change(state, now);
    const encoded = JSON.stringify(state);
    const changed = encoded !== before;
    if (changed) {
      const result = db.prepare(`INSERT INTO kv(key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`).run(KEY, encoded);
      ensure(result.changes === 1 && JSON.stringify(read(db, now)) === encoded);
    }
    return { changed, review: view(state) };
  }).immediate();
}

/** Per-kind event-time watermarks survive acknowledgment. New evidence invalidates an old ack. */
function flag(state: State, reason: Reason, at: number, now: number) {
  const last = state.last[reason];
  if (last != null && at <= last) return;
  state.last[reason] = at;
  const reasons = state.pending?.reasons ?? [];
  if (!reasons.includes(reason)) reasons.push(reason);
  state.pending = { revision: randomUUID(), openedAtMs: state.pending?.openedAtMs ?? now, reasons };
}

export function recordIncident(db: Database.Database, reason: Incident, observedAtMs: number) {
  return update(db, (state, now) => {
    ensure(reason === "outage" || reason === "terms_changed");
    date(observedAtMs, now);
    ensure(now - observedAtMs <= WEEK);
    flag(state, reason, observedAtMs, now);
  });
}

/** Never accept a bare income signal. Reconcile under the same write lock as the reminder. */
export function recordEarnings(db: Database.Database, evidence: IncomeEvidence) {
  return update(db, (state, now) => {
    const result = assessEarnings(db, evidence);
    ensure(result.status === "operator_verified_against_book" && result.latestAtMs <= now);
    flag(state, "verified_income", result.latestAtMs, now);
  });
}

export function acknowledgeHosting(db: Database.Database, revision: string) {
  return update(db, (state, now) => {
    ensure(state.pending !== null && state.pending.revision === revision);
    state.pending = null;
    state.acknowledgedAtMs = now;
  });
}

export function recordCapacity(db: Database.Database, sample: Capacity) {
  return update(db, (state, now) => {
    percent(sample.memoryUsedPct);
    percent(sample.diskUsedPct);
    const elapsed = state.sampledAtMs === null ? Infinity : now - state.sampledAtMs;
    if (elapsed < MINUTE) return;
    state.sampledAtMs = now;
    for (const key of ["memory", "disk"] as const) {
      const sensor = state[key];
      const value = sample[`${key}UsedPct`];
      sensor.usedPct = value;
      if (elapsed > 5 * MINUTE) sensor.streak = 0;
      if (value === null || value < 90) {
        sensor.streak = 0;
        // Only a measured recovery ends an incident, never a gap or a failed probe.
        if (value !== null) sensor.latched = false;
        continue;
      }
      sensor.streak = Math.min(3, sensor.streak + 1);
      if (sensor.streak === 3 && !sensor.latched) {
        sensor.latched = true;
        flag(state, `${key}_pressure`, now, now);
      }
    }
  });
}

/** Shared operator status. Never send plan evidence or finances into model context. */
export function hostingLabel(db: Database.Database): string {
  try {
    const { pending } = hostingReview(db);
    if (!pending) return "no pending review";
    return `review pending: ${pending.reasons.map(r => r.reason.replaceAll("_", " ")).join(", ")}`;
  } catch { return "review unavailable; check local state and clock"; }
}
