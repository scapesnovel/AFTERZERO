/** Closed execution data only. No runner, registry path, source or transport edge. */
import type Database from "better-sqlite3";
import { sha256 } from "./store.js";
import { isShopInput } from "../shop-orders.js";

export const EXECUTION_STATES = ["running", "verified", "failed", "interrupted"] as const;
export const FAILURE_REASONS = ["producer_failed", "verification_failed"] as const;
export const INTERRUPT_REASONS = ["stage_away", "stopped", "binding_changed", "hours_closed", "deadline", "restored", "process_lost"] as const;
export type ExecutionState = typeof EXECUTION_STATES[number];
export type ExecutionReason = typeof FAILURE_REASONS[number] | typeof INTERRUPT_REASONS[number] | null;
export interface Execution {
  sequence: number; taken_id: number; attempt: number; owner: string; epoch: string; revision: number; last_step: number;
  basis_sha256: string; capability_sha256: string; input_sha256: string; state: ExecutionState; reason: ExecutionReason;
  result_sha256: string | null; payload: string | null; at_ms: number; previous_sha256: string | null; sha256: string;
}
export type ExecutionBinding = Pick<Execution, "taken_id" | "owner" | "epoch" | "revision" | "last_step" | "basis_sha256" | "capability_sha256" | "input_sha256">;
export const EXECUTION_FIELDS = ["sequence", "taken_id", "attempt", "owner", "epoch", "revision", "last_step", "basis_sha256",
  "capability_sha256", "input_sha256", "state", "reason", "result_sha256", "payload", "at_ms", "previous_sha256"] as const;
export const executionDigest = (row: Omit<Execution, "sha256">) => sha256(["work-execution-1", ...EXECUTION_FIELDS.map(key => row[key])]);
/** What stands in place of a deleted result. Its `withdrawn` row in `deliveries` keeps a digest of everything else in the row (E4e). */
export const REMOVED = '{"removed":true}';
export const restDigest = (row: Execution) => sha256(["work-execution-rest-1", ...EXECUTION_FIELDS.filter(key => key !== "payload").map(key => row[key]), row.sha256]);
export const resultDigest = (payload: string) => sha256(["work-execution-result-1", payload]);
export const digest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
export function executionState(state: unknown, reason: unknown, result: unknown): boolean {
  return state === "running" ? reason === null && result === null :
    state === "verified" ? reason === null && digest(result) :
      state === "failed" ? FAILURE_REASONS.includes(reason as never) && result === null :
        state === "interrupted" && INTERRUPT_REASONS.includes(reason as never) && result === null;
}
export function checkPayload(row: Execution): void {
  if ((row.state === "verified") !== (row.payload !== null)) throw new Error("Invalid execution payload.");
  if (row.payload === null) return;
  const payload: unknown = JSON.parse(row.payload);
  if (Buffer.byteLength(row.payload) > 1_048_576 || !payload || typeof payload !== "object" ||
      Object.keys(payload).join() !== "source,candidate,evidence" || JSON.stringify(payload) !== row.payload ||
      row.result_sha256 !== resultDigest(row.payload)) throw new Error("Invalid execution payload.");
  const { source, candidate, evidence } = payload as Record<string, unknown>;
  // Shop files may hold every letter there is. Only what the tool itself writes must be free of control characters.
  const shop = typeof source === "string" && isShopInput(source), other = shop ? /(?![\r\n])\p{Cc}/u : /[^ -~\r\n]/;
  if (typeof source !== "string" || (shop ? Buffer.byteLength(source) : source.length) > 163_840 || (!shop && other.test(source)) ||
      sha256(["work-input-1", source]) !== row.input_sha256 || !candidate || typeof candidate !== "object" ||
      Object.keys(candidate).sort().join() !== "accounting,cleaned,exceptions" ||
      !Object.values(candidate).every(v => typeof v === "string" && v.length <= 200_000 && !other.test(v)) ||
      !evidence || typeof evidence !== "object" || Array.isArray(evidence)) throw new Error("Invalid execution payload.");
}
/** The results that were deleted, each with the digest of the rest of its row. Before version 5 there are none. */
const removedOf = (db: Database.Database): Map<number, string> => new Map((db.pragma("user_version", { simple: true }) as number) < 5 ? [] :
  db.prepare<[], { execution: number; rest_sha256: string }>("SELECT execution, rest_sha256 FROM deliveries WHERE rest_sha256 IS NOT NULL").all().map(row => [row.execution, row.rest_sha256]));
/** Replay all transitions and hashes, including after a SQL guard has been put back. */
export function executionsOf(db: Database.Database): Execution[] {
  // Both reads belong to one moment, also for somebody who only looks while the writer deletes a result.
  const [rows, removed] = db.transaction(() => [db.prepare<[], Execution>("SELECT * FROM executions ORDER BY sequence").all(), removedOf(db)] as const)();
  const last = new Map<number, Execution>();
  let previous: Execution | undefined;
  for (const row of rows) {
    const old = last.get(row.taken_id);
    if (Object.keys(row).length !== EXECUTION_FIELDS.length + 1 || row.sequence !== (previous?.sequence ?? 0) + 1 ||
        row.sequence > 100_000 || row.previous_sha256 !== (previous?.sha256 ?? null) || !digest(row.sha256) ||
        (removed.has(row.sequence) ? row.payload !== REMOVED || removed.get(row.sequence) !== restDigest(row) : row.sha256 !== executionDigest(row)) ||
        !executionState(row.state, row.reason, row.result_sha256) || !digest(row.epoch) ||
        ![row.basis_sha256, row.capability_sha256, row.input_sha256].every(digest) || !row.owner ||
        !Number.isSafeInteger(row.at_ms) || row.at_ms < 0 || row.revision < 1 || row.last_step < 1 ||
        (row.state === "running" ? old?.state === "running" || old?.state === "verified" || old?.state === "failed" ||
          row.attempt !== (old?.attempt ?? 0) + 1 :
          old?.state !== "running" || row.attempt !== old.attempt ||
          (["taken_id", "owner", "epoch", "revision", "last_step", "basis_sha256", "capability_sha256", "input_sha256"] as const)
            .some(key => row[key] !== old[key]))) throw new Error("Invalid execution history.");
    if (!removed.has(row.sequence)) checkPayload(row);
    last.set(row.taken_id, row); previous = row;
  }
  return rows;
}
