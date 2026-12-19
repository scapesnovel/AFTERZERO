import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase, inferenceGetSessionCosts } from "../../state/database.js";
import { createSignedInference } from "../../inference/signed-runtime.js";
import { createWorkerInferenceBridge } from "../../agent/worker-inference-bridge.js";
import { createTestConfig } from "../mocks.js";
import type { AutomatonDatabase, ConwayConfig } from "../../types.js";

const messages = [{ role: "user" as const, content: "fixture prompt" }];
const request = { messages, tier: "normal" as const, taskType: "agent_turn" as const, sessionId: "simulated" };
const network = vi.fn<typeof fetch>();
let home: string;
let file: string;
let db: AutomatonDatabase;
let profile: ConwayConfig;
function entry(id: string, priority: number) {
  return { id, priority, baseUrl: `https://${id}.invalid/v1`, apiKeyEnvVar: `AFTERZERO_PROVIDER_${id.toUpperCase()}_API_KEY`,
    enabled: true, maxRequestsPerMinute: 20, maxTokensPerMinute: 50000, maxRequestsPerDay: 3,
    models: [{ id: "selected", tier: "fast", costPerInputToken: 1, costPerOutputToken: 4, maxOutputTokens: 200 }] };
}
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "signed-runtime-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:11434");
  vi.stubEnv("AFTERZERO_PROVIDER_FIRST_API_KEY", "test-first");
  vi.stubEnv("AFTERZERO_PROVIDER_SECOND_API_KEY", "test-second");
  vi.stubEnv("OPENAI_BASE_URL", undefined);
  vi.stubEnv("OPENAI_API_KEY", undefined);
  vi.stubEnv("CONWAY_API_KEY", undefined);
  vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  file = path.join(home, ".afterzero", "inference-providers.json");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ providers: [entry("first", 1), entry("second", 2)] }));
  profile = { ...createTestConfig({ inferenceModel: "selected", conwayApiKey: "test-proxy", openaiApiKey: "test-direct",
    anthropicApiKey: "test-native" }), backend: "conway", walletEnabled: true };
  db = createDatabase(":memory:");
  vi.stubGlobal("fetch", network.mockReset().mockImplementation(async () => Response.json({
    choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  })));
});
afterEach(() => {
  db.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("shared signed inference without an installation", () => {
  it("routes agent, planner and worker through one snapshot and persists cooldown and usage", async () => {
    const { router, shared, inference, discoveryUrl } = createSignedInference(profile, db.raw);
    expect(discoveryUrl).toBeUndefined();
    const worker = createWorkerInferenceBridge(shared);
    network.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "180" } }));
    const result = await router.route(request, inference.chat);
    expect(result).toMatchObject({ provider: "second", model: "selected", content: "ok" });
    expect(inferenceGetSessionCosts(db.raw, request.sessionId)).toMatchObject([{ provider: "second", model: "selected" }]);
    const saved = fs.readFileSync(file);
    fs.writeFileSync(file, "{");
    await shared.chat({ tier: "fast", messages });
    await worker.chat({ tier: "fast", messages });
    fs.writeFileSync(file, saved);
    const restarted = createSignedInference(profile, db.raw);
    await expect(restarted.inference.chat(messages)).rejects.toThrow(/All providers/);
    expect(network.mock.calls.map(([url]) => new URL(String(url)).hostname)).toEqual([
      "first.invalid", "second.invalid", "second.invalid", "second.invalid",
    ]);
    const state = db.getKV("inference_quota:v1:second")!;
    expect(JSON.parse(state)).toMatchObject({ dailyRequests: 3, dailyTokens: 15 });
    expect(state).not.toMatch(/fixture prompt|test-second/);
    for (const name of ["OPENAI_BASE_URL", "OPENAI_API_KEY", "CONWAY_API_KEY", "ANTHROPIC_API_KEY"]) {
      expect(process.env[name]).toBeUndefined();
    }
  });

  it("never falls back to profile defaults when the list is empty or unreadable", async () => {
    fs.writeFileSync(file, JSON.stringify({ providers: [] }));
    const { shared, router, inference, discoveryUrl } = createSignedInference(profile, db.raw);
    expect(discoveryUrl).toBeUndefined();
    expect((await router.route(request, inference.chat)).model).toBe("none");
    await expect(inference.chat(messages)).rejects.toThrow(/No providers/);
    await expect(shared.chat({ tier: "fast", messages })).rejects.toThrow(/No providers/);
    fs.writeFileSync(file, "[");
    expect(() => createSignedInference(profile, db.raw)).toThrow(/Invalid inference/);
    expect(network).not.toHaveBeenCalled();
  });

  it("retains signed compatibility when the list is absent", async () => {
    fs.unlinkSync(file);
    const { inference, shared, discoveryUrl } = createSignedInference({ ...profile, inferenceModel: "gpt-5.2" }, db.raw);
    expect(discoveryUrl).toBe("http://127.0.0.1:11434");
    expect((await inference.chat(messages)).providerId).toBe("openai");
    await shared.chat({ tier: "fast", messages });
    expect(JSON.parse(db.getKV("inference_quota:v1:openai")!)).toMatchObject({ dailyRequests: 2 });
  });
});
