/** Compatibility surface for the signed agent. No independent transport or retry loop. */
import type { InferenceClient, InferenceToolCall } from "../types.js";
import { UnifiedInferenceClient } from "../inference/inference-client.js";
import { ProviderRegistry } from "../inference/provider-registry.js";
import type { SignedProfile } from "../inference/signed-profile.js";

interface AgentModels {
  defaultModel: string;
  maxTokens: number;
  lowComputeModel?: string;
}

/** Legacy standalone callers have no runtime database or provider file. */
export function createInferenceClient(options: AgentModels & SignedProfile): InferenceClient {
  return bindInferenceClient(new UnifiedInferenceClient(ProviderRegistry.fromSigned(options)), options);
}

/** Bind turns and summaries to the same provider and quota state as tier callers. */
export function bindInferenceClient(
  shared: UnifiedInferenceClient,
  { defaultModel, maxTokens, lowComputeModel = "gpt-5-mini" }: AgentModels,
): InferenceClient {
  let lowCompute = false;
  const getDefaultModel = () => lowCompute ? lowComputeModel : defaultModel;
  return {
    setLowComputeMode(enabled) { lowCompute = enabled; },
    getDefaultModel,
    async chat(messages, options = {}) {
      const limit = lowCompute ? Math.min(maxTokens, 4096) : maxTokens;
      const result = await shared.chatModel({
        modelId: options.model ?? getDefaultModel(),
        messages,
        signal: options.signal,
        temperature: options.temperature,
        maxTokens: Math.min(limit, options.maxTokens ?? limit),
        tools: options.tools,
        toolChoice: options.tools?.length ? "auto" : undefined,
      });
      const toolCalls = result.toolCalls?.map(functionCall);
      const { inputTokens, outputTokens, totalTokens } = result.usage;
      return {
        id: result.metadata.responseId ?? "",
        providerId: result.metadata.providerId,
        model: result.metadata.modelId,
        message: { role: "assistant", content: result.content, tool_calls: toolCalls },
        toolCalls,
        usage: { promptTokens: inputTokens, completionTokens: outputTokens, totalTokens },
        finishReason: result.metadata.finishReason ?? "stop",
      };
    },
  };
}

function functionCall(value: unknown): InferenceToolCall {
  const call = value as Partial<InferenceToolCall> | null;
  if (!call || typeof call.id !== "string" || !call.id || typeof call.function?.name !== "string" ||
      !call.function.name || typeof call.function.arguments !== "string") {
    throw new Error("Invalid inference tool call");
  }
  return { id: call.id, type: "function", function: { name: call.function.name, arguments: call.function.arguments } };
}
