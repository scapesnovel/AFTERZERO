/** Test-only process and crash hooks. No product code knows about these boundaries. */
import fs from "node:fs";
import { createDatabase } from "../state/database.js";
import { checkRequest, receiveRequest, reviseRequest } from "../economy/work/store.js";
import type { WorkFacts } from "../economy/work/request.js";

const settings = JSON.parse(process.env.AFTERZERO_WORK_CHILD ?? "{}") as {
  file: string; operation: "receive" | "revise" | "check"; facts: WorkFacts;
  ref: string; step: number; killAt?: "before" | "after"; marker: string;
};
const state = createDatabase(settings.file), db = state.raw;
function kill(phase: "before" | "after"): void {
  fs.writeFileSync(settings.marker, JSON.stringify({
    phase, inTransaction: db.inTransaction,
    requests: db.prepare("SELECT count(*) FROM work_requests").pluck().get(),
    events: db.prepare("SELECT count(*) FROM work_events").pluck().get(),
  }));
  process.kill(process.pid, "SIGKILL");
}
if (settings.killAt === "before") {
  // The real transaction callback has finished its writes, but SQLite has not committed.
  const transaction = db.transaction.bind(db);
  db.transaction = ((work: (...args: unknown[]) => unknown) => transaction((...args: unknown[]) => {
    const result = work(...args);
    kill("before");
    return result;
  })) as typeof db.transaction;
}
process.once("message", () => {
  try {
    const result = settings.operation === "receive" ? receiveRequest(db, settings.facts)
      : settings.operation === "revise" ? reviseRequest(db, settings.ref, settings.step, settings.facts)
        : checkRequest(db, settings.ref, settings.step);
    if (settings.killAt === "after") kill("after");
    process.send?.({ type: "result", ok: true, created: "created" in result ? result.created : null,
      ref: result.ref, step: result.step }, () => { state.close(); process.disconnect(); });
  } catch (error) {
    process.send?.({ type: "result", ok: false, error: error instanceof Error ? error.message : String(error) },
      () => { state.close(); process.disconnect(); });
  }
});
process.send?.({ type: "ready" });
