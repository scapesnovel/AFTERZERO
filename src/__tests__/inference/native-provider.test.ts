import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderRegistry } from "../../inference/provider-registry.js";
import { UnifiedInferenceClient } from "../../inference/inference-client.js";

const request = { modelId: "fixture", messages: [{ role: "user" as const, content: "ping" }], maxTokens: 40 };
const native = { id: "anthropic", models: [{ id: "fixture", tier: "fast" }], enabled: true,
  maxRequestsPerMinute: 5, maxTokensPerMinute: 1000 };
const backup = { ...native, id: "backup", baseUrl: "https://backup.invalid/v1", apiKeyEnvVar: "AFTERZERO_PROVIDER_BACKUP_API_KEY" };
const network = vi.fn<typeof fetch>();
let dir: string;
function client(providers: unknown[]) {
  const file = path.join(dir, "inference-providers.json");
  fs.writeFileSync(file, JSON.stringify({ providers }));
  return new UnifiedInferenceClient(ProviderRegistry.fromConfig(file));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "native-provider-"));
  vi.stubEnv("ANTHROPIC_API_KEY", "native-fixture");
  vi.stubEnv("AFTERZERO_PROVIDER_BACKUP_API_KEY", "backup-fixture");
  vi.stubGlobal("fetch", network.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("native provider through the unified client", () => {
  it("meters the native payload, carries tool IDs and shares the daily cap with tiers", async () => {
    network.mockResolvedValueOnce(Response.json({
      id: "reply", stop_reason: "tool_use", content: [{ type: "tool_use", id: "two", name: "read", input: {} }],
      usage: { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 6 },
    }));
    const shared = client([{ ...native, maxRequestsPerDay: 1 }]);
    const result = await shared.chatModel({ ...request, messages: [
      { role: "system", content: "rules" }, { role: "tool", tool_call_id: "one", content: "value" },
    ] });
    const [url, init] = network.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init).toMatchObject({ redirect: "error", headers: { "x-api-key": "native-fixture" } });
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    expect(JSON.parse(String(init?.body))).toMatchObject({ system: "rules", max_tokens: 40,
      messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "one" }] }] });
    expect(result).toMatchObject({ toolCalls: [{ id: "two" }], usage: { totalTokens: 10 },
      metadata: { providerId: "anthropic", finishReason: "tool_calls", responseId: "reply" } });
    await expect(shared.chat({ tier: "fast", messages: request.messages })).rejects.toThrow(/All providers/);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("moves once from a native 429 to a compatible provider with its own credential", async () => {
    const shared = client([native, backup]);
    network.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "120" } }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }));
    expect((await shared.chatModel(request)).metadata).toMatchObject({ providerId: "backup", failedProviders: ["anthropic"] });
    expect(network).toHaveBeenCalledTimes(2);
    const [url, init] = network.mock.calls[1];
    expect(String(url)).toBe("https://backup.invalid/v1/chat/completions");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer backup-fixture");
    expect(headers.has("x-api-key")).toBe(false);
    await expect(shared.chatDirect({ ...request, providerId: "anthropic" })).rejects.toThrow(/capacity/);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("never switches on an authentication failure or exposes its body", async () => {
    network.mockResolvedValueOnce(new Response("not for logs", { status: 401 }));
    await expect(client([native, backup]).chatModel(request)).rejects.toThrow(/^Inference provider returned HTTP 401$/);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("rejects repointing, unsupported modes, absent credentials and over-quota payloads", async () => {
    expect(() => client([{ ...native, baseUrl: backup.baseUrl }])).toThrow(/Invalid inference/);
    await expect(client([native]).chatModel({ ...request, stream: true })).rejects.toThrow(/All providers/);
    await expect(client([{ ...native, maxTokensPerMinute: 45 }]).chatModel(request)).rejects.toThrow(/All providers/);
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(client([native]).chatModel(request)).rejects.toThrow(/No providers/);
    expect(network).not.toHaveBeenCalled();
  });
});
