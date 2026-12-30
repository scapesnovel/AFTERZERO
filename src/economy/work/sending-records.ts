/** What became of each package on its way to its customer, as closed data only (E4f). No network, path, file or text. */
import type Database from "better-sqlite3";
import { WITHDRAW_REASONS } from "./delivery-records.js";
import { digest } from "./execution-records.js";
import { sha256 } from "./store.js";

/** What can be known about a sending, each with its reasons. `sending`: it may have left this machine, and nobody has said yet what became of it.
 * `absent`: nothing left (`not_sent`), or the service has nothing (`not_there`). `other_package`: it has another one under our key, from before
 * a restore. The customer's answer and the payment come after `delivered`, in any order. Neither answer is money. */
const REASONS = { sending: [null], absent: ["not_sent", "not_there"], delivered: [null, "other_package"], refused: [null], accepted: [null], rejected: [null], paid: [null] } as const;
export type SendingState = keyof typeof REASONS;
/** So many packages of one result may have left this machine, and so many tries may there be in all. Then no other follows. */
export const MAX_LEFT = 3, MAX_TRIES = 20;

export interface Sending {
  sequence: number; taken_id: number;
  /** The verified execution whose package it is. One request has one, for good. */
  execution: number;
  state: SendingState; reason: typeof REASONS[SendingState][number];
  /** The way back: our code for the source and the digest of its own number for the request. */
  recipient: string;
  package_sha256: string; package_bytes: number;
  /** The word of the service: its receipt, its refusal or its customer's answer. */
  receipt_sha256: string | null;
  /** Who is to pay and how much, as the receipt named it before any money moved. Of a payment: who paid, and the sum that was agreed. */
  payer: string | null; cents: number | null;
  /** The one transfer that paid: its transaction and its place among the logs there. */
  payment: string | null;
  at_ms: number; previous_sha256: string | null; sha256: string;
}
/** What may be noted after a sending has begun. */
export type Outcome =
  | { readonly state: "absent"; readonly reason: "not_sent" | "not_there" }
  | { readonly state: "delivered"; readonly receipt_sha256: string; readonly reason?: "other_package"; readonly payer?: string; readonly cents?: number }
  | { readonly state: "refused" | "accepted" | "rejected"; readonly receipt_sha256: string }
  | { readonly state: "paid"; readonly payer: string; readonly cents: number; readonly payment: string };
/** One step from either log of the registry, as codes only: what the model's view may hold of it. No customer, address, key, amount or digest of a package. */
export interface DeliveryEvent {
  readonly log: "deliveries" | "sendings"; readonly log_sequence: number; readonly execution_sequence: number; readonly taken_id: number; readonly ref: string;
  readonly state: "packed" | "withdrawn" | SendingState; readonly reason: string | null; readonly at_ms: number;
}
export const deliveryEvent = ({ log, state, reason }: Pick<DeliveryEvent, "log" | "state" | "reason">): boolean =>
  log === "sendings" ? Object.hasOwn(REASONS, state) && (REASONS[state as SendingState] as readonly unknown[]).includes(reason) :
    log === "deliveries" && (state === "packed" ? reason === null : state === "withdrawn" && WITHDRAW_REASONS.includes(reason as never));
export const SENDING_FIELDS = ["sequence", "taken_id", "execution", "state", "reason", "recipient", "package_sha256", "package_bytes", "receipt_sha256",
  "payer", "cents", "payment", "at_ms", "previous_sha256"] as const;
export const sendingDigest = (row: Omit<Sending, "sha256">) => sha256(["work-sending-1", ...SENDING_FIELDS.map(key => row[key])]);

/** How far one result has come. Before its first sending nothing of it is there. */
interface Way { state: "absent" | "sending" | "delivered" | "refused"; tries: number; left: number; payer: string | null; answered: boolean; paid: boolean }
function mayFollow({ state, at_ms, payer, cents }: Sending, way: Way, job: { netCents: number; dueMs: number | null }): boolean {
  switch (state) {
    case "sending": return way.state === "absent" && way.tries < MAX_TRIES && way.left < MAX_LEFT && (job.dueMs === null || at_ms < job.dueMs);
    case "absent": return way.state === "sending";
    case "delivered": case "refused": return way.state === "sending" || (way.state === "absent" && way.tries > 0);
    case "accepted": case "rejected": return way.state === "delivered" && !way.answered;
    case "paid": return way.state === "delivered" && !way.paid && payer === way.payer && cents === job.netCents;
    default: return false;
  }
}
/** Replay every step and hash against the jobs, the packages and what was deleted, including after a SQL guard has been put back. */
export function sendingsOf(db: Database.Database): Sending[] {
  const rows = db.prepare<[], Sending>("SELECT * FROM sendings ORDER BY sequence").all();
  const jobs = new Map(db.prepare<[], { execution: number; taken_id: number; netCents: number; dueMs: number | null; request: string | null }>(`SELECT executions.sequence AS execution,
    taken.id AS taken_id, netCents, dueMs, (SELECT request FROM seen WHERE basis = basisSha256) AS request FROM executions JOIN taken ON taken.id = taken_id WHERE executions.state = 'verified'`)
    .all().map(job => [job.execution, job]));
  const packed = new Map<number, { package_sha256: string | null; package_bytes: number | null }>(), gone = new Map<number, string | null>();
  for (const { execution, state, reason, ...made } of db.prepare<[], { execution: number; state: string; reason: string | null; package_sha256: string | null; package_bytes: number | null }>(
    "SELECT execution, state, reason, package_sha256, package_bytes FROM deliveries ORDER BY sequence").all()) if (state === "packed") packed.set(execution, made); else gone.set(execution, reason);
  const ways = new Map<number, Way>(), sender = new Map<string, number>(), payments = new Set<string>();
  const wrong = (): never => { throw new Error("Invalid sending history."); };
  let previous: Sending | undefined;
  for (const row of rows) {
    const job = jobs.get(row.execution) ?? wrong(), made = packed.get(row.execution), way = ways.get(row.execution) ?? { state: "absent", tries: 0, left: 0, payer: null, answered: false, paid: false };
    const { state, reason, recipient, receipt_sha256, payer, cents, payment } = row, said = ["delivered", "refused", "accepted", "rejected"].includes(state);
    if (Object.keys(row).length !== SENDING_FIELDS.length + 1 || row.sequence !== (previous?.sequence ?? 0) + 1 || row.sequence > 100_000 ||
        row.previous_sha256 !== (previous?.sha256 ?? null) || row.sha256 !== sendingDigest(row) || row.taken_id !== job.taken_id || !Number.isSafeInteger(row.at_ms) || row.at_ms < 0 ||
        recipient !== job.request || !/^o[0-9]{4}:[0-9a-f]{64}$/.test(recipient) || (sender.get(recipient) ?? row.execution) !== row.execution ||
        row.package_sha256 !== made?.package_sha256 || row.package_bytes !== made.package_bytes ||
        !Object.hasOwn(REASONS, state) || !(REASONS[state] as readonly unknown[]).includes(reason) || (said ? !digest(receipt_sha256) : receipt_sha256 !== null) ||
        (payer === null) !== (cents === null) || (payer !== null ? state !== "delivered" && state !== "paid" : state === "paid") ||
        (payer !== null && (!/^0x[0-9a-f]{40}$/.test(payer) || !Number.isSafeInteger(cents) || cents! < 1 || cents! > 999_999_999)) ||
        (state === "paid" ? !/^0x[0-9a-f]{64}:(0|[1-9][0-9]{0,8})$/.test(payment ?? "") || payments.has(payment!) : payment !== null) || !mayFollow(row, way, job)) wrong();
    if (state === "sending") { way.tries++; way.left++; }
    if (reason === "not_sent") way.left--;
    if (state === "accepted" || state === "rejected") way.answered = true; else if (state === "paid") { way.paid = true; payments.add(payment!); } else { way.state = state; way.payer = payer; }
    ways.set(row.execution, way); sender.set(recipient, row.execution); previous = row;
  }
  // A result that arrived or was refused is not kept here, and one that is said to have gone for such a reason has a sending that says so too.
  for (const [execution, { state }] of ways) if ((state === "delivered" || state === "refused") && !gone.has(execution)) wrong();
  for (const [execution, reason] of gone) {
    const way = ways.get(execution), other = sender.get(jobs.get(execution)?.request ?? "");
    if ((reason === "delivered" || reason === "refused") && way?.state !== reason) wrong();
    if (reason === "not_received" && !(way && (way.left >= MAX_LEFT || way.tries >= MAX_TRIES))) wrong();
    if (reason === "duplicate" && (other === undefined || other === execution)) wrong();
  }
  return rows;
}
