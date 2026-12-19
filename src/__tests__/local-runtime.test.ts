import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runLocal } from "../agent/local-runtime.js";
import { LOCAL_WAIT_HINT } from "../agent/local-cycle.js";
import * as inference from "../backends/local-inference.js";
import { LocalRateLimitError } from "../backends/local-inference.js";
import { resolvePath, saveNewLocalConfig } from "../config.js";
import { StructuredLogger } from "../observability/logger.js";
import { createDatabase, getLocalActivity } from "../state/database.js";
import type { AutomatonDatabase, InferenceResponse, LocalConfig } from "../types.js";

vi.mock("node:timers/promises", async (original) => {
  const timers = await original<typeof import("node:timers/promises")>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});

let home: string;
let config: LocalConfig;
let db: AutomatonDatabase;
let controller: AbortController;
let messages: string[];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-local-run-"));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
  controller = new AbortController();
  messages = [];
  StructuredLogger.setSink((entry) => messages.push(entry.message));
  config = saveNewLocalConfig();
  db = createDatabase(resolvePath(config.dbPath));
  db.setAgentState("dead");
  db.setIdentity("address", "signed-fixture");
  db.setKV("sleep_until", "old-time");
});

afterEach(() => {
  controller.abort();
  const requests = vi.mocked(fetch).mock.calls.length;
  db.close();
  StructuredLogger.resetSink();
  vi.mocked(delay).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("ticks without a model, interrupts a real wait and reuses identity on restart", async () => {
  const run = runLocal(config, controller.signal);
  await vi.waitFor(() => expect(delay).toHaveBeenCalledWith(60_000, undefined, { signal: controller.signal }));
  const first = getLocalActivity(db);
  expect(first).toMatchObject({ state: "waiting", count: 0, heartbeat: expect.any(String), id: expect.any(String) });
  expect(messages).toContain(LOCAL_WAIT_HINT);
  controller.abort();
  await run;
  expect(getLocalActivity(db).state).toBe("stopped");
  expect(vi.mocked(delay)).toHaveBeenCalledTimes(1);

  controller = new AbortController();
  vi.mocked(delay).mockImplementationOnce(async () => controller.abort());
  await runLocal(config, controller.signal);
  expect(getLocalActivity(db)).toMatchObject({ id: first.id, state: "stopped", count: 0 });
  expect(db.getAgentState()).toBe("dead");
  expect(db.getIdentity("address")).toBe("signed-fixture");
  expect(db.getKV("sleep_until")).toBe("old-time");
  expect(fs.readdirSync(path.dirname(resolvePath(config.dbPath)))).not.toContain("wallet.json");
});

it("delays after failure and success without leaking an error or creating a failed turn", async () => {
  const response: InferenceResponse = {
    id: "test", model: "fixture", message: { role: "assistant", content: "a local suggestion" },
    finishReason: "stop", usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  };
  const chat = vi.fn().mockRejectedValueOnce(new Error("private-fixture")).mockResolvedValueOnce(response);
  vi.spyOn(inference, "createLocalInference").mockReturnValue({ model: "fixture", chat });
  const seen: string[] = [];
  vi.mocked(delay).mockImplementation(async () => {
    seen.push(getLocalActivity(db).state);
    if (seen.length === 2) controller.abort();
  });
  await runLocal(config, controller.signal);
  expect(seen).toEqual(["retrying", "running"]);
  expect(vi.mocked(delay).mock.calls.map(([ms]) => ms)).toEqual([60_000, 60_000]);
  expect(chat).toHaveBeenCalledTimes(2);
  expect(messages.join(" ")).toContain("Retrying");
  expect(messages.join(" ")).not.toContain("private-fixture");
  expect(getLocalActivity(db)).toMatchObject({ state: "stopped", count: 1 });
});

it("cancels in-flight work before closing, with no extra wait or retry", async () => {
  const chat = vi.fn<inference.LocalInference["chat"]>((_messages, _tools, signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    }));
  vi.spyOn(inference, "createLocalInference").mockReturnValue({ model: "fixture", chat });
  const run = runLocal(config, controller.signal);
  await vi.waitFor(() => expect(chat).toHaveBeenCalledOnce());
  expect(chat.mock.calls[0][2]).toBe(controller.signal);
  expect(delay).not.toHaveBeenCalled();
  controller.abort();
  await run;
  expect(getLocalActivity(db)).toMatchObject({ count: 0, state: "stopped" });
  expect(messages.join(" ")).not.toContain("Retrying");
  expect(delay).not.toHaveBeenCalled();
});

it("keeps rate-limited ticks cancellable with a single notice and no fake turns", async () => {
  const chat = vi.fn().mockRejectedValue(new LocalRateLimitError("300"));
  vi.spyOn(inference, "createLocalInference").mockReturnValue({ model: "fixture", chat });
  const seen: string[] = [];
  vi.mocked(delay).mockImplementation(async () => {
    seen.push(getLocalActivity(db).state);
    if (seen.length === 3) controller.abort();
  });
  await runLocal(config, controller.signal);
  expect(chat).toHaveBeenCalledOnce();
  expect(seen).toEqual(["waiting", "waiting", "waiting"]);
  expect(messages.filter((m) => m.includes("rate limited"))).toHaveLength(1);
  expect(messages).not.toContain(LOCAL_WAIT_HINT);
  expect(getLocalActivity(db)).toMatchObject({ count: 0, state: "stopped" });
});

it("does not initialize an already cancelled run", async () => {
  controller.abort();
  await runLocal(config, controller.signal);
  expect(getLocalActivity(db).id).toBeUndefined();
  expect(delay).not.toHaveBeenCalled();
});

it("refuses broken boot configuration instead of retrying forever", async () => {
  await expect(runLocal({ ...config, inferenceModel: "fixture", ollamaBaseUrl: "https://example.invalid" }, controller.signal))
    .rejects.toThrow(/loopback/);
  expect(getLocalActivity(db)).toMatchObject({ id: undefined, state: "not started" });
  expect(delay).not.toHaveBeenCalled();
});
