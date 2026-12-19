import fs from "node:fs";
import OpenAI from "openai";
import { ANTHROPIC_URL, sendMessages } from "./anthropic.js";
import type { QuotaLimits } from "./quota.js";
import { signedTargets, type SignedProfile } from "./signed-profile.js";
import { runtimeEnv } from "../runtime-env.js";

export type ModelTier = "reasoning" | "fast" | "cheap";

export interface ProviderConfig extends QuotaLimits {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyEnvVar: string;
  models: ModelConfig[];
  priority: number;
  enabled: boolean;
}

export interface ModelConfig {
  id: string;
  tier: ModelTier;
  contextWindow: number;
  maxOutputTokens: number;
  /** Legacy names: USD per million tokens for router price estimates. */
  costPerInputToken: number;
  pricingKnown?: boolean;
  costPerOutputToken: number;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsStreaming: boolean;
  parameterStyle?: "max_tokens" | "max_completion_tokens";
}

export type ResolvedModel = {
  provider: ProviderConfig;
  model: ModelConfig;
} & (
  | { client: OpenAI; native?: never }
  | { client?: never; native: (payload: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown> }
);

interface TierDefault {
  preferredProvider: string;
  fallbackOrder: string[];
}

interface ProviderDisablement {
  reason: string;
  disabledUntil: number;
}

interface ProviderConfigFile {
  providers?: unknown;
  tierDefaults?: Partial<Record<ModelTier, Partial<TierDefault>>>;
  globalRateLimits?: {
    emergencyStopCredits?: number;
  };
}

const DEFAULT_EMERGENCY_STOP_CREDITS = 100;

const DEFAULT_TIER_DEFAULTS: Record<ModelTier, TierDefault> = {
  reasoning: {
    preferredProvider: "openai",
    fallbackOrder: ["groq", "together"],
  },
  fast: {
    preferredProvider: "groq",
    fallbackOrder: ["openai", "together", "local"],
  },
  cheap: {
    preferredProvider: "groq",
    fallbackOrder: ["together", "local", "openai"],
  },
};

const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    apiKeyEnvVar: "OPENAI_API_KEY",
    models: [
      {
        id: "gpt-4.1",
        tier: "reasoning",
        contextWindow: 128000,
        maxOutputTokens: 32768,
        costPerInputToken: 2.0,
        costPerOutputToken: 8.0,
        supportsTools: true,
        supportsVision: true,
        supportsStreaming: true,
      },
      {
        id: "gpt-4.1-mini",
        tier: "fast",
        contextWindow: 128000,
        maxOutputTokens: 16384,
        costPerInputToken: 0.4,
        costPerOutputToken: 1.6,
        supportsTools: true,
        supportsVision: true,
        supportsStreaming: true,
      },
      {
        id: "gpt-4.1-nano",
        tier: "cheap",
        contextWindow: 128000,
        maxOutputTokens: 16384,
        costPerInputToken: 0.1,
        costPerOutputToken: 0.4,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
    ],
    maxRequestsPerMinute: 500,
    maxTokensPerMinute: 2_000_000,
    priority: 1,
    enabled: true,
  },
  {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnvVar: "GROQ_API_KEY",
    models: [
      {
        id: "llama-3.3-70b-versatile",
        tier: "reasoning",
        contextWindow: 131072,
        maxOutputTokens: 8192,
        costPerInputToken: 0.2,
        costPerOutputToken: 0.2,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
      {
        id: "llama-3.3-70b-versatile",
        tier: "fast",
        contextWindow: 131072,
        maxOutputTokens: 8192,
        costPerInputToken: 0.2,
        costPerOutputToken: 0.2,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
      {
        id: "llama-3.1-8b-instant",
        tier: "cheap",
        contextWindow: 131072,
        maxOutputTokens: 4096,
        costPerInputToken: 0.05,
        costPerOutputToken: 0.08,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
    ],
    maxRequestsPerMinute: 14400,
    maxTokensPerMinute: 500000,
    priority: 2,
    enabled: true,
  },
  {
    id: "together",
    name: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    apiKeyEnvVar: "TOGETHER_API_KEY",
    models: [
      {
        id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        tier: "reasoning",
        contextWindow: 131072,
        maxOutputTokens: 8192,
        costPerInputToken: 0.25,
        costPerOutputToken: 0.5,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
      {
        id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        tier: "fast",
        contextWindow: 131072,
        maxOutputTokens: 8192,
        costPerInputToken: 0.25,
        costPerOutputToken: 0.5,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
      {
        id: "meta-llama/Llama-3.1-8B-Instruct-Turbo",
        tier: "cheap",
        contextWindow: 131072,
        maxOutputTokens: 4096,
        costPerInputToken: 0.08,
        costPerOutputToken: 0.1,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
    ],
    maxRequestsPerMinute: 600,
    maxTokensPerMinute: 1_000_000,
    priority: 3,
    enabled: false,
  },
  {
    id: "local",
    name: "Local (Ollama/vLLM)",
    baseUrl: "http://localhost:11434/v1",
    apiKeyEnvVar: "LOCAL_API_KEY",
    models: [
      {
        id: "llama3.3:70b",
        tier: "fast",
        contextWindow: 131072,
        maxOutputTokens: 8192,
        costPerInputToken: 0,
        costPerOutputToken: 0,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
      {
        id: "llama3.1:8b",
        tier: "cheap",
        contextWindow: 131072,
        maxOutputTokens: 4096,
        costPerInputToken: 0,
        costPerOutputToken: 0,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      },
    ],
    maxRequestsPerMinute: 100,
    maxTokensPerMinute: 200000,
    priority: 10,
    enabled: false,
  },
];

export class ProviderRegistry {
  readonly #signed?: ReturnType<typeof signedTargets>;
  private readonly providers: ProviderConfig[];
  private readonly tierDefaults: Record<ModelTier, TierDefault>;
  private readonly disablements = new Map<string, ProviderDisablement>();
  private readonly emergencyStopCredits: number;

  constructor(
    providers: ProviderConfig[],
    tierDefaults: Record<ModelTier, TierDefault> = DEFAULT_TIER_DEFAULTS,
    emergencyStopCredits = DEFAULT_EMERGENCY_STOP_CREDITS,
    signed?: ReturnType<typeof signedTargets>,
    readonly hasProviderList = true,
  ) {
    this.#signed = signed;
    if (new Set(providers.map(p => p.id)).size !== providers.length) throw new Error("Duplicate provider ID");
    this.providers = providers
      .map((provider) => deepCloneProvider(provider))
      .sort((a, b) => a.priority - b.priority);
    this.tierDefaults = {
      reasoning: normalizeTierDefault(tierDefaults.reasoning, DEFAULT_TIER_DEFAULTS.reasoning),
      fast: normalizeTierDefault(tierDefaults.fast, DEFAULT_TIER_DEFAULTS.fast),
      cheap: normalizeTierDefault(tierDefaults.cheap, DEFAULT_TIER_DEFAULTS.cheap),
    };
    this.emergencyStopCredits = emergencyStopCredits;
  }

  overrideBaseUrl(providerId: string, baseUrl: string): void {
    if (this.#signed) throw new Error("Signed provider endpoints are fixed");
    const provider = this.providers.find((p) => p.id === providerId);
    if (provider) {
      provider.baseUrl = baseUrl;
    }
  }

  static fromConfig(configPath: string): ProviderRegistry {
    return this.load(configPath);
  }

  static fromSigned(profile: SignedProfile, configPath?: string): ProviderRegistry {
    return this.load(configPath, signedTargets(profile, DEFAULT_PROVIDERS[0]));
  }

  get discoveryUrl(): string | undefined {
    return this.hasProviderList ? undefined : this.#signed?.discoveryUrl;
  }

  private static load(configPath?: string, signed?: ReturnType<typeof signedTargets>): ProviderRegistry {
    let providers = signed?.defaults ?? DEFAULT_PROVIDERS;
    let tierDefaults = DEFAULT_TIER_DEFAULTS;
    let emergencyStopCredits = DEFAULT_EMERGENCY_STOP_CREDITS;
    let explicit = false;
    const build = () => new ProviderRegistry(providers, tierDefaults, emergencyStopCredits, signed, explicit);
    if (configPath === undefined) return build();
    let contents: string;
    try {
      contents = fs.readFileSync(configPath, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return build();
      throw new Error("Cannot read inference-providers.json");
    }

    try {
      const raw = JSON.parse(contents) as ProviderConfigFile;
      if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
          Object.keys(raw).some(k => !["providers", "tierDefaults", "globalRateLimits"].includes(k)) ||
          !Object.keys(raw).length) throw new Error();
      // An explicit empty list is a stop, not a request for defaults.
      if (raw.providers !== undefined) {
        explicit = true;
        providers = normalizeProviders(raw.providers, signed?.pinned);
      }

      if (raw.tierDefaults && typeof raw.tierDefaults === "object") {
        tierDefaults = {
          reasoning: normalizeTierDefault(raw.tierDefaults.reasoning, DEFAULT_TIER_DEFAULTS.reasoning),
          fast: normalizeTierDefault(raw.tierDefaults.fast, DEFAULT_TIER_DEFAULTS.fast),
          cheap: normalizeTierDefault(raw.tierDefaults.cheap, DEFAULT_TIER_DEFAULTS.cheap),
        };
      }

      const configuredEmergencyStop = raw.globalRateLimits?.emergencyStopCredits;
      if (configuredEmergencyStop !== undefined) {
        emergencyStopCredits = limit(configuredEmergencyStop, 1);
      }
    } catch {
      throw new Error("Invalid inference-providers.json");
    }

    return build();
  }

  resolveModel(tier: ModelTier, survivalMode = false): ResolvedModel {
    const candidates = this.resolveCandidates(tier, survivalMode);
    if (candidates.length === 0) {
      throw new Error(`No provider/model available for tier '${tier}'`);
    }
    return candidates[0];
  }

  resolveCandidates(tier: ModelTier, survivalMode = false): ResolvedModel[] {
    this.assertEmergencyPolicy();

    const effectiveTier = this.applySurvivalTier(tier, survivalMode);
    const orderedProviders = this.getProviderOrderForTier(effectiveTier);
    const results: ResolvedModel[] = [];

    for (const provider of orderedProviders) {
      if (!this.isProviderActive(provider)) {
        continue;
      }

      const model = provider.models.find((candidate) => candidate.tier === effectiveTier);
      if (!model) {
        continue;
      }

      results.push(this.buildResolvedModel(provider, model));
    }

    if (results.length > 0) {
      return results;
    }

    if (effectiveTier !== tier) {
      for (const provider of this.getProviderOrderForTier(tier)) {
        if (!this.isProviderActive(provider)) {
          continue;
        }

        const model = provider.models.find((candidate) => candidate.tier === tier);
        if (!model) {
          continue;
        }

        results.push(this.buildResolvedModel(provider, model));
      }
    }

    return results;
  }

  /** Named calls may change providers but never the selected model. */
  resolveNamed(modelId: string): ResolvedModel[] {
    this.assertEmergencyPolicy();
    if (this.#signed && !this.hasProviderList) {
      const match = this.#signed.named(modelId);
      const provider = this.providers.find(p => p.id === match?.providerId);
      return match && provider && this.isProviderActive(provider) ? [this.buildResolvedModel(provider, match.model)] : [];
    }
    const results: ResolvedModel[] = [];
    for (const provider of this.providers) {
      const model = provider.models.find(candidate => candidate.id === modelId);
      if (model && this.isProviderActive(provider)) results.push(this.buildResolvedModel(provider, model));
    }
    return results;
  }

  getModel(providerId: string, modelId: string): ResolvedModel {
    this.assertEmergencyPolicy();
    const provider = this.providers.find((candidate) => candidate.id === providerId);
    if (!provider) {
      throw new Error(`Unknown provider '${providerId}'`);
    }

    if (!this.isProviderActive(provider)) {
      throw new Error(`Provider '${providerId}' is disabled`);
    }

    if (this.#signed && !this.hasProviderList) {
      const match = this.resolveNamed(modelId).find(target => target.provider.id === providerId);
      if (!match) throw new Error("Model not available on this signed provider");
      return match;
    }
    const model = provider.models.find((candidate) => candidate.id === modelId);
    if (!model) {
      throw new Error(`Unknown model '${modelId}' on provider '${providerId}'`);
    }

    return this.buildResolvedModel(provider, model);
  }

  getProviders(): ProviderConfig[] {
    return this.providers
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .map((provider) => ({
        ...deepCloneProvider(provider),
        enabled: this.isProviderActive(provider),
      }));
  }

  disableProvider(id: string, reason: string, durationMs: number): void {
    const provider = this.providers.find((candidate) => candidate.id === id);
    if (!provider) {
      return;
    }

    this.disablements.set(id, {
      reason,
      disabledUntil: Date.now() + Math.max(0, durationMs),
    });
  }

  enableProvider(id: string): void {
    this.disablements.delete(id);
  }

  private getProviderOrderForTier(tier: ModelTier): ProviderConfig[] {
    const preferred = this.tierDefaults[tier];
    const orderedIds = [
      preferred.preferredProvider,
      ...preferred.fallbackOrder,
      ...this.providers
        .slice()
        .sort((a, b) => a.priority - b.priority)
        .map((provider) => provider.id),
    ];

    const seen = new Set<string>();
    const orderedProviders: ProviderConfig[] = [];

    for (const id of orderedIds) {
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);

      const provider = this.providers.find((candidate) => candidate.id === id);
      if (!provider) {
        continue;
      }

      orderedProviders.push(provider);
    }

    return orderedProviders;
  }

  private buildResolvedModel(provider: ProviderConfig, model: ModelConfig): ResolvedModel {
    const apiKey = this.resolveApiKey(provider);
    if (!apiKey) throw new Error("Inference provider is not configured");
    if (provider.id === "anthropic") {
      if (provider.baseUrl !== ANTHROPIC_URL) throw new Error("Invalid native endpoint");
      return { provider: deepCloneProvider(provider), model: { ...model },
        native: (payload, signal) => sendMessages(apiKey, payload, signal) };
    }
    const client = new OpenAI({
      apiKey,
      baseURL: provider.baseUrl,
      defaultHeaders: provider.id === "conway" ? { Authorization: apiKey } : undefined,
      maxRetries: 0, // Each wire attempt must first reserve quota in our client.
      timeout: 60_000,
      fetchOptions: { redirect: "error" },
      organization: null,
      project: null,
      webhookSecret: null,
      logLevel: "off",
    });

    const resolved = { provider: deepCloneProvider(provider), model: { ...model }, client };
    // The SDK holds authentication material. Do not serialize it with model metadata.
    Object.defineProperty(resolved, "client", { enumerable: false });
    return resolved;
  }

  private resolveApiKey(provider: ProviderConfig): string | undefined {
    // The SDK requires a string even on loopback; never forward a remote credential.
    if (provider.id === "local") return "local";
    if (provider.id === "conway" || provider.id === "ollama") return this.#signed?.credential(provider.id);
    const saved = this.#signed?.credential(provider.id);
    if (saved) return saved;
    return process.env[provider.apiKeyEnvVar]?.trim() || undefined;
  }

  private isProviderActive(provider: ProviderConfig): boolean {
    if (!provider.enabled || !this.resolveApiKey(provider)) return false;

    const disabled = this.disablements.get(provider.id);
    if (!disabled) {
      return true;
    }

    if (disabled.disabledUntil <= Date.now()) {
      this.disablements.delete(provider.id);
      return true;
    }

    return false;
  }

  private applySurvivalTier(tier: ModelTier, survivalMode: boolean): ModelTier {
    if (!survivalMode) {
      return tier;
    }

    if (tier === "reasoning") {
      return "fast";
    }

    if (tier === "fast") {
      return "cheap";
    }

    return tier;
  }

  private assertEmergencyPolicy(): void {
    const rawCredits = runtimeEnv("CREDITS_BALANCE");
    if (!rawCredits) {
      return;
    }

    const credits = Number(rawCredits);
    if (!Number.isFinite(credits) || credits >= this.emergencyStopCredits) {
      return;
    }

    const taskType = (runtimeEnv("INFERENCE_TASK_TYPE") || "").toLowerCase();
    const plannerCall = taskType.includes("planner") || taskType.includes("planning");

    if (!plannerCall) {
      throw new Error(
        `Emergency stop active (${credits} credits < ${this.emergencyStopCredits}); only planner calls are allowed`,
      );
    }
  }
}

function limit(value: unknown, minimum = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) throw new Error();
  return value;
}

function normalizeProviders(input: unknown, pinned: ProviderConfig[] = []): ProviderConfig[] {
  if (!Array.isArray(input)) throw new Error();
  const defaults = new Map(DEFAULT_PROVIDERS.map(p => [p.id, p]));
  // Available only by explicit selection; never add native calls to the default tier list.
  defaults.set("anthropic", {
    id: "anthropic", name: "Anthropic", baseUrl: ANTHROPIC_URL, apiKeyEnvVar: "ANTHROPIC_API_KEY",
    enabled: false, priority: 100, models: [], maxRequestsPerMinute: 0, maxTokensPerMinute: 0,
  });
  for (const target of pinned) defaults.set(target.id, target);
  const providers: ProviderConfig[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error();
    const p = item as Record<string, unknown>;
    const id = p.id;
    if (typeof id !== "string" || !/^[a-z][a-z0-9_-]{0,62}$/.test(id)) throw new Error();
    const known = defaults.get(id);
    if ((id === "conway" || id === "ollama") && !known) throw new Error();
    const allowed = ["id", "name", "enabled", "priority", "models", "baseUrl", "apiKeyEnvVar",
      "maxRequestsPerMinute", "maxTokensPerMinute", "maxRequestsPerDay", "maxTokensPerDay"];
    if (Object.keys(p).some(k => !allowed.includes(k))) throw new Error();
    const baseUrl = stringOr(p.baseUrl, known?.baseUrl ?? "");
    const apiKeyEnvVar = stringOr(p.apiKeyEnvVar, known?.apiKeyEnvVar ?? "");
    // Never send a built-in credential to a custom address or borrow an unrelated key.
    const url = new URL(baseUrl);
    if (url.username || url.password || url.search || url.hash || baseUrl !== baseUrl.trim()) throw new Error();
    if (id === "local") {
      if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?\/v1\/?$/.test(baseUrl)) throw new Error();
    } else if (known ? baseUrl !== known.baseUrl : url.protocol !== "https:") throw new Error();
    const env = known?.apiKeyEnvVar ?? `AFTERZERO_PROVIDER_${id.toUpperCase().replaceAll("-", "_")}_API_KEY`;
    if (apiKeyEnvVar !== env || providers.some(other => other.apiKeyEnvVar === env)) throw new Error();
    const models = normalizeModels(p.models, known?.models ?? []);
    if (!models.length) throw new Error();
    providers.push({
      id, baseUrl, apiKeyEnvVar, models,
      name: stringOr(p.name, known?.name ?? id),
      enabled: booleanOr(p.enabled, known?.enabled ?? false),
      priority: limit(p.priority === undefined ? known?.priority ?? 100 : p.priority),
      maxRequestsPerMinute: limit(p.maxRequestsPerMinute === undefined ? known?.maxRequestsPerMinute : p.maxRequestsPerMinute),
      maxTokensPerMinute: limit(p.maxTokensPerMinute === undefined ? known?.maxTokensPerMinute : p.maxTokensPerMinute),
      maxRequestsPerDay: p.maxRequestsPerDay === undefined ? undefined : limit(p.maxRequestsPerDay),
      maxTokensPerDay: p.maxTokensPerDay === undefined ? undefined : limit(p.maxTokensPerDay),
    });
  }
  return providers;
}

function normalizeModels(input: unknown, fallbackModels: ModelConfig[]): ModelConfig[] {
  if (input === undefined) return fallbackModels.map((model) => ({ ...model }));
  if (!Array.isArray(input)) throw new Error();

  const models: ModelConfig[] = [];

  for (const rawModel of input) {
    if (!rawModel || typeof rawModel !== "object") throw new Error();

    const candidate = rawModel as Record<string, unknown>;
    const id = typeof candidate.id === "string" ? candidate.id : null;
    if (!id?.trim() || id !== id.trim() || id.length > 256) throw new Error();

    const fallbackById = fallbackModels.find((model) => model.id === id);
    const tier = normalizeTier(candidate.tier, fallbackById?.tier);
    if (models.some(m => m.tier === tier && m.id === id)) throw new Error();
    const fallback =
      fallbackModels.find((model) => model.id === id && model.tier === tier) ||
      fallbackModels.find((model) => model.id === id) ||
      fallbackById;

    const style = candidate.parameterStyle;
    if (style !== undefined && style !== "max_tokens" && style !== "max_completion_tokens") throw new Error();
    models.push({
      id, parameterStyle: style,
      pricingKnown: !!fallback || (candidate.costPerInputToken !== undefined && candidate.costPerOutputToken !== undefined),
      tier,
      contextWindow: limit(candidate.contextWindow === undefined ? fallback?.contextWindow ?? 128000 : candidate.contextWindow, 1),
      maxOutputTokens: limit(candidate.maxOutputTokens === undefined ? fallback?.maxOutputTokens ?? 8192 : candidate.maxOutputTokens, 1),
      costPerInputToken: numberOr(candidate.costPerInputToken, fallback?.costPerInputToken ?? 0),
      costPerOutputToken: numberOr(candidate.costPerOutputToken, fallback?.costPerOutputToken ?? 0),
      supportsTools: booleanOr(candidate.supportsTools, fallback?.supportsTools ?? true),
      supportsVision: booleanOr(candidate.supportsVision, fallback?.supportsVision ?? false),
      supportsStreaming: booleanOr(candidate.supportsStreaming, fallback?.supportsStreaming ?? true),
    });
  }

  return models;
}

function normalizeTier(input: unknown, fallback: ModelTier | undefined): ModelTier {
  if (input === "reasoning" || input === "fast" || input === "cheap") {
    return input;
  }

  if (input === undefined && fallback) return fallback;
  throw new Error();
}

function normalizeTierDefault(input: Partial<TierDefault> | undefined, fallback: TierDefault): TierDefault {
  const preferredProvider =
    typeof input?.preferredProvider === "string" && input.preferredProvider.length > 0
      ? input.preferredProvider
      : fallback.preferredProvider;

  const fallbackOrder = Array.isArray(input?.fallbackOrder)
    ? input.fallbackOrder.filter((id): id is string => typeof id === "string")
    : fallback.fallbackOrder;

  return {
    preferredProvider,
    fallbackOrder: fallbackOrder.filter((id) => id !== preferredProvider),
  };
}

function deepCloneProvider(provider: ProviderConfig): ProviderConfig {
  return {
    ...provider,
    models: provider.models.map((model) => ({ ...model })),
  };
}

function stringOr(value: unknown, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !value.trim()) throw new Error();
  return value;
}

function numberOr(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error();
  return value;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error();
  return value;
}
