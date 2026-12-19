/** Compatibility for explicitly signed installations, never the local bootstrap. */
import type { ModelEntry } from "../types.js";
import type { ModelConfig, ProviderConfig } from "./provider-registry.js";
import { ANTHROPIC_URL } from "./anthropic.js";

export interface SignedProfile {
  apiUrl: string;
  apiKey: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  ollamaBaseUrl?: string;
  getModel?: (id: string) => ModelEntry | undefined;
  getModelProvider?: (id: string) => string | undefined;
}

function endpoint(raw: string, loopback = false): string {
  try {
    const url = new URL(raw);
    const local = loopback && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash ||
        /[\s?#\\]/.test(raw)) throw new Error();
    return `${url.href.replace(/\/+$/, "")}/v1`;
  } catch {
    throw new Error("Invalid signed inference endpoint");
  }
}

function key(value?: string): string | undefined {
  if (value !== undefined && typeof value !== "string") throw new Error("Invalid signed provider credential");
  return value?.trim() || undefined;
}

/** Return descriptors separately from the credential lookup. Never copy a key to process.env. */
export function signedTargets(profile: SignedProfile, openai: ProviderConfig) {
  const keys = new Map([
    ["conway", key(profile.apiKey)], ["openai", key(profile.openaiApiKey)],
    ["anthropic", key(profile.anthropicApiKey)], ["ollama", profile.ollamaBaseUrl ? "ollama" : undefined],
  ]);
  const conway = { ...openai, id: "conway", name: "Conway", apiKeyEnvVar: "CONWAY_API_KEY",
    baseUrl: endpoint(profile.apiUrl) };
  const anthropic = { ...openai, id: "anthropic", name: "Anthropic", apiKeyEnvVar: "ANTHROPIC_API_KEY",
    baseUrl: ANTHROPIC_URL, models: [] };
  const ollama = profile.ollamaBaseUrl ? { ...openai, id: "ollama", name: "Ollama", apiKeyEnvVar: "OLLAMA_API_KEY",
    baseUrl: endpoint(profile.ollamaBaseUrl, true), models: [] } : undefined;
  const pinned = [conway, ...(ollama ? [ollama] : [])];
  // Tier calls used the OpenAI catalog with either direct access or Conway, never both.
  const defaults = [openai, { ...conway, models: keys.get("openai") ? [] : conway.models },
    anthropic, ...(ollama ? [ollama] : [])].filter(p => keys.get(p.id));
  const { getModel, getModelProvider } = profile;

  function named(id: string): { providerId: string; model: ModelConfig } | undefined {
    if (!id.trim() || id !== id.trim() || id.length > 256) return;
    const entry = getModel?.(id);
    if (entry && !entry.enabled) return;
    const hint = entry?.provider ?? getModelProvider?.(id);
    // A discovered Ollama model must not leak to a hosted service on a name match.
    let providerId = "conway";
    if (hint === "ollama") providerId = "ollama";
    else if (hint !== "conway") {
      if (keys.get("anthropic") && (hint === "anthropic" || (!hint && /^claude/i.test(id)))) providerId = "anthropic";
      else if (keys.get("openai") && (hint === "openai" || (!hint && /^(gpt-[3-9]|o[1-9](?:[-\s.]|$)|chatgpt)/i.test(id)))) {
        providerId = "openai";
      }
    }
    if (!keys.get(providerId)) return;
    const known = openai.models.find(m => m.id === id);
    return { providerId, model: {
      id, tier: known?.tier ?? (entry?.tierMinimum === "critical" ? "cheap" : entry?.tierMinimum === "low_compute" ? "fast" : "reasoning"),
      contextWindow: entry?.contextWindow ?? known?.contextWindow ?? 128000,
      maxOutputTokens: entry?.maxTokens ?? known?.maxOutputTokens ?? 8192,
      costPerInputToken: entry ? entry.costPer1kInput / 10 : known?.costPerInputToken ?? 0,
      costPerOutputToken: entry ? entry.costPer1kOutput / 10 : known?.costPerOutputToken ?? 0,
      supportsTools: entry?.supportsTools ?? true, supportsVision: entry?.supportsVision ?? false,
      supportsStreaming: providerId !== "anthropic", parameterStyle: entry?.parameterStyle,
    } };
  }
  return { defaults, pinned, named, credential: (id: string) => keys.get(id),
    discoveryUrl: ollama?.baseUrl.slice(0, -3) };
}
