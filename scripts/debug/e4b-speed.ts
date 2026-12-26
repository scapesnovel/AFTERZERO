/**
 * Purpose: measure one 500-request read with 10,000 requests and 98,000 valid log rows already stored.
 * Run: node --import tsx scripts/debug/e4b-speed.ts
 * Pretend loopback source only; temporary state is always removed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "../../src/state/database.js";
import { getOrCreateLocalIdentity } from "../../src/identity/local.js";
import { readSource } from "../../src/economy/work/find.js";
import { factsFor, placeSha256, rulesSha256 } from "../../src/economy/work/rules.js";
import { receiveRequest, sha256, listRequests } from "../../src/economy/work/store.js";
import { checkReads } from "../../src/economy/work/reads.js";
import { pretendSource, listed, order } from "../../src/__tests__/work-source-server.js";
import { rulesFor } from "../../src/__tests__/work-rules-fixture.js";

const home = mkdtempSync(join(tmpdir(), "e4b-speed-")), actualNow = Date.now;
let now = Date.parse("2026-12-26T10:20Z");
Date.now = () => now;
async function timed<T>(label: string, run: () => T | Promise<T>): Promise<T> {
  const before = performance.now(), result = await run();
  console.log(`${label}: ${Math.round(performance.now() - before)} ms`); return result;
}
const state = createDatabase(join(home, "state.db"));
const source = await pretendSource(cursor => {
  const page = cursor === null ? 0 : Number(cursor); now += 1_000;
  return { requests: Array.from({ length: 50 }, (_, i) => listed(String(page * 50 + i), { input: String(page * 50 + i) })),
    next: page === 9 ? null : String(page + 1) };
});
try {
  const owner = getOrCreateLocalIdentity(state), db = state.raw, rules = rulesFor(source.origin);
  await timed("seed 10,000 requests", () => {
    for (let n = 0; n < 10_000; n++) {
      const found = factsFor(rules, { id: String(n), request: order({ input: String(n) }) }, now);
      receiveRequest(db, found.facts);
    }
  });
  await timed("seed 98,000 log rows", () => {
    let before: string | null = null;
    const insert = db.prepare(`INSERT INTO work_reads VALUES (${Array.from({ length: 21 }, () => "?").join(",")})`);
    db.transaction(() => {
      for (let n = 1; n <= 98_000; n++) {
        const at = now - (49_001 - Math.floor((n - 1) / 2)) * 900_000;
        const values = [n, owner.id, n % 2 ? "started" : "ended", rules.source, placeSha256(rules), rulesSha256(rules),
          n % 2 ? null : n - 1, null, at, at + 900_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        const digest = sha256(["work-read-1", before, ...values]);
        insert.run(...values, digest); before = digest;
      }
    })();
    checkReads(db);
  });
  const report = await timed("read 500 at capacity", () => readSource(db, () => rules));
  if (report.end !== "complete" || report.counts.pages !== 10 || report.counts.unchanged !== 500) throw new Error(JSON.stringify(report));
  console.log(JSON.stringify(report));
  await timed("list 10,000 after read", () => listRequests(db));
} finally { await source.close(); state.close(); Date.now = actualNow; rmSync(home, { recursive: true, force: true }); }
