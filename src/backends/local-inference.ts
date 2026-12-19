/** One explicitly saved local model. No discovery, provider routing, credentials or retries. */
import http from "node:http";
import https from "node:https";
import type {
  ChatMessage, InferenceResponse, InferenceToolCall, InferenceToolDefinition, LocalConfig,
} from "../types.js";

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 90_000;
const ORIGIN = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\/?$/i;

/** Carry only the deadline. The header and response body are not status messages. */
export class LocalRateLimitError extends Error {
  readonly retryAtMs?: number;

  constructor(retryAfter?: string) {
    super("Local model returned HTTP 429.");
    this.name = "LocalRateLimitError";
    const value = retryAfter?.trim();
    if (!value) return;
    const now = Date.now();
    // Accept delay-seconds or a canonical HTTP date, not Date.parse's loose numeric forms.
    const seconds = /^\d+$/.test(value);
    const until = seconds ? now + Number(value) * 1000 : Date.parse(value);
    if (!Number.isSafeInteger(until) || until <= now || until > 8.64e15) return;
    if (!seconds && new Date(until).toUTCString() !== value) return;
    this.retryAtMs = until;
  }
}

export interface LocalInference {
  readonly model: string;
  chat(messages: ChatMessage[], tools?: InferenceToolDefinition[], signal?: AbortSignal): Promise<InferenceResponse>;
}

function endpoint(base: string): URL {
  if (ORIGIN.test(base)) {
    try {
      const url = new URL(base);
      if (url.hostname === "localhost") url.hostname = "127.0.0.1";
      if (url.port !== "0") return new URL("/v1/chat/completions", url);
    } catch {
      // Do not include invalid config contents in diagnostics.
    }
  }
  throw new Error("ollamaBaseUrl must be a loopback origin, e.g. http://127.0.0.1:11434.");
}

/** Node's single direct request: no redirect handling or shared, proxy-configured agent. */
async function complete(url: URL, body: string, signal?: AbortSignal): Promise<unknown> {
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const request = url.protocol === "https:" ? https.request : http.request;
  const reply = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = request(url, {
      agent: false,
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    }, resolve);
    req.on("error", reject);
    req.end(body);
  });
  if (reply.statusCode !== 200) {
    reply.destroy();
    if (reply.statusCode === 429) throw new LocalRateLimitError(reply.headers["retry-after"]);
    throw new Error(`Local model returned HTTP ${reply.statusCode}.`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of reply) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("Local model response is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Local model did not return JSON.");
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid local model response.");
  return value as Record<string, unknown>;
}

function toolCall(value: unknown): InferenceToolCall {
  const call = object(value);
  const fn = object(call.function);
  if (call.type !== "function" || typeof call.id !== "string" || !call.id ||
      typeof fn.name !== "string" || !fn.name || typeof fn.arguments !== "string") {
    throw new Error("Invalid local tool call.");
  }
  return { id: call.id, type: "function", function: { name: fn.name, arguments: fn.arguments } };
}

function tokens(value: unknown, fallback = 0): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid local token count.");
  }
  return value;
}

function decode(value: unknown, model: string): InferenceResponse {
  const data = object(value);
  if (!Array.isArray(data.choices) || !data.choices.length || data.error) {
    throw new Error("No local completion returned.");
  }
  const choice = object(data.choices[0]);
  const message = object(choice.message);
  const calls = message.tool_calls ?? [];
  const content = message.content ?? "";
  if (message.role !== "assistant" || !Array.isArray(calls) || typeof content !== "string" ||
      (!content.trim() && !calls.length)) {
    throw new Error("Empty or invalid local completion.");
  }
  const toolCalls = calls.length ? calls.map(toolCall) : undefined;
  const usage = object(data.usage ?? {});
  const promptTokens = tokens(usage.prompt_tokens);
  const completionTokens = tokens(usage.completion_tokens);
  return {
    id: typeof data.id === "string" ? data.id : "",
    model,
    message: { role: "assistant", content, tool_calls: toolCalls },
    toolCalls,
    usage: { promptTokens, completionTokens, totalTokens: tokens(usage.total_tokens, promptTokens + completionTokens) },
    finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : "stop",
  };
}

/** No configured model is a waiting state, not a zero-token completion. */
export function createLocalInference(config: LocalConfig): LocalInference | null {
  if (config.backend !== "local" || config.walletEnabled !== false) throw new Error("Expected a local profile.");
  const model = config.inferenceModel?.trim();
  if (!model || !config.ollamaBaseUrl) return null;
  if (/[-:]cloud$/i.test(model)) throw new Error("Choose an installed local model, not a cloud model.");
  const url = endpoint(config.ollamaBaseUrl);
  const maxTokens = config.maxTokensPerTurn;
  return {
    model,
    async chat(messages, tools, signal) {
      signal?.throwIfAborted();
      const body = JSON.stringify({ model, messages, tools, max_tokens: maxTokens, stream: false });
      return decode(await complete(url, body, signal), model);
    },
  };
}
