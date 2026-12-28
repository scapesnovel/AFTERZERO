import http from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requiresApproval } from "../approvals/policy-rule.js";
import { createLocalTools } from "../agent/local-tools.js";
import { createLocalCycle } from "../agent/local-cycle.js";
import { saveNewLocalConfig } from "../config.js";
import { createDatabase, getPolicyDecisions } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { receiveRequest, checkRequest } from "../economy/work/store.js";
import { nothingKnown } from "../economy/work/request.js";
import { WORK_NAMES, WORK_UNAVAILABLE } from "../economy/work/views.js";
import type { InferenceToolCall, LocalConfig } from "../types.js";

let db: ReturnType<typeof createDatabase>, home: string;
const call = (name: string, args: unknown = {}): InferenceToolCall => ({
  id: name, type: "function", function: { name, arguments: JSON.stringify(args) },
});
const calls = () => WORK_NAMES.map(name => call(name, name === "find_work" ? { source: "o0001" } : name === "assess_work" ? { ref: "r000001" } : {}));
const untouched = () => db.raw.prepare<[], string>(`SELECT name FROM sqlite_schema WHERE type='table' AND
  (name LIKE 'work_%' OR name LIKE 'ledger_%' OR name LIKE 'wallet_%' OR name = 'identity') ORDER BY name`).pluck().all()
  .map(name => [name, db.raw.prepare(`SELECT * FROM "${name}"`).all()]);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "local-work-")); vi.stubEnv("HOME", home);
  db = createDatabase(":memory:"); getOrCreateLocalIdentity(db);
  const received = receiveRequest(db.raw, nothingKnown("o0001", "a".repeat(64)));
  checkRequest(db.raw, received.ref, received.step);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No external transport"); }));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  db.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true });
});

it("allows all six bounded tools through policy without changing work, books, identity or wallet", async () => {
  const before = untouched(), tools = createLocalTools(db, getOrCreateLocalIdentity(db));
  const results = await tools.run(calls());
  expect(results).toHaveLength(6); expect(results.every(row => !row.error && row.result.length > 0)).toBe(true);
  expect(getPolicyDecisions(db.raw, { decision: "allow" })).toHaveLength(6);
  expect(untouched()).toEqual(before);
  for (const definition of tools.definitions.slice(6)) expect(definition.function.parameters).toMatchObject({ additionalProperties: false });
});

it.each(WORK_NAMES)("denies hostile %s arguments before execution, and redacts them", async name => {
  const tools = createLocalTools(db, getOrCreateLocalIdentity(db)), before = untouched();
  for (const args of [
    { path: "private-advertisement", source: "o0001" }, { ref: "../wallet" }, { source: "https://advertisement.invalid" },
    { ref: "r000001", revision: 1 }, { source: 1 }, { ref: ["r000001"] }, { __proto__: null, extra: "advertisement" },
  ]) {
    const [result] = await tools.run([call(name, args)]);
    expect(result.error).toContain("Policy denied: LOCAL_WORK_ARGUMENTS");
    expect(result.arguments).toEqual({}); expect(result.result).toBe("");
  }
  expect(untouched()).toEqual(before);
  expect(JSON.stringify(getPolicyDecisions(db.raw, {}))).not.toContain("advertisement");
});

it("returns the fixed damage text at the actual tool boundary without echoing hostile records", async () => {
  db.raw.exec("DROP TRIGGER work_request_no_update; UPDATE work_requests SET skill='advertisement'");
  const tools = createLocalTools(db, getOrCreateLocalIdentity(db)), before = untouched();
  const results = await tools.run(calls().slice(0, 4));
  for (const result of results) {
    expect(result.error).toBe(WORK_UNAVAILABLE); expect(result.result).toBe(""); expect(result.arguments).toEqual({});
  }
  expect(JSON.stringify(results)).not.toContain("advertisement"); expect(untouched()).toEqual(before);
});

it("runs all six inside a real local model turn and persists results but changes no work record", async () => {
  const seen: unknown[] = [];
  const server = http.createServer((request, response) => {
    let body = ""; request.on("data", chunk => { body += String(chunk); });
    request.on("end", () => {
      seen.push(JSON.parse(body));
      response.end(JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        choices: [{ message: { role: "assistant", content: "Local records only.", tool_calls: calls() } }] }));
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Expected port");
    const config: LocalConfig = { ...saveNewLocalConfig(), inferenceModel: "work-fixture", ollamaBaseUrl: `http://127.0.0.1:${address.port}` };
    const before = untouched(), cycle = createLocalCycle(config, db);
    const result = await cycle.runOnce();
    expect(result.status).toBe("recorded"); if (result.status !== "recorded") throw new Error("Expected turn");
    expect(result.turn.toolCalls.map(row => row.name)).toEqual([...WORK_NAMES]);
    expect(result.turn.toolCalls.every(row => !row.error)).toBe(true);
    expect(db.getTurnById(result.turn.id)).toEqual(result.turn);
    expect(untouched()).toEqual(before);
    expect(seen).toHaveLength(1);
    const serialized = JSON.stringify([seen, result.turn.toolCalls]);
    expect(serialized).not.toMatch(/advertisement|sourceRefSha256.*http|private-limits|private-registry/);
    expect(JSON.parse(result.turn.toolCalls[2].result)).toMatchObject({ state: "held", ready: false, facts: { evidence: "unknown" } });
    expect(JSON.parse(result.turn.toolCalls[4].result)).toEqual({ kind: "synthetic-only", execution: "historical_unconfirmed", total: 0, counts: { running: 0, verified: 0, failed: 0, interrupted: 0 }, newest: [], omitted: 0 });
  } finally {
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
  }
});

it("exempts these state-only names locally but never from signed approval", () => {
  for (const name of WORK_NAMES) {
    expect(requiresApproval(name, true)).toBe(false);
    expect(requiresApproval(name, false)).toBe(true);
  }
  expect(requiresApproval("unknown_work_tool", true)).toBe(true);
});
