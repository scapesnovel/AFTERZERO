/** Historical metadata in the agent DB. No source/registry/runner/payload edge. */
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../../identity/local.js";
import { requireWorkExecutionSchema } from "../../state/database.js";
import { checkCommands, currentWorkEpoch } from "./commands.js";
import { digest, executionState, type Execution } from "./execution-records.js";
import { sha256 } from "./store.js";

export interface ExecutionView {
  sequence: number; owner: string; epoch: string; store_sha256: string; generation: number;
  execution_sequence: number; taken_id: number; ref: string; revision: number; basis_sha256: string;
  capability_sha256: string; input_sha256: string; state: Execution["state"]; reason: Execution["reason"];
  result_sha256: string | null; at_ms: number; previous_sha256: string | null; digest: string;
}
const FIELDS = ["sequence", "owner", "epoch", "store_sha256", "generation", "execution_sequence", "taken_id", "ref", "revision",
  "basis_sha256", "capability_sha256", "input_sha256", "state", "reason", "result_sha256", "at_ms", "previous_sha256"] as const;
const viewDigest = (row: Omit<ExecutionView, "digest">) => sha256(["work-execution-view-1", ...FIELDS.map(key => row[key])]);
export function checkExecutionViews(db: Database.Database): ExecutionView[] {
  requireWorkExecutionSchema(db); checkCommands(db);
  const owner = readLocalIdentity({ raw: db })?.id, epochs = new Set(db.prepare<[], string>("SELECT epoch FROM work_epochs").pluck().all());
  const rows = db.prepare<[], ExecutionView>("SELECT * FROM work_execution_views ORDER BY sequence").all();
  let previous: ExecutionView | undefined;
  for (const row of rows) {
    if (Object.keys(row).length !== FIELDS.length + 1 || row.sequence !== (previous?.sequence ?? 0) + 1 ||
        row.previous_sha256 !== (previous?.digest ?? null) || row.digest !== viewDigest(row) ||
        row.owner !== owner || !epochs.has(row.epoch) ||
        ![row.store_sha256, row.basis_sha256, row.capability_sha256, row.input_sha256].every(digest) ||
        !executionState(row.state, row.reason, row.result_sha256)) throw new Error("Invalid execution metadata.");
    previous = row;
  }
  return rows;
}
/** Caller holds the same installation/epoch snapshot used to check the protected result. */
export function publishExecutionBatch(db: Database.Database, head: { store: string; generation: number },
  entries: readonly { ref: string; execution: Execution }[]): void {
  db.transaction(() => {
    const rows = checkExecutionViews(db), owner = readLocalIdentity({ raw: db })?.id, epoch = currentWorkEpoch(db);
    const key = (row: Pick<ExecutionView, "owner" | "epoch" | "store_sha256" | "execution_sequence">) =>
      `${row.owner}:${row.epoch}:${row.store_sha256}:${row.execution_sequence}`;
    const known = new Map(rows.map(row => [key(row), row]));
    let before = rows.at(-1);
    const insert = db.prepare(`INSERT INTO work_execution_views (${[...FIELDS, "digest"].join(",")})
      VALUES (${[...FIELDS, "digest"].map(key => "@" + key).join(",")})`);
    for (const { ref, execution } of entries) {
      if (execution.owner !== owner || execution.epoch !== epoch) throw new Error("Changed execution binding.");
      const fields = { owner: execution.owner, epoch: execution.epoch, store_sha256: head.store,
        execution_sequence: execution.sequence, taken_id: execution.taken_id, ref, revision: execution.revision,
        basis_sha256: execution.basis_sha256, capability_sha256: execution.capability_sha256, input_sha256: execution.input_sha256,
        state: execution.state, reason: execution.reason, result_sha256: execution.result_sha256, at_ms: execution.at_ms };
      const old = known.get(key(fields));
      if (old) {
        if ((Object.keys(fields) as (keyof typeof fields)[]).some(key => old[key] !== fields[key])) throw new Error("Conflicting execution metadata.");
        continue;
      }
      const row = { ...fields, sequence: (before?.sequence ?? 0) + 1, generation: head.generation, previous_sha256: before?.digest ?? null };
      before = { ...row, digest: viewDigest(row) };
      insert.run(before); known.set(key(before), before);
    }
  }).immediate();
}
export function publishExecution(db: Database.Database, head: { store: string; generation: number }, ref: string, execution: Execution): void {
  publishExecutionBatch(db, head, [{ ref, execution }]);
}
export function executionView(db: Database.Database, limit = 10_000) {
  const owner = readLocalIdentity({ raw: db })?.id;
  if (!owner) throw new Error("Missing local identity.");
  const epoch = currentWorkEpoch(db), rows = checkExecutionViews(db).filter(row => row.owner === owner && row.epoch === epoch);
  const latest = [...new Map(rows.map(row => [`${row.store_sha256}:${row.taken_id}`, row])).values()];
  const counts = { running: 0, verified: 0, failed: 0, interrupted: 0 };
  latest.forEach(row => counts[row.state]++);
  const newest = latest.sort((a, b) => b.sequence - a.sequence).slice(0, 50);
  const result = { kind: "synthetic-only", execution: "historical_unconfirmed", total: latest.length, counts, newest, omitted: latest.length - newest.length };
  while (JSON.stringify(result).length > limit && newest.length) { newest.pop(); result.omitted++; }
  return result;
}
