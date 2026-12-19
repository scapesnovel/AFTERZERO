import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderRegistry } from "../../inference/provider-registry.js";
import { UnifiedInferenceClient } from "../../inference/inference-client.js";

const profile = { apiUrl: "https://conway.invalid/", apiKey: "proxy-fixture" };
const direct = { ...profile, openaiApiKey: "direct-fixture", anthropicApiKey: "native-fixture",
  ollamaBaseUrl: "http://127.0.0.1:11434" };
const request = { messages: [{ role: "user" as const, content: "hello" }], maxTokens: 20, modelId: "gpt-5.2" };
const network = vi.fn<typeof fetch>();
let dir: string;
let file: string;
function configure(providers: unknown[]) {
  fs.writeFileSync(file, JSON.stringify({ providers }));
  return ProviderRegistry.fromSigned(direct, file);
}
function sent(i = 0) {
  const [url, init] = network.mock.calls[i];
  return { url: String(url), auth: new Headers(init?.headers).get("authorization"),
    body: JSON.parse(String(init?.body)), redirect: init?.redirect };
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "signed-registry-"));
  file = path.join(dir, "inference-providers.json");
  vi.stubEnv("OPENAI_BASE_URL", "https://unrelated.invalid/v1");
  vi.stubEnv("OPENAI_API_KEY", "unrelated-fixture");
  vi.stubEnv("CONWAY_API_KEY", "ambient-fixture");
  vi.stubGlobal("fetch", network.mockReset().mockImplementation(async () =>
    Response.json({ choices: [{ message: { content: "ok" } }] })));
});
afterEach(() => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("signed provider selection", () => {
  it("sends raw Conway auth and ignores unrelated ambient keys and URLs", async () => {
    const registry = ProviderRegistry.fromSigned(profile, file);
    const client = new UnifiedInferenceClient(registry);
    await client.chatModel(request);
    await client.chat({ ...request, tier: "fast" });
    expect(sent()).toMatchObject({ url: "https://conway.invalid/v1/chat/completions", auth: "proxy-fixture",
      redirect: "error", body: { model: "gpt-5.2", max_completion_tokens: 20 } });
    expect(sent().body).not.toHaveProperty("max_tokens");
    expect(sent(1)).toMatchObject({ auth: "proxy-fixture", body: { model: "gpt-4.1-mini" } });
    expect(JSON.stringify([registry, registry.resolveNamed(request.modelId)])).not.toContain("-fixture");
    expect(process.env.OPENAI_API_KEY).toBe("unrelated-fixture");
    expect(process.env.CONWAY_API_KEY).toBe("ambient-fixture");
  });

  it("preserves direct named access and does not turn the proxy into an implicit fallback", async () => {
    const registry = ProviderRegistry.fromSigned(direct, file);
    expect(registry.discoveryUrl).toBe(direct.ollamaBaseUrl);
    network.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(new UnifiedInferenceClient(registry).chatModel(request)).rejects.toThrow(/All providers/);
    expect(network).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({ url: "https://api.openai.com/v1/chat/completions", auth: "Bearer direct-fixture" });
    expect(registry.resolveNamed("claude-example").map(r => r.provider.id)).toEqual(["anthropic"]);
  });

  it("consults the live model provider for named and pinned calls", async () => {
    let hint = "openai";
    const registry = ProviderRegistry.fromSigned({ ...direct, getModelProvider: () => hint }, file);
    hint = "ollama";
    const client = new UnifiedInferenceClient(registry);
    await client.chatDirect({ ...request, providerId: "ollama" });
    expect(sent()).toMatchObject({ url: `${direct.ollamaBaseUrl}/v1/chat/completions`, auth: "Bearer ollama",
      body: { model: "gpt-5.2", max_tokens: 20 } });
    await expect(client.chatDirect({ ...request, providerId: "conway" })).rejects.toThrow();
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("honors a supplied list including an empty one and disables discovery", async () => {
    for (const providers of [[], [{ id: "openai" }], [{ id: "conway", enabled: false }]]) {
      const registry = configure(providers);
      expect(registry.discoveryUrl).toBeUndefined();
      await expect(new UnifiedInferenceClient(registry).chatModel(request)).rejects.toThrow(/No providers/);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it("uses only explicit replicas, with independent credentials and limits", async () => {
    vi.stubEnv("AFTERZERO_PROVIDER_ALPHA_API_KEY", "alpha-fixture");
    const models = [{ id: "chosen", tier: "fast", maxOutputTokens: 11, parameterStyle: "max_completion_tokens" }];
    const registry = configure([
      { id: "conway", priority: 1, maxRequestsPerDay: 1, models },
      { id: "alpha", priority: 2, baseUrl: "https://alpha.invalid/v1", apiKeyEnvVar: "AFTERZERO_PROVIDER_ALPHA_API_KEY",
        enabled: true, maxRequestsPerMinute: 4, maxTokensPerMinute: 10000, models },
    ]);
    const shared = new UnifiedInferenceClient(registry);
    await shared.chat({ ...request, tier: "fast" });
    const result = await shared.chatModel({ ...request, modelId: "chosen" });
    expect(result.metadata).toMatchObject({ providerId: "alpha", failedProviders: ["conway"] });
    expect(sent()).toMatchObject({ auth: "proxy-fixture", body: { model: "chosen", max_completion_tokens: 11 } });
    expect(sent(1)).toMatchObject({ url: "https://alpha.invalid/v1/chat/completions", auth: "Bearer alpha-fixture" });
    expect(JSON.stringify(registry)).not.toContain("fixture");
  });

  it("never repoints a signed credential or silently uses a malformed list", () => {
    for (const id of ["conway", "openai", "anthropic", "ollama"]) {
      expect(() => configure([{ id, models: [{ id: "x", tier: "fast" }], baseUrl: "https://wrong.invalid" }])).toThrow();
    }
    fs.writeFileSync(file, "{");
    expect(() => ProviderRegistry.fromSigned(direct, file)).toThrow(/Invalid inference/);
  });
});
