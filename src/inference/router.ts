/**
 * Inference Router
 *
 * Routes inference requests through the model registry using
 * task and tier limits, budget enforcement and cost recording.
 * Protocol conversion belongs to the adapter that actually serves the call.
 */

import type BetterSqlite3 from "better-sqlite3";
import type {
  InferenceRequest,
  InferenceOptions,
  TokenUsage,
  InferenceResult,
  ModelEntry,
  SurvivalTier,
  InferenceTaskType,
  ModelProvider,
  ChatMessage,
  ModelPreference,
} from "../types.js";
import type { ProviderRegistry } from "./provider-registry.js";
import { ModelRegistry } from "./registry.js";
import { InferenceBudgetTracker } from "./budget.js";
import { DEFAULT_ROUTING_MATRIX, TASK_TIMEOUTS } from "./types.js";

type Database = BetterSqlite3.Database;

type Rate = Pick<ModelEntry, "costPer1kInput" | "costPer1kOutput">;
type Selection = ModelEntry & { rates?: Map<string, Rate> };

interface RouterReply {
  message?: { content?: string };
  providerId?: string;
  usage?: Partial<TokenUsage>;
  toolCalls?: unknown[];
  finishReason?: string;
}

export class InferenceRouter {
  private db: Database;
  private registry: ModelRegistry;
  private budget: InferenceBudgetTracker;

  constructor(db: Database, registry: ModelRegistry, budget: InferenceBudgetTracker,
    private readonly providers?: ProviderRegistry) {
    this.db = db;
    this.registry = registry;
    this.budget = budget;
  }

  /**
   * Route an inference request: select model, check budget,
   * transform messages, call inference, record cost.
   */
  async route(
    request: InferenceRequest,
    inferenceChat: (messages: ChatMessage[], options: InferenceOptions) => Promise<RouterReply>,
  ): Promise<InferenceResult> {
    const { messages, taskType, tier, sessionId, turnId, tools } = request;

    // 1. Select model from routing matrix
    const model = this.selectModel(tier, taskType, !!tools?.length);
    if (!model) {
      return {
        content: "",
        model: "none",
        provider: "other",
        inputTokens: 0,
        outputTokens: 0,
        costCents: 0,
        latencyMs: 0,
        finishReason: "error",
        toolCalls: undefined,
      };
    }

    // 2. Budget for the requested output ceiling, not a fixed 1,000 tokens.
    const preference = this.getPreference(tier, taskType);
    const maxTokens = Math.min(request.maxTokens ?? preference?.maxTokens ?? model.maxTokens,
      model.maxTokens, this.budget.config.maxTokensPerTurn);
    const estimatedTokens = Buffer.byteLength(JSON.stringify({ messages, tools })) / 4;
    const estimatedCostCents = Math.ceil(
      (estimatedTokens / 1000) * model.costPer1kInput / 100 +
      maxTokens / 1000 * model.costPer1kOutput / 100,
    );

    const budgetCheck = this.budget.checkBudget(estimatedCostCents, model.modelId);
    if (!budgetCheck.allowed) {
      return {
        content: `Budget exceeded: ${budgetCheck.reason}`,
        model: model.modelId,
        provider: model.provider,
        inputTokens: 0,
        outputTokens: 0,
        costCents: 0,
        latencyMs: 0,
        finishReason: "budget_exceeded",
      };
    }

    // 3. Check session budget
    if (request.sessionId && this.budget.config.sessionBudgetCents > 0) {
      const sessionCost = this.budget.getSessionCost(request.sessionId);
      if (sessionCost + estimatedCostCents > this.budget.config.sessionBudgetCents) {
        return {
          content: `Session budget exceeded: ${sessionCost}c spent + ${estimatedCostCents}c estimated > ${this.budget.config.sessionBudgetCents}c limit`,
          model: model.modelId,
          provider: model.provider,
          inputTokens: 0,
          outputTokens: 0,
          costCents: 0,
          latencyMs: 0,
          finishReason: "budget_exceeded",
        };
      }
    }

    // 4. Transform messages for provider
    const transformedMessages = this.transformMessagesForProvider(messages, model.provider);

    // 5. Build inference options
    const timeout = TASK_TIMEOUTS[taskType] || 120_000;

    const inferenceOptions: InferenceOptions = {
      model: model.modelId,
      maxTokens,
      tools: tools,
    };

    // 6. Call inference with timeout
    const startTime = Date.now();
    let response: RouterReply;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        inferenceOptions.signal = controller.signal;
        response = await inferenceChat(transformedMessages, inferenceOptions);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      const latencyMs = Date.now() - startTime;
      if (error instanceof Error && error.name === "AbortError") {
        return {
          content: `Inference timeout after ${timeout}ms`,
          model: model.modelId,
          provider: model.provider,
          inputTokens: 0,
          outputTokens: 0,
          costCents: 0,
          latencyMs,
          finishReason: "timeout",
        };
      }
      throw error;
    }
    const latencyMs = Date.now() - startTime;

    // 7. The catalog's provider is only a hint. Trust the adapter's selection,
    // not a model or provider string from the remote response body.
    const provider = response.providerId ?? model.provider;
    const inputTokens = response.usage?.promptTokens || 0;
    const outputTokens = response.usage?.completionTokens || 0;
    const price = model.rates?.get(provider) ?? model;
    const actualCostCents = Math.ceil(
      (inputTokens / 1000) * price.costPer1kInput / 100 +
      (outputTokens / 1000) * price.costPer1kOutput / 100,
    );

    // 8. Record cost
    this.budget.recordCost({
      sessionId,
      turnId: turnId || null,
      model: model.modelId,
      provider,
      inputTokens,
      outputTokens,
      costCents: actualCostCents,
      latencyMs,
      tier,
      taskType,
      cacheHit: false,
    });

    // 9. Build result
    return {
      content: response.message?.content || "",
      model: model.modelId,
      provider,
      inputTokens,
      outputTokens,
      costCents: actualCostCents,
      latencyMs,
      toolCalls: response.toolCalls,
      finishReason: response.finishReason || "stop",
    };
  }

  /** The task matrix gates selection even for zero-priced or unregistered entries. */
  selectModel(tier: SurvivalTier, taskType: InferenceTaskType, needsTools = false): Selection | null {
    const preference = this.getPreference(tier, taskType);
    if (!preference?.candidates.length) return null;
    const strategy = this.budget.config;
    const chosen = tier === "critical" ? strategy.criticalModel : tier === "low_compute"
      ? strategy.lowComputeModel : strategy.inferenceModel;
    const list = this.providers?.hasProviderList ? this.providers.getProviders().filter(p => p.enabled) : undefined;
    const ids = list ? [chosen, ...preference.candidates] : [...preference.candidates, chosen];
    if (strategy.enableModelFallback) ids.push(strategy.inferenceModel, strategy.lowComputeModel, strategy.criticalModel);
    const ranks = { dead: 0, critical: 1, low_compute: 2, normal: 3, high: 4 };
    for (const id of new Set(strategy.enableModelFallback ? ids : ids.slice(0, 1))) {
      if (!id) continue;
      const row = this.registry.get(id);
      if (row && (!row.enabled || (needsTools && !row.supportsTools))) continue;
      const matrix = preference.candidates.includes(id);
      if (row && !matrix && ranks[tier] < ranks[row.tierMinimum]) continue;
      if (!list) {
        if (row) return row;
        continue;
      }

      // Named resolution picks the first occurrence per provider. Check the maximum
      // rates across those replicas before dispatch; price the actual one afterwards.
      const matches = list.flatMap(p => {
        const model = p.models.find(m => m.id === id);
        return model && (!needsTools || model.supportsTools) ? [{ provider: p.id, model }] : [];
      });
      if (!matches.length) continue;
      const minimum = { reasoning: "normal", fast: "low_compute", cheap: "critical" } as const;
      if (!matrix && matches.some(m => ranks[minimum[m.model.tier]] > ranks[tier])) continue;
      const rates = new Map<string, Rate>();
      for (const { provider, model } of matches) {
        // A missing price is not a free service. Only fall back to known catalog rates.
        if (model.pricingKnown === false && provider !== "local" && provider !== "ollama") {
          if (!row || (!row.costPer1kInput && !row.costPer1kOutput)) break;
          rates.set(provider, row);
        } else {
          rates.set(provider, { costPer1kInput: model.costPerInputToken * 10, costPer1kOutput: model.costPerOutputToken * 10 });
        }
      }
      if (rates.size !== matches.length) continue;
      const first = matches[0].model;
      return {
        modelId: id, displayName: row?.displayName ?? id, provider: row?.provider ?? "other", enabled: true,
        tierMinimum: row?.tierMinimum ?? minimum[first.tier], rates,
        costPer1kInput: Math.max(...Array.from(rates.values(), r => r.costPer1kInput)),
        costPer1kOutput: Math.max(...Array.from(rates.values(), r => r.costPer1kOutput)),
        maxTokens: Math.min(row?.maxTokens ?? Infinity, Math.max(...matches.map(m => m.model.maxOutputTokens))),
        contextWindow: first.contextWindow, supportsTools: first.supportsTools, supportsVision: first.supportsVision,
        parameterStyle: first.parameterStyle ?? "max_tokens", lastSeen: null, createdAt: "", updatedAt: "",
      };
    }
    return null;
  }

  /** Preserve tool results and IDs until the actual adapter is known. */
  transformMessagesForProvider(messages: ChatMessage[], _provider: ModelProvider): ChatMessage[] {
    if (!messages.length) throw new Error("Cannot route inference with empty message array");
    return this.mergeConsecutiveSameRole(messages);
  }

  /**
   * Merge consecutive messages with the same role.
   */
  private mergeConsecutiveSameRole(messages: ChatMessage[]): ChatMessage[] {
    const result: ChatMessage[] = [];

    for (const msg of messages) {
      const last = result[result.length - 1];
      if (last && last.role === msg.role && msg.role !== "system" && msg.role !== "tool") {
        last.content = (last.content || "") + "\n" + (msg.content || "");
        if (msg.tool_calls) {
          last.tool_calls = [...(last.tool_calls || []), ...msg.tool_calls];
        }
        continue;
      }
      result.push({ ...msg });
    }

    return result;
  }

  private getPreference(tier: SurvivalTier, taskType: InferenceTaskType): ModelPreference | undefined {
    return DEFAULT_ROUTING_MATRIX[tier]?.[taskType];
  }
}
