import { expect, it } from "vitest";
import { anthropicRequest, anthropicResponse } from "../../inference/anthropic.js";
import type { ChatMessage, InferenceToolDefinition } from "../../types.js";

const model = "native-fixture";
const tools: InferenceToolDefinition[] = [{ type: "function", function: {
  name: "lookup", description: "read", parameters: { type: "object" },
} }];

it("separates system messages and preserves alternating text, tool inputs and result IDs", () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "first" }, { role: "system", content: "second" },
    { role: "user", content: "a" }, { role: "user", content: "b" },
    { role: "assistant", content: "reading", tool_calls: ["a", "b"].map(id => ({
      id, type: "function", function: { name: "lookup", arguments: JSON.stringify({ id }) },
    })) },
    { role: "tool", tool_call_id: "a", content: "A" }, { role: "tool", tool_call_id: "b", content: "B" },
  ];
  const snapshot = structuredClone(messages);
  const body = anthropicRequest({ model, messages, tools, tokenLimit: 50, temperature: 0 });
  expect(body).toMatchObject({
    model, system: "first\n\nsecond", max_tokens: 50, temperature: 0,
    messages: [
      { role: "user", content: "a\nb" },
      { role: "assistant", content: [
        { type: "text", text: "reading" }, { type: "tool_use", id: "a", input: { id: "a" } },
        { type: "tool_use", id: "b", input: { id: "b" } },
      ] },
      { role: "user", content: [
        { type: "tool_result", tool_use_id: "a", content: "A" },
        { type: "tool_result", tool_use_id: "b", content: "B" },
      ] },
    ],
    tools: [{ name: "lookup", input_schema: { type: "object" } }], tool_choice: { type: "auto" },
  });
  expect(messages).toEqual(snapshot);
});

it("refuses system-only requests", () => {
  expect(() => anthropicRequest({ model, tokenLimit: 1, messages: [{ role: "system", content: "x" }] })).toThrow();
});

it("normalizes native text, tool calls and usage including cached input", () => {
  const result = anthropicResponse({ id: "reply", stop_reason: "tool_use", content: [
    { type: "text", text: "First" }, { type: "text", text: "Second" },
    { type: "tool_use", id: "ref", name: "lookup", input: { n: 2 } },
  ], usage: { input_tokens: 5, cache_read_input_tokens: 4, cache_creation_input_tokens: 1, output_tokens: 3 } }, model);
  expect(result).toMatchObject({ id: "reply", model, finishReason: "tool_calls", message: { content: "First\nSecond" },
    usage: { promptTokens: 10, completionTokens: 3, totalTokens: 13 },
    toolCalls: [{ id: "ref", function: { name: "lookup", arguments: '{"n":2}' } }],
  });
});

it("rejects malformed tools and empty completions without echoing the reply", () => {
  expect(() => anthropicResponse({ content: [{ type: "tool_use", id: "private" }] }, model)).toThrow("Invalid native tool response");
  expect(() => anthropicResponse({ content: [] }, model)).toThrow("Empty native completion");
});
