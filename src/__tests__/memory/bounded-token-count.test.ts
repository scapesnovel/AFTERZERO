import { getEncoding } from "js-tiktoken";
import { describe, expect, it } from "vitest";
import {
  MAX_ENCODER_RUN_BYTES,
  countTokensBounded,
  splitForEncoder,
  type TokenEncoder,
} from "../../memory/bounded-token-count.js";
import { createTokenCounter } from "../../memory/context-manager.js";

const utf8 = new TextEncoder();
const byteLength = (text: string): number => utf8.encode(text).length;

/** A high surrogate without its low half, or a low one without its high half. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Fake encoder: one token per character, and it records what it was given. */
function recordingEncoder(): TokenEncoder & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    encode(text: string): number[] {
      calls.push(text);
      return Array.from(text, () => 0);
    },
  };
}

/** Letters with no repetition pattern, the same on every run. */
function pseudoRandomLetters(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let state = 0x2545f491;
  let out = "";
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out += alphabet[state % alphabet.length];
  }
  return out;
}

const PROSE =
  "The agent checks its balance, reads 3 new messages and plans the next step. " +
  "It then writes a short report (about 120 words) and goes back to sleep.\n";

describe("splitForEncoder", () => {
  it("returns ordinary text as one unchanged segment", () => {
    const text = PROSE.repeat(50);
    expect(splitForEncoder(text)).toEqual([text]);
  });

  it("returns the empty string as one segment", () => {
    expect(splitForEncoder("")).toEqual([""]);
  });

  it("leaves a run of exactly the limit alone and cuts one that is longer", () => {
    const atLimit = "a".repeat(MAX_ENCODER_RUN_BYTES);
    const overLimit = "a".repeat(MAX_ENCODER_RUN_BYTES + 1);
    expect(splitForEncoder(atLimit)).toEqual([atLimit]);
    expect(splitForEncoder(overLimit)).toEqual([atLimit, "a"]);
  });

  it.each([
    ["letters", "x".repeat(50_000)],
    ["spaces", " ".repeat(50_000)],
    ["newlines", "\n".repeat(50_000)],
    ["punctuation", "=".repeat(50_000)],
    ["letters without repetition", pseudoRandomLetters(50_000)],
    ["three-byte letters", "\u6f22\u5b57".repeat(10_000)],
    ["four-byte symbols", "\u{1F600}".repeat(5_000)],
  ])("keeps every segment of a long run of %s within the limit", (_name, run) => {
    const text = `before ${run} after`;
    const segments = splitForEncoder(text);

    expect(segments.join("")).toBe(text);
    expect(segments.length).toBeGreaterThan(2);
    for (const segment of segments) {
      expect(byteLength(segment)).toBeLessThanOrEqual(MAX_ENCODER_RUN_BYTES);
    }
  });

  it("never cuts inside a surrogate pair", () => {
    // An odd byte limit cannot be filled exactly by 4-byte characters.
    const segments = splitForEncoder("\u{1F600}".repeat(1_000), 10);

    expect(segments.join("")).toBe("\u{1F600}".repeat(1_000));
    for (const segment of segments) {
      expect(LONE_SURROGATE.test(segment)).toBe(false);
      expect(byteLength(segment)).toBeLessThanOrEqual(10);
    }
  });

  it("keeps the text between two long runs as its own segment", () => {
    const run = "y".repeat(MAX_ENCODER_RUN_BYTES * 2);
    const half = "y".repeat(MAX_ENCODER_RUN_BYTES);
    expect(splitForEncoder(`${run} middle 123 ${run}`)).toEqual([
      half,
      half,
      " middle 123 ",
      half,
      half,
    ]);
  });

  it("does not treat long digit strings or base64 as long runs", () => {
    const digits = "1234567890".repeat(2_000);
    const base64 = Buffer.from(pseudoRandomLetters(30_000)).toString("base64");
    expect(splitForEncoder(digits)).toEqual([digits]);
    expect(splitForEncoder(`data: ${base64}`).join("")).toBe(`data: ${base64}`);
  });

  it("honours a custom limit and raises a limit that is too small to 4 bytes", () => {
    expect(splitForEncoder("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(splitForEncoder("abcdefghij", 0)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("countTokensBounded with a recording encoder", () => {
  it("encodes ordinary text in a single call", () => {
    const encoder = recordingEncoder();
    const text = PROSE.repeat(20);

    expect(countTokensBounded(encoder, text)).toBe(text.length);
    expect(encoder.calls).toEqual([text]);
  });

  it("never hands the encoder more than the limit from a long run", () => {
    const encoder = recordingEncoder();
    const text = `head ${pseudoRandomLetters(20_000)} tail`;

    expect(countTokensBounded(encoder, text)).toBe(text.length);
    expect(encoder.calls.join("")).toBe(text);
    for (const call of encoder.calls) {
      expect(byteLength(call)).toBeLessThanOrEqual(MAX_ENCODER_RUN_BYTES);
    }
  });

  it("encodes a repeated chunk once and still counts every occurrence", () => {
    const encoder = recordingEncoder();
    const text = "x".repeat(MAX_ENCODER_RUN_BYTES * 1_000);

    expect(countTokensBounded(encoder, text)).toBe(text.length);
    expect(encoder.calls).toEqual(["x".repeat(MAX_ENCODER_RUN_BYTES)]);
  });

  it("lets encoder errors reach the caller", () => {
    const failing: TokenEncoder = {
      encode(): number[] {
        throw new Error("encoder failed");
      },
    };
    expect(() => countTokensBounded(failing, "x".repeat(1_000))).toThrow(
      "encoder failed",
    );
  });
});

describe("countTokensBounded with cl100k_base", () => {
  const encoder = getEncoding("cl100k_base");
  const exact = (text: string): number => encoder.encode(text).length;

  it("gives the exact count for ordinary text", () => {
    const samples = [
      "",
      "hello world",
      PROSE.repeat(40),
      "const total = items.map((item) => item.price * 1.2).reduce((a, b) => a + b, 0);",
      "\u4eca\u65e5\u306f\u3001\u5929\u6c17\u304c\u3044\u3044\u3067\u3059\u3002 Caf\u00e9 \u{1F600} 42%",
      `${"-".repeat(80)}\n| id | value |\n${"=".repeat(MAX_ENCODER_RUN_BYTES)}\n`,
    ];
    for (const sample of samples) {
      expect(countTokensBounded(encoder, sample)).toBe(exact(sample));
    }
  });

  // 1,500 characters keep the exact (quadratic) reference count affordable.
  it.each([
    ["identical letters", "x".repeat(1_500)],
    ["letters without repetition", pseudoRandomLetters(1_500)],
    ["spaces", " ".repeat(1_500)],
    ["punctuation", "=".repeat(1_500)],
    ["newlines", "\n".repeat(1_500)],
    ["a run inside a sentence", `Result: ${"z".repeat(1_500)} (end of output).`],
  ])("stays close to the exact count for a long run of %s", (_name, text) => {
    const reference = exact(text);
    const bounded = countTokensBounded(encoder, text);
    const tolerance = Math.max(4, Math.ceil(reference * 0.02));

    expect(Math.abs(bounded - reference)).toBeLessThanOrEqual(tolerance);
  });

  // The limits below are generous on purpose. On the workbench the three
  // cases took about 5 ms, 1.2 s and 1.2 s. Without the bound the first one
  // alone would need hours, so a regression cannot pass by accident.
  it("counts 500,000 identical characters in well under 5 seconds", () => {
    const started = performance.now();
    const count = countTokensBounded(encoder, "x".repeat(500_000));

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(500_000);
  });

  it("counts 200,000 letters without repetition in under 20 seconds", () => {
    const started = performance.now();
    const count = countTokensBounded(encoder, pseudoRandomLetters(200_000));

    expect(performance.now() - started).toBeLessThan(20_000);
    expect(count).toBeGreaterThan(50_000);
  });

  it("counts 50,000 three-byte letters in under 20 seconds", () => {
    const started = performance.now();
    const count = countTokensBounded(encoder, "\u6f22\u5b57\u4eee\u540d\u6587".repeat(10_000));

    expect(performance.now() - started).toBeLessThan(20_000);
    expect(count).toBeGreaterThan(0);
  });
});

describe("createTokenCounter on long unbroken runs (K2)", () => {
  it("returns promptly for a 500,000-character run and caches the result", () => {
    const counter = createTokenCounter();
    const text = "x".repeat(500_000);

    const started = performance.now();
    const first = counter.countTokens(text);
    expect(performance.now() - started).toBeLessThan(5_000);

    expect(first).toBeGreaterThan(0);
    expect(counter.countTokens(text)).toBe(first);
    expect(counter.cache.size).toBe(1);
  });

  it("still counts ordinary text exactly", () => {
    const counter = createTokenCounter();
    const encoder = getEncoding("cl100k_base");
    const text = PROSE.repeat(10);

    expect(counter.countTokens(text)).toBe(encoder.encode(text).length);
  });
});
