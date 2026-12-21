import { expect, it } from "vitest";
import { runStage } from "../economy/isolate.js";

const echo = (text: string): string => text;
const refusal = "Local processing stage failed or exceeded its limits.";

it("round trips data as primitive text, not source code, and does not inherit child startup settings", () => {
  const before = process.env.NODE_OPTIONS;
  const text = "a,\"quoted\"\r\n` ${2+2} 🫐 \\u0000\u0000";
  try {
    process.env.NODE_OPTIONS = "--require=absent-fixture";
    expect(runStage(echo, text)).toBe(text);
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
  }
});

it("offers no application objects, module loader, filesystem, timer or transport in the stage", () => {
  const actual = runStage(() => [typeof process, typeof require, typeof Buffer, typeof fetch,
    typeof WebSocket, typeof console, typeof setTimeout, typeof global, typeof module].join(","), "data");
  expect(actual.split(",")).toEqual(Array(9).fill("undefined"));
  expect(() => runStage(() => Function("return 1")(), "data")).toThrow(refusal);
});

it("isolates successive stages, even on a failed job", () => {
  function isolated(text: string) {
    const state: { last?: string } = globalThis as { last?: string };
    const previous = state.last ?? "empty";
    state.last = text;
    return previous;
  }
  expect(runStage(isolated, "first")).toBe("empty");
  expect(runStage(isolated, "second")).toBe("empty");
});

it("caps input and output bytes independently, including multi-byte and malformed text", () => {
  const full = "à".repeat(512 * 1024);
  expect(runStage(echo, full)).toBe(full);
  for (const data of [full + "x", "", "\uD800"]) expect(() => runStage(echo, data)).toThrow(refusal);
  expect(() => runStage(() => "x".repeat(1_048_577), "x")).toThrow(refusal);
  expect(() => runStage(() => "\uD800", "x")).toThrow(refusal);
  expect(() => runStage(() => "", "x")).toThrow(refusal);
  expect(() => runStage(() => 1 as unknown as string, "x")).toThrow(refusal);
});

it("discards diagnostics, missing closure state and partial work", () => {
  const local = "private-fixture";
  expect(() => runStage(() => { throw new Error("private-fixture"); }, local)).toThrow(new Error(refusal));
  expect(() => runStage(() => local, local)).toThrow(refusal);
});

it("stops a non-terminating stage and remains usable", () => {
  expect(() => runStage(() => { for (;;) { /* deadline fixture */ } }, "x")).toThrow(refusal);
  expect(runStage(echo, "next")).toBe("next");
}, 12_000);
