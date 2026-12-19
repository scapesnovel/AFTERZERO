import { describe, expect, it } from "vitest";
import type { ModelEntry } from "../../types.js";
import { signedTargets } from "../../inference/signed-profile.js";
import { ProviderRegistry } from "../../inference/provider-registry.js";
import { STATIC_MODEL_BASELINE } from "../../inference/types.js";

const profile = { apiUrl: "https://proxy.invalid/", apiKey: "proxy-fixture" };
const direct = { ...profile, openaiApiKey: "direct-fixture", anthropicApiKey: "native-fixture" };
const openai = { ...ProviderRegistry.fromConfig("/missing/signed-profile-test.json").getProviders()[0], enabled: true };

describe("signed provider profile without a provider list", () => {
  it("keeps the tier catalog on Conway without a direct key", () => {
    const targets = signedTargets(profile, openai);
    expect(targets.defaults.map(p => p.id)).toEqual(["conway"]);
    expect(targets.defaults[0]).toMatchObject({ baseUrl: "https://proxy.invalid/v1", models: openai.models });
    expect(targets.named("gpt-5.2")?.providerId).toBe("conway");
    expect(targets.credential("openai")).toBeUndefined();
    expect(JSON.stringify(targets)).not.toContain("proxy-fixture");
  });

  it("keeps credentials separate, with only one default tier route", () => {
    const targets = signedTargets(direct, openai);
    expect(targets.defaults.filter(p => p.models.length).map(p => p.id)).toEqual(["openai"]);
    expect(targets.named("gpt-5.2")?.providerId).toBe("openai");
    expect(targets.named("claude-test")?.providerId).toBe("anthropic");
    expect(targets.named("other")?.providerId).toBe("conway");
    expect(targets.credential("openai")).toBe("direct-fixture");
    expect(targets.credential("anthropic")).toBe("native-fixture");
    expect(JSON.stringify(targets)).not.toContain("-fixture");
  });

  it("uses the current registry row even for a misleading model name", () => {
    const row: ModelEntry = { ...STATIC_MODEL_BASELINE[0], createdAt: "", updatedAt: "", lastSeen: null };
    const targets = signedTargets({ ...direct, ollamaBaseUrl: "http://[::1]:11434/", getModel: () => row }, openai);
    expect(targets.named(row.modelId)).toMatchObject({ providerId: "openai", model: {
      maxOutputTokens: row.maxTokens, parameterStyle: row.parameterStyle, costPerInputToken: row.costPer1kInput / 10,
    } });
    row.provider = "ollama";
    expect(targets.discoveryUrl).toBe("http://[::1]:11434");
    expect(targets.named(row.modelId)?.providerId).toBe("ollama");
    row.provider = "conway";
    expect(targets.named(row.modelId)?.providerId).toBe("conway");
    row.enabled = false;
    expect(targets.named(row.modelId)).toBeUndefined();
  });

  it("does not substitute a hosted target for a missing Ollama endpoint", () => {
    const targets = signedTargets({ ...direct, getModelProvider: () => "ollama" }, openai);
    expect(targets.named("gpt-oss:120b")).toBeUndefined();
    expect(signedTargets({ ...profile, apiKey: "" }, openai).named("other")).toBeUndefined();
  });

  it("refuses credentials in URLs, insecure remote URLs and query parameters", () => {
    for (const apiUrl of ["http://remote.invalid", "https://u:p@remote.invalid", "https://remote.invalid/?private"]) {
      expect(() => signedTargets({ ...profile, apiUrl }, openai)).toThrow(/^Invalid signed inference endpoint$/);
      expect(() => signedTargets({ ...profile, ollamaBaseUrl: apiUrl }, openai)).toThrow(/^Invalid signed inference endpoint$/);
    }
  });
});
