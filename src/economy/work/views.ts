/** The model's E4c views. Only the agent database, in one snapshot (also inside a local turn).
 * No protected config, registry, queue, source, judgement or acceptance enters this graph. */
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../../identity/local.js";
import { requireWorkSchema, requireWorkReadsSchema } from "../../state/database.js";
import { SCHEMA_VERSION } from "../../state/schema.js";
import { financialReport } from "../../ledger/reports.js";
import { MAX_ROWS } from "../discovery.js";
import { EARN_HEADER, EARN_BYTES } from "../earn/register.js";
import { compareWork, MAX_BOX } from "../earn/select.js";
import { earnLine } from "./request.js";
import { recordsIn } from "./store.js";
import { deliveryView } from "./delivery-views.js";
import { executionView } from "./execution-views.js";
import { lastRead } from "./reads.js";

/** Matches the local context's per-result limit; the limit test binds the two.
 * Drop whole rows only, with exact omission counts, never an incomplete JSON prefix. */
export const WORK_VIEW_LIMIT = 10_000;
export const WORK_UNAVAILABLE = "The paid-work records are not available. The operator has to check them.";
export const WORK_NAMES = ["read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery"] as const;
export type WorkName = typeof WORK_NAMES[number];

/** Exact, bounded identifiers only. Extra arguments never gain paths, URLs or authority. */
export function workArguments(name: WorkName, input: unknown): boolean {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const args = input as Record<string, unknown>, keys = Object.keys(args);
  if (name === "find_work") return keys.length === 1 && keys[0] === "source" &&
    typeof args.source === "string" && /^o[0-9]{4}$/.test(args.source);
  if (name === "assess_work") return keys.length === 1 && keys[0] === "ref" &&
    typeof args.ref === "string" && /^r[0-9]{6}$/.test(args.ref);
  return keys.length === 0;
}

/** Everything that fails a record or schema check gives exactly the same text, never a path or stored value. */
export function workView(db: Database.Database, name: WorkName, args: Record<string, unknown>): string {
  if (!workArguments(name, args)) throw new Error("Invalid paid-work arguments.");
  try {
    return db.transaction(() => {
      const owner = readLocalIdentity({ raw: db })?.id;
      if (!owner || db.prepare("SELECT max(version) FROM schema_version").pluck().get() !== SCHEMA_VERSION) throw new Error();
      requireWorkSchema(db); requireWorkReadsSchema(db);
      if (name === "run_work") return JSON.stringify(executionView(db, WORK_VIEW_LIMIT));
      if (name === "prepare_delivery") return JSON.stringify(deliveryView(db, WORK_VIEW_LIMIT));
      const now = Date.now();
      // Check both logs before returning even an empty answer.
      const source = lastRead(db, owner, name === "find_work" ? String(args.source) : null);
      const records = recordsIn(db, owner, now);
      if (name === "find_work") return JSON.stringify(source);
      if (name === "read_work") {
        const counts = { received: 0, ready: 0, held: 0, excluded: 0 };
        for (const record of records) counts[record.state]++;
        const newest = records.sort((a, b) => b.receivedMs - a.receivedMs || b.ref.localeCompare(a.ref)).slice(0, 50)
          .map(({ ref, revision, step, state, reasons, facts, now: current }) => ({
            ref, revision, step, state, reasons, netIfPaidCents: current.netIfPaidCents,
            minutes: facts.minutes, due: facts.due,
          }));
        const result = {
          kind: "synthetic-only", acceptance: "historical_unconfirmed", counts, total: records.length,
          newest, omitted: records.length - newest.length,
        };
        while (JSON.stringify(result).length > WORK_VIEW_LIMIT && newest.length) { newest.pop(); result.omitted++; }
        return JSON.stringify(result);
      }
      if (name === "assess_work") {
        const record = records.find(each => each.ref === args.ref);
        return JSON.stringify(record ? { acceptance: "historical_unconfirmed", ...record } : { status: "unknown_request" });
      }
      // E3 bounds its comparison by rows and bytes; the oldest ready requests enter first.
      const ready = records.filter(record => record.ready);
      let csv = EARN_HEADER, used = 0;
      for (const record of ready.slice(0, MAX_ROWS)) {
        const line = "\n" + earnLine(record.ref, record.facts);
        if (Buffer.byteLength(csv + line) > EARN_BYTES) break;
        csv += line; used++;
      }
      const comparison = used ? compareWork(csv, MAX_BOX, financialReport(db, "parent")) : null;
      const omitted = { register: 0, plan: 0, maximumNetAlternative: 0, skillGaps: 0 };
      const result = {
        advice: true, acceptance: "historical_unconfirmed", minutes: MAX_BOX, compared: used, left: ready.length - used,
        comparison, omitted,
      };
      if (comparison) {
        // All totals and counts are for the full comparison. Each list keeps its original prefix;
        // an omitted row is not a rejected or unselected request.
        const lists: { name: keyof typeof omitted; rows: unknown[] }[] = [
          { name: "register", rows: comparison.register }, { name: "plan", rows: comparison.plan.rows },
          { name: "maximumNetAlternative", rows: comparison.maximumNetAlternative.rows },
          { name: "skillGaps", rows: comparison.skillGaps },
        ];
        // Encode each row's length once. Empty-list metadata plus list lengths gives the
        // exact final JSON size, including commas and changes in the omission counters' digits.
        const measured = lists.map(list => {
          const lengths = list.rows.map(row => JSON.stringify(row).length);
          return { ...list, lengths, size: 2 + lengths.reduce((sum, length) => sum + length, 0) + Math.max(0, lengths.length - 1) };
        });
        const empty = {
          ...result, comparison: {
            ...comparison, register: [], plan: { ...comparison.plan, rows: [] },
            maximumNetAlternative: { ...comparison.maximumNetAlternative, rows: [] }, skillGaps: [],
          },
        };
        let size = JSON.stringify(empty).length + measured.reduce((sum, list) => sum + list.size - 2, 0);
        while (size > WORK_VIEW_LIMIT) {
          // Strict > keeps the same stable list order when two displayed lists have equal size.
          const largest = measured.reduce<typeof measured[number] | undefined>((best, list) =>
            list.rows.length && (!best || list.size > best.size) ? list : best, undefined);
          if (!largest) throw new Error();
          const removed = largest.lengths.pop()! + (largest.rows.length > 1 ? 1 : 0);
          const before = String(omitted[largest.name]).length;
          largest.rows.pop(); omitted[largest.name]++;
          largest.size -= removed;
          size += String(omitted[largest.name]).length - before - removed;
        }
        const text = JSON.stringify(result);
        if (text.length !== size || text.length > WORK_VIEW_LIMIT) throw new Error();
        return text;
      }
      return JSON.stringify(result);
    })();
  } catch { throw new Error(WORK_UNAVAILABLE); }
}
