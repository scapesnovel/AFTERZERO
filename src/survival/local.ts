/** Only the operator's local status can see this summary. Never send it to a model. */
import type { AutomatonDatabase } from "../types.js";
import { financialReport } from "../ledger/reports.js";
import { decideOperation, OPERATING_TIERS, type FreeCapacity, type OperatingReason } from "./operating.js";

const MINUTE_MS = 60_000;
const key = (id: string) => `local_survival:${id}`;

type Observation = ReturnType<typeof decideOperation> & { observedAtMs: number; retryAtMs?: number };

type Evidence =
  | { servicesReady: boolean; freeCapacity: Exclude<FreeCapacity, "rate_limited"> }
  | { servicesReady: true; freeCapacity: "rate_limited"; retryAtMs?: number };

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

function knownReason(value: unknown): value is OperatingReason {
  return typeof value === "string" && Object.hasOwn(OPERATING_TIERS, value);
}

/** No writes, probes or replay of an old capability. Only a retry deadline can delay work. */
export function readLocalSurvival(db: AutomatonDatabase, id: string): Observation | undefined {
  const raw = db.getKV(key(id));
  if (!raw || raw.length > 256) return;
  try {
    const row: unknown = JSON.parse(raw);
    if (!row || typeof row !== "object" || Array.isArray(row)) return;
    const { reason, observedAtMs, retryAtMs } = row as Record<string, unknown>;
    if (!knownReason(reason) || !timestamp(observedAtMs) || observedAtMs > Date.now()) return;
    const tier = OPERATING_TIERS[reason];
    if (reason === "rate_limited" || tier === "conserve") {
      if (!timestamp(retryAtMs) || retryAtMs < observedAtMs + MINUTE_MS) return;
      if (tier === "conserve" && retryAtMs !== observedAtMs + 2 * MINUTE_MS) return;
      return { tier, reason, observedAtMs, retryAtMs };
    }
    if (retryAtMs === undefined) return { tier, reason, observedAtMs };
  } catch {
    // A malformed status entry is not evidence of a running or funded service.
  }
}

/** Both status commands show the same historical decision, never a live health claim. */
export function localSurvivalLabel(db: AutomatonDatabase, id?: string): string {
  const result = id ? readLocalSurvival(db, id) : undefined;
  if (!result) return "not observed";
  const { tier, reason, observedAtMs, retryAtMs } = result;
  const notBefore = retryAtMs === undefined ? "" : `; not before ${new Date(retryAtMs).toISOString()}`;
  return `${tier} (${reason.replaceAll("_", " ")}) at ${new Date(observedAtMs).toISOString()}${notBefore}`;
}

function parentBook(db: AutomatonDatabase) {
  try {
    return financialReport(db.raw, "parent");
  } catch {
    // Do not guess at the cash position or echo operator data on reconciliation failure.
    return undefined;
  }
}

/** On success, call inside the turn savepoint so an unsuccessful write cannot claim a turn. */
export function recordLocalSurvival(db: AutomatonDatabase, id: string, evidence: Evidence): Observation {
  const book = evidence.servicesReady && evidence.freeCapacity === "available" ? parentBook(db) : undefined;
  const { reason, tier } = decideOperation({ ...evidence, book });
  const observedAtMs = Date.now();
  const result: Observation = { tier, reason, observedAtMs };
  if (evidence.freeCapacity === "rate_limited") {
    const until = timestamp(evidence.retryAtMs) ? evidence.retryAtMs : 0;
    result.retryAtMs = Math.max(until, observedAtMs + MINUTE_MS);
  } else if (tier === "conserve") {
    result.retryAtMs = observedAtMs + 2 * MINUTE_MS;
  }
  // Derive the tier from the reason on read. Never persist the report, exception or model.
  const encoded = JSON.stringify({ reason, observedAtMs, retryAtMs: result.retryAtMs });
  db.setKV(key(id), encoded);
  if (db.getKV(key(id)) !== encoded) throw new Error("Local survival status was not saved.");
  return result;
}
