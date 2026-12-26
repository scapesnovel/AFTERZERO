/** Real processes, explicit IPC barriers and real SIGKILL, never timer-based races. */
import { fork, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { postEntry } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { createDatabase } from "../state/database.js";
import { checkRequest, readRequest, receiveRequest, reviseRequest } from "../economy/work/store.js";
import type { WorkFacts } from "../economy/work/request.js";

let root: string, file: string;
const children = new Set<ChildProcess>();
const digest = (n: number) => n.toString(16).padStart(64, "0");
function facts(n = 1): WorkFacts {
  return { kind: "synthetic", source: "o0001", sourceRefSha256: digest(n), evidence: "funded",
    termsSha256: digest(n + 100), observed: new Date(Date.now() - 60_000).toISOString().slice(0, 16) + "Z",
    skill: "report", scope: "match", taskSha256: digest(n + 200), inputSha256: null, rights: "clear",
    ai: "allowed", access: "ready", due: "open", minutes: 20, maxMinutes: 90, grossCents: 301,
    feeBps: 1500, feesCents: 4, minimumCents: 0, delayMinutes: 0, payout: "verified", upfrontCents: 0, balanceCents: 0 };
}
type Result = { type: "result"; ok: boolean; created?: boolean; ref?: string; step?: number; error?: string };
function child(operation: "receive" | "revise" | "check", input: WorkFacts, ref = "r000001", step = 1,
  killAt?: "before" | "after") {
  const marker = path.join(root, `marker-${children.size}.json`);
  const process = fork(fileURLToPath(new URL("./work-child.ts", import.meta.url)), [], {
    execArgv: ["--import", "tsx"], silent: true,
    env: { ...globalThis.process.env, AFTERZERO_WORK_CHILD: JSON.stringify({ file, operation, facts: input, ref, step, killAt, marker }) },
  });
  children.add(process);
  let output = "";
  process.stderr?.on("data", chunk => { output += String(chunk); });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve =>
    process.once("exit", (code, signal) => resolve({ code, signal })));
  const ready = new Promise<void>((resolve, reject) => {
    process.on("message", (message: { type?: string }) => { if (message.type === "ready") resolve(); });
    process.once("error", reject);
    process.once("exit", () => reject(new Error(`Child exited before ready: ${output}`)));
  });
  const result = new Promise<Result | undefined>(resolve => {
    process.on("message", (message: Result) => { if (message.type === "result") resolve(message); });
    process.once("exit", () => resolve(undefined));
  });
  return { process, ready, result, closed, marker };
}
function audit() {
  const state = createDatabase(file);
  try {
    const { asOfMs: _clock, ...books } = financialReport(state.raw);
    return { identity: readLocalIdentity(state), books,
    entries: state.raw.prepare("SELECT * FROM ledger_entries").all(),
    requests: state.raw.prepare("SELECT * FROM work_requests ORDER BY ref, revision").all(),
    events: state.raw.prepare("SELECT * FROM work_events ORDER BY ref, sequence").all() }; }
  finally { state.close(); }
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "work-process-"));
  file = path.join(root, "state.db");
  const state = createDatabase(file);
  try {
    getOrCreateLocalIdentity(state);
    postEntry(state.raw, { entityId: "parent", kind: "capital", reference: "work-fixture", amountCents: 1234 });
  } finally { state.close(); }
});
afterEach(async () => {
  await Promise.all([...children].map(process => new Promise<void>(resolve => {
    if (process.exitCode !== null || process.signalCode !== null) return resolve();
    process.once("exit", () => resolve()); process.kill("SIGKILL");
  })));
  children.clear(); fs.rmSync(root, { recursive: true, force: true });
});

it.each(["receive", "check"] as const)("releases two real processes together for the same %s, six times", async operation => {
  const original = audit();
  for (let n = 1; n <= 6; n++) {
    const input = facts(n);
    let ref = `r${String(n).padStart(6, "0")}`;
    if (operation === "check") {
      const state = createDatabase(file);
      try { ref = receiveRequest(state.raw, input).ref; } finally { state.close(); }
    }
    const before = audit(), a = child(operation, input, ref), b = child(operation, input, ref);
    await Promise.all([a.ready, b.ready]);
    a.process.send("go"); b.process.send("go");
    const results = await Promise.all([a.result, b.result]);
    expect(await Promise.all([a.closed, b.closed])).toEqual([{ code: 0, signal: null }, { code: 0, signal: null }]);
    expect(results.every(result => result !== undefined)).toBe(true);
    if (operation === "receive") {
      expect(results.map(result => result?.created).sort()).toEqual([false, true]);
      expect(results.map(result => result?.ref)).toEqual([ref, ref]);
    } else {
      expect(results.filter(result => result?.ok)).toHaveLength(1);
      expect(results.find(result => !result?.ok)?.error).toMatch(/Another step came first/);
    }
    const after = audit();
    expect(after.requests).toHaveLength(before.requests.length + (operation === "receive" ? 1 : 0));
    expect(after.events).toHaveLength(before.events.length + 1);
    expect(after.requests.slice(0, before.requests.length)).toEqual(before.requests);
    expect(after.events.slice(0, before.events.length)).toEqual(before.events);
    expect(after.identity).toEqual(original.identity); expect(after.books).toEqual(original.books);
    expect(after.entries).toEqual(original.entries);
  }
}, 30_000);

for (const operation of ["receive", "revise", "check"] as const) {
  it.each(["before", "after"] as const)(`recovers ${operation} after SIGKILL %s the commit and retries without duplication`, async killAt => {
    const input = facts();
    if (operation !== "receive") {
      const state = createDatabase(file);
      try { receiveRequest(state.raw, input); } finally { state.close(); }
    }
    const revised = { ...input, inputSha256: digest(900) }, before = audit();
    const process = child(operation, operation === "revise" ? revised : input, "r000001", 1, killAt);
    await process.ready; process.process.send("go");
    expect(await process.closed).toEqual({ code: null, signal: "SIGKILL" });
    expect(await process.result).toBeUndefined();
    const expectedRequests = before.requests.length + (operation === "check" ? 0 : 1);
    const expectedEvents = before.events.length + 1;
    expect(JSON.parse(fs.readFileSync(process.marker, "utf8"))).toEqual({
      phase: killAt, inTransaction: killAt === "before", requests: expectedRequests, events: expectedEvents,
    });
    const reopened = audit();
    expect(reopened.requests).toHaveLength(killAt === "before" ? before.requests.length : expectedRequests);
    expect(reopened.events).toHaveLength(killAt === "before" ? before.events.length : expectedEvents);
    if (killAt === "before") expect(reopened).toEqual(before);
    const state = createDatabase(file);
    try {
      if (operation === "receive") expect(receiveRequest(state.raw, input).created).toBe(killAt === "before");
      else if (operation === "revise") expect(reviseRequest(state.raw, "r000001", 1, revised).created).toBe(killAt === "before");
      else {
        if (killAt === "after") expect(() => checkRequest(state.raw, "r000001", 1)).toThrow(/Another step came first/);
        const current = readRequest(state.raw, "r000001");
        expect(checkRequest(state.raw, current.ref, current.step).state).toBe("ready");
      }
    } finally { state.close(); }
    const retried = audit();
    expect(retried.requests).toHaveLength(expectedRequests); expect(retried.events).toHaveLength(expectedEvents);
    expect(retried.identity).toEqual(before.identity); expect(retried.books).toEqual(before.books);
    expect(retried.entries).toEqual(before.entries);
    if (killAt === "after") expect(retried).toEqual(reopened);
  });
}
