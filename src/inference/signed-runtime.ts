/** Construct once per signed process, not once per agent wake. */
import path from "node:path";
import type { Database } from "better-sqlite3";
import { resolveStateDir } from "../state-dir.js";
import { DEFAULT_MODEL_STRATEGY_CONFIG, type ConwayConfig } from "../types.js";
import { bindInferenceClient } from "../conway/inference.js";
import { ModelRegistry } from "./registry.js";
import { ProviderRegistry } from "./provider-registry.js";
import { ProviderQuota } from "./quota.js";
import { UnifiedInferenceClient } from "./inference-client.js";
import { InferenceBudgetTracker } from "./budget.js";
import { InferenceRouter } from "./router.js";

export function createSignedInference(config: ConwayConfig, db: Database) {
  const models = new ModelRegistry(db);
  const providers = ProviderRegistry.fromSigned({
    apiUrl: config.conwayApiUrl,
    apiKey: config.conwayApiKey,
    openaiApiKey: config.openaiApiKey,
    anthropicApiKey: config.anthropicApiKey,
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL || config.ollamaBaseUrl,
    getModel: id => models.get(id),
  }, path.join(resolveStateDir(), "inference-providers.json"));
  models.initialize();
  const shared = new UnifiedInferenceClient(providers, new ProviderQuota(db));
  const strategy = { ...DEFAULT_MODEL_STRATEGY_CONFIG, ...config.modelStrategy,
    inferenceModel: config.inferenceModel,
    maxTokensPerTurn: Math.min(config.maxTokensPerTurn, config.modelStrategy?.maxTokensPerTurn ?? config.maxTokensPerTurn),
  };
  const router = new InferenceRouter(db, models, new InferenceBudgetTracker(db, strategy), providers);
  const inference = bindInferenceClient(shared, {
    defaultModel: strategy.inferenceModel, lowComputeModel: strategy.lowComputeModel, maxTokens: strategy.maxTokensPerTurn,
  });
  return { inference, shared, router, discoveryUrl: providers.discoveryUrl };
}

export type SignedInference = ReturnType<typeof createSignedInference>;
