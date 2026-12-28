import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalCycle } from "../agent/local-cycle.js";
import { getConfigPath, loadRuntimeConfig, resolvePath, saveNewLocalConfig } from "../config.js";
import { LOCAL_HEARTBEAT } from "../heartbeat/local.js";
import { postEntry } from "../ledger/ledger.js";
import { readLocalSurvival } from "../survival/local.js";
import { createDatabase, getHeartbeatTask, getPolicyDecisions, getUnconsumedWakeEvents, updateHeartbeatSchedule } from "../state/database.js";
import type { AutomatonDatabase, ChatMessage, InferenceToolDefinition, LocalConfig } from "../types.js";

let server: http.Server;
let requests: { model: string; messages: ChatMessage[]; tools: InferenceToolDefinition[] }[];
let config: LocalConfig;
let home: string;
let db: AutomatonDatabase;
let respond: (res: http.ServerResponse) => void;

function complete(res: http.ServerResponse, content: string | null, ...calls: { name: string; args?: object }[]) {
  res.end(JSON.stringify({
    usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
    choices: [{ message: {
      role: "assistant", content,
      tool_calls: calls.map(({ name, args }, i) => ({
        type: "function", id: `call-${i}`, function: { name, arguments: JSON.stringify(args ?? {}) },
      })),
    } }],
  }));
}

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-cycle-"));
  vi.stubEnv("HOME", home);
  for (const key of ["CONWAY_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OLLAMA_BASE_URL", "SOCIAL_RELAY_URL"]) {
    vi.stubEnv(key, "unused-fixture");
  }
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("No external transport")));
  requests = [];
  respond = (res) => complete(res, "A proposal, not an action.");
  server = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part: string) => { body += part; });
    req.on("end", () => { requests.push(JSON.parse(body)); respond(res); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected a fixture port");
  config = {
    ...saveNewLocalConfig(), inferenceModel: "local-test", ollamaBaseUrl: `http://127.0.0.1:${addr.port}`,
    creatorMessage: "Make a plan on paper.",
  };
  fs.writeFileSync(getConfigPath(), JSON.stringify(config));
  db = createDatabase(resolvePath(config.dbPath));
});

afterEach(async () => {
  const attempts = vi.mocked(fetch).mock.calls.length;
  const files = fs.readdirSync(path.join(home, ".afterzero"));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (db.raw.open) db.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
  expect(attempts).toBe(0);
  expect(files).not.toContain("config.json");
  expect(files).not.toContain("wallet.json");
});

it.each(["inferenceModel", "ollamaBaseUrl"])("waits and keeps a heartbeat without %s", async (field) => {
  const cycle = createLocalCycle({ ...config, [field]: undefined }, db);
  expect(await cycle.runOnce()).toEqual({ status: "waiting" });
  expect(readLocalSurvival(db, cycle.identity.id)?.reason).toBe("no_model");
  expect(getHeartbeatTask(db.raw, LOCAL_HEARTBEAT)?.runCount).toBe(1);
  expect(db.getTurnCount()).toBe(0);
  expect(requests).toHaveLength(0);
});

it("persists a real turn and supplies only local context and tools", async () => {
  db.setKV("last_known_balance", "old-balance");
  db.setIdentity("address", "old-signer");
  db.insertTurn({
    id: "legacy", timestamp: new Date(0).toISOString(), state: "running", thinking: "unrelated-signed-history",
    toolCalls: [], tokenUsage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, costCents: 12,
  });
  const cycle = createLocalCycle(config, db);
  const result = await cycle.runOnce();
  if (result.status !== "recorded") throw new Error("Expected a turn");
  expect(db.getTurnById(result.turn.id)).toEqual(result.turn);
  expect(result.turn).toMatchObject({ costCents: 0, tokenUsage: { totalTokens: 60 }, thinking: "A proposal, not an action." });
  expect(requests).toHaveLength(1);
  expect(requests[0].tools.map((t) => t.function.name)).toEqual(["save_local_note", "list_local_notes", "read_books", "read_wallet", "propose_entry", "propose_payment", "read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery"]);
  const payload = JSON.stringify(requests[0]);
  expect(payload).toContain("Make a plan on paper.");
  expect(payload).toContain("Never harm");
  expect(payload).not.toMatch(/unrelated-signed-history|old-signer|old-balance|unused-fixture|root access|buy credits/i);
  expect(db.getIdentity("address")).toBe("old-signer");
  expect(db.getKV("last_known_balance")).toBe("old-balance");
});

it("recovers local notes, tool-only history and identity after restart", async () => {
  respond = (res) => complete(res, null, { name: "save_local_note", args: { content: "work item" } });
  const first = createLocalCycle(config, db);
  const result = await first.runOnce();
  if (result.status !== "recorded") throw new Error("Missing turn");
  expect(db.getToolCallsForTurn(result.turn.id)).toEqual(result.turn.toolCalls);
  db.close();
  const reloaded = loadRuntimeConfig();
  if (reloaded?.backend !== "local") throw new Error("Missing profile");
  db = createDatabase(resolvePath(reloaded.dbPath));
  const next = createLocalCycle(reloaded, db);
  expect(next.identity).toEqual(first.identity);
  respond = (res) => complete(res, "Notes", { name: "list_local_notes" });
  const resumed = await next.runOnce();
  if (resumed.status !== "recorded") throw new Error("Missing second turn");
  expect(JSON.parse(resumed.turn.toolCalls[0].result)).toEqual(["work item"]);
  expect(requests[1].messages.some((m) => m.role === "tool" && m.content === "Saved local note.")).toBe(true);
  expect(db.getTurnCount()).toBe(2);
});

it("does not delegate to a worker or run a rejected action", async () => {
  respond = (res) => complete(res, null,
    { name: "save_local_note", args: { content: "" } }, { name: "exec" }, { name: "create_goal" },
    { name: "spawn_child" }, { name: "topup_credits" }, { name: "transfer_credits" });
  const result = await createLocalCycle(config, db).runOnce();
  if (result.status !== "recorded") throw new Error("Missing tool results");
  expect(result.turn.toolCalls[0].error).toContain("Policy denied");
  expect(result.turn.toolCalls.slice(1).every((tc) => tc.error?.includes("Unknown tool"))).toBe(true);
  expect(getPolicyDecisions(db.raw, { decision: "deny" })).toHaveLength(1);
  expect(db.getChildren()).toEqual([]);
});

it("does not advise host execution on repeated note reads", async () => {
  respond = (res) => complete(res, "Check", { name: "list_local_notes" });
  const cycle = createLocalCycle(config, db);
  for (let i = 0; i < 4; i++) await cycle.runOnce();
  expect(JSON.stringify(requests[3])).not.toContain("create files");
});

it("does not record a fake turn or fall back after a transport failure", async () => {
  respond = (res) => res.writeHead(503).end();
  const cycle = createLocalCycle(config, db);
  await expect(cycle.runOnce()).rejects.toThrow(/503/);
  expect(readLocalSurvival(db, cycle.identity.id)?.reason).toBe("capacity_unconfirmed");
  expect(db.getTurnCount()).toBe(0);
  expect(requests).toHaveLength(1);
  expect(db.getKV("local_last_heartbeat")).toBeTruthy();
});

it("rejects overlap, cancels cleanly and accepts another tick", async () => {
  const controller = new AbortController();
  respond = () => controller.abort();
  const cycle = createLocalCycle(config, db);
  const first = cycle.runOnce(controller.signal);
  expect(await cycle.runOnce()).toEqual({ status: "busy" });
  await expect(first).rejects.toThrow(/abort/i);
  expect(readLocalSurvival(db, cycle.identity.id)).toBeUndefined();
  expect(db.getTurnCount()).toBe(0);
  respond = (res) => complete(res, "Back");
  expect((await cycle.runOnce()).status).toBe("recorded");
});

it("rolls back the note and decision if storing the turn fails", async () => {
  respond = (res) => complete(res, null, { name: "save_local_note", args: { content: "test" } });
  db.raw.exec("CREATE TRIGGER fail_turn BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;");
  const cycle = createLocalCycle(config, db);
  await expect(cycle.runOnce()).rejects.toThrow(/fixture failure/);
  expect(readLocalSurvival(db, cycle.identity.id)).toBeUndefined();
  expect(db.getTurnCount()).toBe(0);
  expect(getPolicyDecisions(db.raw, {})).toHaveLength(0);
  expect(db.raw.prepare("SELECT * FROM working_memory").all()).toEqual([]);
  expect(db.raw.inTransaction).toBe(false);
});

it("finds the last local turn even after twenty unrelated turns", async () => {
  const cycle = createLocalCycle(config, db);
  const first = await cycle.runOnce();
  if (first.status !== "recorded") throw new Error("Expected the fixture reply");
  for (let i = 0; i < 20; i++) {
    db.insertTurn({
      ...first.turn, id: `signed-${i}`, timestamp: new Date(Date.now() + i + 1).toISOString(),
      thinking: "not local", input: "signed input",
    });
  }
  await cycle.runOnce();
  const history = JSON.stringify(requests[1].messages);
  expect(history).toContain(first.turn.thinking);
  expect(history).not.toContain("not local");
  expect(history).not.toContain("signed input");
});

const start = Date.UTC(2026, 6, 1);

it("bootstraps across hours at zero cash without signed distress, spending or funding prompts", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  db.setKV("last_known_balance", "signed-only");
  db.setKV("zero_credits_since", "signed-time");
  const cycle = createLocalCycle(config, db);
  for (let i = 0; i < 4; i++) {
    vi.setSystemTime(start + i * 3_600_000);
    expect((await cycle.runOnce()).status).toBe("recorded");
    expect(readLocalSurvival(db, cycle.identity.id)).toMatchObject({ tier: "bootstrap", reason: "zero_available" });
  }
  expect(getHeartbeatTask(db.raw, LOCAL_HEARTBEAT)?.runCount).toBe(4);
  expect(db.getTurnCount()).toBe(4);
  expect(getUnconsumedWakeEvents(db.raw)).toEqual([]);
  expect(db.getKV("zero_credits_since")).toBe("signed-time");
  for (const key of ["last_distress", "last_auto_topup_attempt", "last_inline_topup_attempt", "current_tier"]) {
    expect(db.getKV(key)).toBeUndefined();
  }
  expect(JSON.stringify(requests)).not.toMatch(/signed-only|zero_available|buy credits|need funding|distress/i);
  expect(db.raw.prepare("SELECT count(*) AS n FROM ledger_entries").get()).toEqual({ n: 0 });
});

it("requires an enabled successful heartbeat, even on a quick restart", async () => {
  const cycle = createLocalCycle(config, db);
  expect((await cycle.runOnce()).status).toBe("recorded");
  updateHeartbeatSchedule(db.raw, LOCAL_HEARTBEAT, { enabled: 0 });
  const next = createLocalCycle(config, db);
  expect(await next.runOnce()).toEqual({ status: "paused", reason: "service_unavailable" });
  expect(readLocalSurvival(db, next.identity.id)?.tier).toBe("waiting");
  expect(requests).toHaveLength(1);
  updateHeartbeatSchedule(db.raw, LOCAL_HEARTBEAT, { enabled: 1 });
  expect((await next.runOnce()).status).toBe("recorded");
});

it("keeps ticking without probing through a 429 window, including after restart", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  respond = (res) => res.writeHead(429, { "Retry-After": "180" }).end("private failure");
  const first = createLocalCycle(config, db);
  const limited = { status: "paused", reason: "rate_limited" };
  expect(await first.runOnce()).toEqual(limited);
  expect(readLocalSurvival(db, first.identity.id)).toMatchObject({ tier: "waiting", retryAtMs: start + 180_000 });
  db.close();
  db = createDatabase(resolvePath(config.dbPath));
  respond = (res) => complete(res, "Recovered.");
  vi.setSystemTime(start + 60_000);
  expect(await createLocalCycle({ ...config, inferenceModel: undefined }, db).runOnce()).toEqual(limited);
  const next = createLocalCycle(config, db);
  vi.setSystemTime(start + 179_999);
  expect(await next.runOnce()).toEqual(limited);
  expect(getHeartbeatTask(db.raw, LOCAL_HEARTBEAT)?.runCount).toBe(3);
  expect(requests).toHaveLength(1);
  expect(db.getTurnCount()).toBe(0);
  vi.setSystemTime(start + 180_000);
  expect((await next.runOnce()).status).toBe("recorded");
  expect(requests).toHaveLength(2);
  expect(readLocalSurvival(db, next.identity.id)).toEqual({ tier: "bootstrap", reason: "zero_available", observedAtMs: start + 180_000 });
});

it("paces constrained turns while checking liveness, without handing the model the books", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  postEntry(db.raw, { kind: "capital", entityId: "parent", amountCents: 54321, reference: "private-opening" });
  const cycle = createLocalCycle(config, db);
  expect((await cycle.runOnce()).status).toBe("recorded");
  vi.setSystemTime(start + 60_000);
  expect(await cycle.runOnce()).toEqual({ status: "paused", reason: "conserve" });
  expect(getHeartbeatTask(db.raw, LOCAL_HEARTBEAT)?.runCount).toBe(2);
  expect(requests).toHaveLength(1);
  postEntry(db.raw, { kind: "expense", category: "operations", entityId: "parent", amountCents: 90, reference: "bill" });
  vi.setSystemTime(start + 120_000);
  expect((await cycle.runOnce()).status).toBe("recorded");
  expect(readLocalSurvival(db, cycle.identity.id)?.tier).toBe("normal");
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests)).not.toMatch(/54321|private-opening|no_recorded_burn|week_covered|ledger|financial_report/);
});
