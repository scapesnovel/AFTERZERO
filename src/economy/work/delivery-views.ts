/** What became of finished work, as codes in the agent's database (E4f.4). No source, registry, file or network edge: the private program writes it, the model reads it. */
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../../identity/local.js";
import { requireWorkDeliverySchema } from "../../state/database.js";
import { checkCommands, currentWorkEpoch } from "./commands.js";
import { digest } from "./execution-records.js";
import { deliveryEvent, type DeliveryEvent } from "./sending-records.js";
import { sha256 } from "./store.js";

export interface DeliveryViewRow extends DeliveryEvent {
  readonly sequence: number; readonly owner: string; readonly epoch: string; readonly store_sha256: string; readonly generation: number;
  readonly previous_sha256: string | null; readonly digest: string;
}
const EVENT = ["log", "log_sequence", "execution_sequence", "taken_id", "ref", "state", "reason", "at_ms"] as const;
const FIELDS = ["sequence", "owner", "epoch", "store_sha256", "generation", ...EVENT, "previous_sha256"] as const;
const viewDigest = (row: Omit<DeliveryViewRow, "digest">) => sha256(["work-delivery-view-1", ...FIELDS.map(key => row[key])]);

/** Every row against its digest, the row before it and its place in the log it came from. */
export function checkDeliveryViews(db: Database.Database): DeliveryViewRow[] {
  requireWorkDeliverySchema(db); checkCommands(db);
  const owner = readLocalIdentity({ raw: db })?.id, epochs = new Set(db.prepare<[], string>("SELECT epoch FROM work_epochs").pluck().all());
  const rows = db.prepare<[], DeliveryViewRow>("SELECT * FROM work_delivery_views ORDER BY sequence").all(), last = new Map<string, number>(), jobs = new Map<string, string>();
  let previous: DeliveryViewRow | undefined;
  for (const row of rows) {
    const from = `${row.epoch}:${row.store_sha256}`, log = `${from}:${row.log}`, result = `${from}:${row.execution_sequence}`, job = `${row.taken_id}:${row.ref}`;
    if (Object.keys(row).length !== FIELDS.length + 1 || row.sequence !== (previous?.sequence ?? 0) + 1 || row.previous_sha256 !== (previous?.digest ?? null) ||
        row.digest !== viewDigest(row) || row.owner !== owner || !epochs.has(row.epoch) || !digest(row.store_sha256) || !deliveryEvent(row) ||
        row.log_sequence <= (last.get(log) ?? 0) || (jobs.get(result) ?? job) !== job) throw new Error("Invalid delivery metadata.");
    last.set(log, row.log_sequence); jobs.set(result, job); previous = row;
  }
  return rows;
}
/** Both logs as one, in the order in which things happened. Each keeps its own order, also where the clock was set back. */
function inTime(events: readonly DeliveryEvent[]): DeliveryEvent[] {
  const [ours, sent] = (["deliveries", "sendings"] as const).map(log => events.filter(event => event.log === log)), made: DeliveryEvent[] = [];
  let i = 0, j = 0;
  while (i < ours.length || j < sent.length) made.push(j >= sent.length || (i < ours.length && ours[i].at_ms <= sent[j].at_ms) ? ours[i++] : sent[j++]);
  return made;
}
/** Adds what is new. The same history again changes nothing, and one that says something else about a step that is already here is refused. */
export function publishDeliveryBatch(db: Database.Database, head: { readonly store: string; readonly generation: number }, events: readonly DeliveryEvent[]): void {
  db.transaction(() => {
    const rows = checkDeliveryViews(db), owner = readLocalIdentity({ raw: db })?.id, epoch = currentWorkEpoch(db);
    if (!owner || !epoch) throw new Error("Missing local identity or epoch.");
    const known = new Map(rows.filter(row => row.epoch === epoch && row.store_sha256 === head.store).map(row => [`${row.log}:${row.log_sequence}`, row]));
    const insert = db.prepare(`INSERT INTO work_delivery_views (${[...FIELDS, "digest"].join(",")}) VALUES (${[...FIELDS, "digest"].map(key => "@" + key).join(",")})`);
    let before = rows.at(-1);
    for (const event of inTime(events)) {
      const old = known.get(`${event.log}:${event.log_sequence}`);
      if (old) { if (EVENT.some(key => old[key] !== event[key])) throw new Error("Conflicting delivery metadata."); continue; }
      const row = { ...event, sequence: (before?.sequence ?? 0) + 1, owner, epoch, store_sha256: head.store, generation: head.generation, previous_sha256: before?.digest ?? null };
      before = { ...row, digest: viewDigest(row) }; insert.run(before);
    }
  }).immediate();
}
/** Where each finished result stands now, once each. The first six counts make up the total. `accepted`, `rejected` and `paid` say what came after a delivery and are counted besides it; none of them is income.
 * A sending that nobody has settled stays `sending`, also when its result is no longer kept here: `withdrawn` says why it is not. */
export function deliveryView(db: Database.Database, limit = 10_000) {
  const owner = readLocalIdentity({ raw: db })?.id;
  if (!owner) throw new Error("Missing local identity.");
  const epoch = currentWorkEpoch(db), counts = { packed: 0, withdrawn: 0, sending: 0, absent: 0, delivered: 0, refused: 0, accepted: 0, rejected: 0, paid: 0 };
  const ways = new Map<string, { ref: string; execution: number; sent: DeliveryViewRow | null; withdrawn: string | null; answer: "accepted" | "rejected" | null; paid: boolean; sequence: number; atMs: number }>();
  for (const row of checkDeliveryViews(db)) {
    if (row.epoch !== epoch) continue;
    const key = `${row.store_sha256}:${row.execution_sequence}`, way = ways.get(key) ?? { ref: row.ref, execution: row.execution_sequence, sent: null, withdrawn: null, answer: null, paid: false, sequence: 0, atMs: 0 };
    if (row.state === "withdrawn") way.withdrawn = row.reason; else if (row.state === "accepted" || row.state === "rejected") way.answer = row.state; else if (row.state === "paid") way.paid = true; else if (row.log === "sendings") way.sent = row;
    way.sequence = row.sequence; way.atMs = row.at_ms; ways.set(key, way);
  }
  const newest = [...ways.values()].sort((a, b) => b.sequence - a.sequence).map(({ sent, sequence: _, ...way }) => {
    const over = way.withdrawn !== null && (!sent || sent.state === "absent"), state = over ? "withdrawn" : (sent?.state ?? "packed") as keyof typeof counts;
    counts[state]++; if (way.answer) counts[way.answer]++; if (way.paid) counts.paid++;
    return { ...way, state, reason: over ? way.withdrawn : sent?.reason ?? null };
  });
  const total = newest.length; newest.splice(50);
  const result = { kind: "synthetic-only", delivery: "historical_unconfirmed", total, counts, newest, omitted: total - newest.length };
  while (JSON.stringify(result).length > limit && newest.length) { newest.pop(); result.omitted++; }
  return result;
}
