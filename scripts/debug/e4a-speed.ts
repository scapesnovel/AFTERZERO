/**
 * Purpose: how long the paid-request record (E4a, 26.12.2026) takes at its limit of 10,000 requests: receiving them, one
 * check, one read, the list, a backup and a restore. Pretend requests in a temporary folder that is removed again.
 * Run: node --import tsx scripts/debug/e4a-speed.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkRequest, listRequests, readRequest, receiveRequest } from "../../src/economy/work/store.js";
import { getOrCreateLocalIdentity } from "../../src/identity/local.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../../src/state/checkpoint-db.js";
import { createDatabase } from "../../src/state/database.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "e4a-speed-")), file = path.join(home, "state.db"), copy = path.join(home, "copy.db");
const digest = (n: number) => n.toString(16).padStart(64, "0");
const observed = new Date().toISOString().slice(0, 16) + "Z";
async function timed<T>(what: string, work: () => T | Promise<T>): Promise<T> {
  const start = performance.now(), result = await work();
  console.log(`${what}: ${Math.round(performance.now() - start)} ms`);
  return result;
}
try {
  const state = createDatabase(file), db = state.raw;
  getOrCreateLocalIdentity(state);
  await timed("receive 10,000", () => {
    for (let n = 1; n <= 10_000; n++) receiveRequest(db, {
      kind: "synthetic", source: "o0001", sourceRefSha256: digest(n), evidence: "terms", termsSha256: digest(n), observed,
      skill: "cleanup", scope: "match", taskSha256: digest(n), inputSha256: null, rights: "clear", ai: "allowed", access: "ready",
      due: "open", minutes: 10, maxMinutes: 10, grossCents: 1000, feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0,
      payout: "verified", upfrontCents: 0, balanceCents: 0,
    });
  });
  await timed("check one", () => checkRequest(db, "r010000", 1));
  await timed("read one", () => readRequest(db, "r010000"));
  await timed("list all", () => listRequests(db));
  const owner = await timed("backup", () => checkpointDatabase(file, copy, { backend: "local" }));
  await timed("restore", () => prepareRecoveredDatabase(copy, owner));
  state.close();
} finally { fs.rmSync(home, { recursive: true, force: true }); }
