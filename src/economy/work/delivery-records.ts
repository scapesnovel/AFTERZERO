/** What became of finished work, as closed data only (E4e). No path, result, ad word or transport edge. */
import type Database from "better-sqlite3";
import { digest } from "./execution-records.js";
import { sha256 } from "./store.js";

/** Why a result is not kept here any longer. Withdrawing and deleting it are one step. The last four come from its sending or from another one of
 * the same request (sending-records.ts). */
export const WITHDRAW_REASONS = ["cancelled", "too_late", "kept_too_long", "room", "delivered", "refused", "not_received", "duplicate"] as const;
export type WithdrawReason = typeof WITHDRAW_REASONS[number];
/** The most that one package may take. The largest checked result, three outputs of 200,000 bytes, fits. */
export const PACKAGE_BYTES = 1_048_576;
/** The owner's 30 days (R47). A result that never went out is kept no longer than this after the work ended. */
export const KEEP_MS = 30 * 86_400_000;

export interface Delivery {
  sequence: number; taken_id: number;
  /** The verified execution it belongs to. */
  execution: number;
  state: "packed" | "withdrawn"; reason: WithdrawReason | null;
  /** The way back: our code for the source and the digest of its own number for the request. */
  recipient: string | null;
  /** The ad as it was when the work was done, every field of it. */
  ad_sha256: string | null;
  package_sha256: string | null; package_bytes: number | null;
  /** Of a deleted result: everything else in the row of its execution. */
  rest_sha256: string | null;
  at_ms: number; previous_sha256: string | null; sha256: string;
}
export const DELIVERY_FIELDS = ["sequence", "taken_id", "execution", "state", "reason", "recipient", "ad_sha256", "package_sha256", "package_bytes",
  "rest_sha256", "at_ms", "previous_sha256"] as const;
export const deliveryDigest = (row: Omit<Delivery, "sha256">) => sha256(["work-delivery-1", ...DELIVERY_FIELDS.map(key => row[key])]);

/** Replay every step and hash, including after a SQL guard has been put back. */
export function deliveriesOf(db: Database.Database): Delivery[] {
  const rows = db.prepare<[], Delivery>("SELECT * FROM deliveries ORDER BY sequence").all(), last = new Map<number, Delivery>();
  const verified = new Map(db.prepare<[], { sequence: number; taken_id: number }>("SELECT sequence, taken_id FROM executions WHERE state = 'verified'").all().map(row => [row.sequence, row.taken_id]));
  let previous: Delivery | undefined;
  for (const row of rows) {
    const old = last.get(row.execution), packed = [row.recipient, row.ad_sha256, row.package_sha256, row.package_bytes];
    if (Object.keys(row).length !== DELIVERY_FIELDS.length + 1 || row.sequence !== (previous?.sequence ?? 0) + 1 || row.sequence > 100_000 ||
        row.previous_sha256 !== (previous?.sha256 ?? null) || row.sha256 !== deliveryDigest(row) || verified.get(row.execution) !== row.taken_id ||
        !Number.isSafeInteger(row.at_ms) || row.at_ms < 0 || old?.state === "withdrawn" ||
        (row.state === "packed" ? row.reason !== null || row.rest_sha256 !== null || !/^o[0-9]{4}:[0-9a-f]{64}$/.test(row.recipient ?? "") ||
          !digest(row.ad_sha256) || !digest(row.package_sha256) || !Number.isSafeInteger(row.package_bytes) || row.package_bytes! < 1 || row.package_bytes! > PACKAGE_BYTES ||
          (old !== undefined && (old.recipient !== row.recipient || old.ad_sha256 !== row.ad_sha256)) :
          row.state !== "withdrawn" || !WITHDRAW_REASONS.includes(row.reason as never) || !digest(row.rest_sha256) || packed.some(value => value !== null))) throw new Error("Invalid delivery history.");
    last.set(row.execution, row); previous = row;
  }
  return rows;
}
