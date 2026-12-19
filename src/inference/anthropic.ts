/** Native Messages protocol: one pinned transport and pure request/response conversions. */
import type { ChatMessage, InferenceResponse, InferenceToolCall, InferenceToolDefinition } from "../types.js";

export const ANTHROPIC_URL = "https://api.anthropic.com/v1";

/** A single wire attempt. Retry policy and accounting belong to the unified client. */
export async function sendMessages(key: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(60_000);
  const response = await fetch(`${ANTHROPIC_URL}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: "error",
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    // Retain structured quota evidence only. Never forward the server's message.
    const failure = new Error("Native inference request failed");
    const data = response.status === 402 ? await response.json().catch(() => null) : null;
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
    throw Object.assign(failure, { status: response.status, headers: response.headers,
      code: data?.error?.code ?? data?.error?.type });
  }
  return response.json();
}

export function anthropicRequest(params: {
  model: string;
  tokenLimit: number;
  messages: ChatMessage[];
  tools?: InferenceToolDefinition[];
  temperature?: number;
}): Record<string, unknown> {
  const transformed = transformMessagesForAnthropic(params.messages);
  const body: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.tokenLimit,
    messages:
      transformed.messages.length > 0
        ? transformed.messages
        : (() => { throw new Error("Cannot send empty message array to Anthropic API"); })(),
  };

  if (transformed.system) {
    body.system = transformed.system;
  }

  if (params.temperature !== undefined) {
    body.temperature = params.temperature;
  }

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools.map((tool) => ({
      name: tool.function.name,
      description: tool.function.description,
      input_schema: tool.function.parameters,
    }));
    body.tool_choice = { type: "auto" };
  }

  return body;
}

export function anthropicResponse(input: unknown, model: string): InferenceResponse {
  if (!input || typeof input !== "object") throw new Error("Missing native completion");
  const data = input as Record<string, unknown>;
  const text: string[] = [];
  const calls: InferenceToolCall[] = [];
  for (const block of Array.isArray(data.content) ? data.content : []) {
    if (block?.type === "text" && typeof block.text === "string") text.push(block.text);
    if (block?.type !== "tool_use") continue;
    if (typeof block.id !== "string" || !block.id || typeof block.name !== "string" || !block.name ||
        !block.input || typeof block.input !== "object" || Array.isArray(block.input)) {
      throw new Error("Invalid native tool response");
    }
    calls.push({ id: block.id, type: "function", function: {
      name: block.name, arguments: JSON.stringify(block.input),
    } });
  }
  const content = text.join("\n").trim();
  if (!content && !calls.length) throw new Error("Empty native completion");
  const toolCalls = calls.length ? calls : undefined;
  const usage = data.usage as Record<string, unknown> | undefined;
  const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
  const promptTokens = count(usage?.input_tokens) + count(usage?.cache_read_input_tokens) + count(usage?.cache_creation_input_tokens);
  const completionTokens = count(usage?.output_tokens);
  return {
    id: typeof data.id === "string" ? data.id : "",
    model: typeof data.model === "string" ? data.model : model,
    message: { role: "assistant", content, tool_calls: toolCalls },
    toolCalls,
    usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    finishReason: normalizeAnthropicFinishReason(data.stop_reason),
  };
}

function transformMessagesForAnthropic(
  messages: ChatMessage[],
): { system?: string; messages: Array<Record<string, unknown>> } {
  const systemParts: string[] = [];
  const transformed: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content) systemParts.push(msg.content);
      continue;
    }

    if (msg.role === "user") {
      // Merge consecutive user messages
      const last = transformed[transformed.length - 1];
      if (last && last.role === "user" && typeof last.content === "string") {
        last.content = last.content + "\n" + msg.content;
        continue;
      }
      transformed.push({
        role: "user",
        content: msg.content,
      });
      continue;
    }

    if (msg.role === "assistant") {
      const content: Array<Record<string, unknown>> = [];
      if (msg.content) {
        content.push({ type: "text", text: msg.content });
      }
      for (const toolCall of msg.tool_calls || []) {
        content.push({
          type: "tool_use",
          id: toolCall.id,
          name: toolCall.function.name,
          input: parseToolArguments(toolCall.function.arguments),
        });
      }
      if (content.length === 0) {
        content.push({ type: "text", text: "" });
      }
      // Merge consecutive assistant messages
      const last = transformed[transformed.length - 1];
      if (last && last.role === "assistant" && Array.isArray(last.content)) {
        (last.content as Array<Record<string, unknown>>).push(...content);
        continue;
      }
      transformed.push({
        role: "assistant",
        content,
      });
      continue;
    }

    if (msg.role === "tool") {
      // Merge consecutive tool messages into a single user message
      // with multiple tool_result content blocks
      const toolResultBlock = {
        type: "tool_result",
        tool_use_id: msg.tool_call_id || "unknown_tool_call",
        content: msg.content,
      };

      const last = transformed[transformed.length - 1];
      if (last && last.role === "user" && Array.isArray(last.content)) {
        // Append tool_result to existing user message with content blocks
        (last.content as Array<Record<string, unknown>>).push(toolResultBlock);
        continue;
      }

      transformed.push({
        role: "user",
        content: [toolResultBlock],
      });
    }
  }

  return {
    system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
    messages: transformed,
  };
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { _raw: raw };
  }
}

function normalizeAnthropicFinishReason(reason: unknown): string {
  if (typeof reason !== "string") return "stop";
  if (reason === "tool_use") return "tool_calls";
  return reason;
}
