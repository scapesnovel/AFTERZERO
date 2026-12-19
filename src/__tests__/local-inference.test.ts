import { once } from "node:events";
import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalInference, LocalRateLimitError } from "../backends/local-inference.js";
import type { ChatMessage, LocalConfig, InferenceToolDefinition } from "../types.js";

const messages: ChatMessage[] = [{ role: "user", content: "Fixture" }];
const tools: InferenceToolDefinition[] = [
  { type: "function", function: { name: "local_note", description: "Remember", parameters: { type: "object" } } },
];
const answer = { role: "assistant", content: "Stored locally" };
const reply = {
  id: "fixture", choices: [{ message: answer, finish_reason: "stop" }],
  usage: { prompt_tokens: 6, completion_tokens: 2 },
};
let config: LocalConfig;
let server: http.Server;
let requests: http.IncomingMessage[];
let payload: string;
let respond: (res: http.ServerResponse) => void;

beforeEach(async () => {
  requests = [];
  payload = "";
  respond = (res) => res.end(JSON.stringify(reply));
  server = http.createServer((req, res) => {
    requests.push(req);
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => { payload += chunk; });
    req.on("end", () => respond(res));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing fixture port");
  config = {
    backend: "local", walletEnabled: false, name: "fixture", genesisPrompt: "Fixture only",
    dbPath: "unused", skillsDir: "unused", heartbeatConfigPath: "unused", version: "test", logLevel: "info",
    maxTokensPerTurn: 256, inferenceModel: "model:local", ollamaBaseUrl: `http://localhost:${addr.port}/`,
  };
  for (const key of ["OPENAI_API_KEY", "CONWAY_API_KEY", "ANTHROPIC_API_KEY", "OLLAMA_BASE_URL", "HTTP_PROXY"]) {
    vi.stubEnv(key, "ignored-fixture");
  }
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected fallback"); }));
});

afterEach(async () => {
  const usedFetch = vi.mocked(fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(usedFetch).toBe(0);
});

describe("only explicitly configured local inference", () => {
  it.each(["ollamaBaseUrl", "inferenceModel"])("waits without %s despite the environment", (field) => {
    expect(createLocalInference({ ...config, [field]: undefined })).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it.each([
    "https://provider.example.test", "http://127.0.0.1.example.test", "file:///tmp/test", "http://[::2]",
    "http://user:private@localhost", "http://localhost/path", "http://localhost:1234?test", "http://localhost#fragment",
    "http://localhost:0", "http://localhost:65536", "http://localhost/../", "http://localhost:1234\\elsewhere",
  ])("refuses a non-loopback origin or unsafe URL #%#", (ollamaBaseUrl) => {
    expect(() => createLocalInference({ ...config, ollamaBaseUrl })).toThrow(/^ollamaBaseUrl must be a loopback origin/);
    expect(requests).toHaveLength(0);
  });

  it("accepts a literal IPv6 loopback origin", () => {
    expect(createLocalInference({ ...config, ollamaBaseUrl: "http://[::1]:11434" })?.model).toBe("model:local");
  });

  it.each(["model:cloud", "model:large-cloud"])("refuses a cloud tag: %s", (inferenceModel) => {
    expect(() => createLocalInference({ ...config, inferenceModel })).toThrow(/installed local model/);
  });

  it("pins model and origin and sends neither keys nor cookies", async () => {
    const client = createLocalInference(config)!;
    config.ollamaBaseUrl = "https://provider.example.test";
    config.inferenceModel = "wrong";
    const response = await client.chat(messages, tools);
    expect(response).toMatchObject({
      model: "model:local", id: "fixture", message: answer,
      usage: { promptTokens: 6, completionTokens: 2, totalTokens: 8 }, finishReason: "stop",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("POST");
    expect(requests[0].url).toBe("/v1/chat/completions");
    expect(requests[0].headers.host).toMatch(/^127\.0\.0\.1:/);
    for (const header of ["authorization", "cookie", "proxy-authorization"]) {
      expect(requests[0].headers[header]).toBeUndefined();
    }
    expect(JSON.parse(payload)).toEqual({ model: "model:local", messages, tools, max_tokens: 256, stream: false });
  });

  it("accepts a structured tool call without accompanying text", async () => {
    const call = { id: "id-1", type: "function", function: { name: "local_note", arguments: "{}" } };
    respond = (res) => res.end(JSON.stringify({ choices: [{ message: { ...answer, content: null, tool_calls: [call] } }] }));
    const result = await createLocalInference(config)!.chat(messages, tools);
    expect(result.toolCalls).toEqual([call]);
    expect(result.message.tool_calls).toEqual([call]);
    expect(result.message.content).toBe("");
  });

  it.each([301, 307, 401, 429, 500])("never retries or follows HTTP %i", async (status) => {
    respond = (res) => res.writeHead(status, { Location: config.ollamaBaseUrl + "wrong" }).end("private response");
    await expect(createLocalInference(config)!.chat(messages)).rejects.toThrow(`Local model returned HTTP ${status}.`);
    expect(requests).toHaveLength(1);
  });

  it.each([
    "private invalid JSON", "null", "{}", JSON.stringify({ choices: [] }),
    JSON.stringify({ choices: [{ message: { ...answer, content: " " } }] }),
    JSON.stringify({ choices: [{ message: { ...answer, role: "user" } }] }),
    JSON.stringify({ choices: [{ message: { ...answer, tool_calls: [{}] } }] }),
    JSON.stringify({ ...reply, usage: { total_tokens: -1 } }),
  ])("does not manufacture a completed turn for invalid response #%#", async (invalid) => {
    respond = (res) => res.end(invalid);
    await expect(createLocalInference(config)!.chat(messages)).rejects.toThrow(/local|Local/);
    expect(requests).toHaveLength(1);
  });

  const now = Date.UTC(2026, 3, 2);
  it.each([
    ["900", now + 900_000], ["001", now + 1_000], [new Date(now + 200_000).toUTCString(), now + 200_000],
    [undefined, undefined], ["0", undefined], ["1.5", undefined], ["-5", undefined],
    ["9999999999999999999999", undefined], [new Date(now - 1_000).toUTCString(), undefined],
    ["private-invalid-header", undefined], ["2027-01-01", undefined],
  ] as const)("reports a bounded 429 deadline for %s without retrying", async (header, retryAtMs) => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    respond = (res) => {
      if (header !== undefined) res.setHeader("Retry-After", header);
      res.writeHead(429).end("private-response");
    };
    const error: unknown = await createLocalInference(config)!.chat(messages).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(LocalRateLimitError);
    if (!(error instanceof LocalRateLimitError)) throw new Error("Missing rate limit");
    expect(error.retryAtMs).toBe(retryAtMs);
    expect(error.message).toBe("Local model returned HTTP 429.");
    expect(JSON.stringify(error)).not.toContain("private");
    expect(requests).toHaveLength(1);
  });

  it("does not infer a rate limit from a generic service error", async () => {
    respond = (res) => res.writeHead(503, { "Retry-After": "200" }).end();
    await expect(createLocalInference(config)!.chat(messages)).rejects.not.toBeInstanceOf(LocalRateLimitError);
    expect(requests).toHaveLength(1);
  });

  it("bounds the response body", async () => {
    respond = (res) => res.end("a".repeat(2 * 1024 * 1024 + 1));
    await expect(createLocalInference(config)!.chat(messages)).rejects.toThrow(/too large/);
  });

  it("does not start a cancelled request", async () => {
    await expect(createLocalInference(config)!.chat(messages, [], AbortSignal.abort())).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it("cancels an in-flight request", async () => {
    const controller = new AbortController();
    respond = () => controller.abort();
    await expect(createLocalInference(config)!.chat(messages, [], controller.signal)).rejects.toThrow(/abort/i);
    expect(requests).toHaveLength(1);
  });
});
