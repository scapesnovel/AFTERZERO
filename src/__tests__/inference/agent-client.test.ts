import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindInferenceClient, createInferenceClient } from "../../conway/inference.js";
import { UnifiedInferenceClient } from "../../inference/inference-client.js";
import { ProviderRegistry } from "../../inference/provider-registry.js";

const options = { apiUrl: "https://proxy.invalid", apiKey: "proxy-fixture", defaultModel: "gpt-5.2", maxTokens: 8000 };
const messages = [{ role: "user" as const, content: "ping" }];
const network = vi.fn<typeof fetch>();
const body = (index: number) => JSON.parse(String(network.mock.calls[index][1]?.body));

beforeEach(() => {
  vi.stubGlobal("fetch", network.mockReset().mockImplementation(async () =>
    Response.json({ choices: [{ message: { content: "ok" } }] })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("signed agent compatibility surface", () => {
  it("preserves model and output ceilings across low-compute transitions", async () => {
    const agent = createInferenceClient(options);
    await agent.chat(messages);
    agent.setLowComputeMode(true);
    await agent.chat(messages, { maxTokens: 7000 });
    agent.setLowComputeMode(false);
    await agent.chat(messages, { model: "other", maxTokens: 42, temperature: 0 });
    expect(body(0)).toMatchObject({ model: "gpt-5.2", max_completion_tokens: 8000 });
    expect(body(1)).toMatchObject({ model: "gpt-5-mini", max_completion_tokens: 4096 });
    expect(body(2)).toMatchObject({ model: "other", max_tokens: 42, temperature: 0 });
    expect(agent.getDefaultModel()).toBe("gpt-5.2");
  });

  it("round-trips tool calls, usage, finish reason and actual provider", async () => {
    const fn = { name: "read", description: "fixture", parameters: {} };
    const call = { id: "tool", type: "function", function: { name: "read", arguments: "{}" } };
    network.mockResolvedValueOnce(Response.json({ id: "reply", model: "other",
      choices: [{ message: { content: null, tool_calls: [call] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    }));
    const agent = createInferenceClient(options);
    expect(await agent.chat(messages, { tools: [{ type: "function", function: fn }] })).toMatchObject({
      providerId: "conway", model: "gpt-5.2", id: "reply", message: { role: "assistant", content: "", tool_calls: [call] },
      toolCalls: [call], finishReason: "tool_calls", usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 },
    });
    expect(body(0)).toMatchObject({ tools: [{ type: "function", function: fn }], tool_choice: "auto" });
  });

  it("uses the same cooldown for agent, summary and planner calls", async () => {
    const shared = new UnifiedInferenceClient(ProviderRegistry.fromSigned(options));
    const agent = bindInferenceClient(shared, options);
    network.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await expect(agent.chat(messages)).rejects.toThrow(/All providers/);
    await expect(agent.chat(messages, { maxTokens: 500 })).rejects.toThrow(/All providers/);
    await expect(shared.chat({ tier: "reasoning", messages })).rejects.toThrow(/All providers/);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed tool results without retrying or leaking the value", async () => {
    network.mockResolvedValueOnce(Response.json({ choices: [{ message: { tool_calls: [{ id: "private" }] } }] }));
    await expect(createInferenceClient(options).chat(messages)).rejects.toThrow(/^Invalid inference tool call$/);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("passes a cancellation through before sending", async () => {
    await expect(createInferenceClient(options).chat(messages, { signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(network).not.toHaveBeenCalled();
  });
});
