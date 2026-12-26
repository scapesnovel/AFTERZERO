import { expect, it } from "vitest";
import { parseRules, rulesSha256, whyNot } from "../economy/work/rules.js";
import { rulesFor } from "./work-rules-fixture.js";

const origin = "http://127.0.0.1:12345";
const base = () => rulesFor(origin);
const record = () => ({ ...base() } as Record<string, unknown>);
it("requires every own field, no extras, and the right type for every rule", () => {
  for (const key of Object.keys(base())) {
    const missing = record(); delete missing[key];
    expect(() => parseRules(missing), key).toThrow();
    expect(() => parseRules(Object.assign(Object.create({ [key]: record()[key] }) as object, missing)), key).toThrow();
    expect(() => parseRules({ ...base(), [key]: {} }), key).toThrow();
  }
  expect(() => parseRules({ ...base(), extra: true })).toThrow();
  expect(() => parseRules({ ...base(), [Symbol("hidden-condition")]: true })).toThrow();
  expect(() => parseRules(Object.defineProperty(base(), "hidden-condition", { value: true, enumerable: false }))).toThrow();
  for (const input of [null, [], "rules", 1]) expect(() => parseRules(input)).toThrow();
});

const ranges = [
  ["everyMinutes", 15, 10080], ["pages", 1, 10], ["newPerDay", 1, 200],
  ["upfrontCents", 0, 999999999], ["depositCents", 0, 999999999],
  ["feeBps", 0, 10000], ["feesCents", 0, 999999999], ["minimumCents", 0, 999999999],
  ["delayMinutes", 0, 525600], ["maxMinutes", 1, 525600],
] as const;
it.each(ranges)("%s accepts both limits and refuses one beyond, fractions and nonfinite numbers", (key, low, high) => {
  for (const value of [low, high]) expect(parseRules({ ...base(), [key]: value })[key]).toBe(value);
  for (const value of [low - 1, high + 1, low + 0.5, NaN, Infinity, "1", true])
    expect(() => parseRules({ ...base(), [key]: value })).toThrow();
});

it("validates source codes, digests, protocol, dates and exact loopback origins", () => {
  for (const [key, values] of Object.entries({
    source: ["o001", "O0001", "o00001", "oabcd"], protocol: ["https", "work-http-v2"],
    termsSha256: ["a".repeat(63), "A".repeat(64), "g".repeat(64)],
    reviewed: ["2026-02-30T00:00Z", "2026-12-20", "2026-12-20T00:00:00Z"],
    validUntil: ["bad", "2027-01-20T24:00Z"],
    origin: ["https://127.0.0.1:12345", "http://localhost:12345", "http://127.0.0.2:12345",
      "http://example.com:12345", "http://127.0.0.1", `${origin}/`, `${origin}/path`,
      "http://user@127.0.0.1:12345", "http://127.0.0.1:65536", `${origin}?x=1`, `${origin}#x`],
    automatic: ["yes"], reading: ["no"], rights: ["allowed"], ai: ["clear"], access: ["allowed"],
    payout: ["ready"], holdsMoney: ["true"],
  })) for (const value of values) expect(() => parseRules({ ...base(), [key]: value }), `${key}: ${value}`).toThrow();
  expect(parseRules(rulesFor("http://[::1]:12345")).origin).toBe("http://[::1]:12345");
});

it("checks every nested field, unique keys, fifty entries and fifty-one", () => {
  for (const key of ["kinds", "tasks", "terms"] as const) {
    const item = { ...base()[key][0] } as Record<string, unknown>;
    for (const field of Object.keys(item)) {
      const missing = { ...item }; delete missing[field];
      for (const bad of [missing, { ...item, [field]: {} }, { ...item, extra: true },
        Object.assign(Object.create({ [field]: item[field] }) as object, missing)])
        expect(() => parseRules({ ...base(), [key]: [bad] }), `${key}.${field}`).toThrow();
    }
    expect(() => parseRules({ ...base(), [key]: [item, item] })).toThrow();
    expect(parseRules({ ...base(), [key]: [] })[key]).toEqual([]);
    const entries = Array.from({ length: 50 }, (_, i) => key === "kinds"
      ? { ...item, kind: `kind-${i}` } : { ...item, sha256: i.toString(16).padStart(64, "0") });
    expect(parseRules({ ...base(), [key]: entries })[key]).toHaveLength(50);
    expect(() => parseRules({ ...base(), [key]: [...entries, key === "kinds"
      ? { ...item, kind: "fifty-one" } : { ...item, sha256: "f".repeat(64) }] })).toThrow();
  }
  for (const skill of ["invented", "", "CLEANUP", 7]) expect(() => parseRules({ ...base(), kinds: [{ kind: "x", skill }] })).toThrow();
  expect(parseRules({ ...base(), kinds: [{ kind: "x".repeat(200), skill: "cleanup" }] }).kinds).toHaveLength(1);
  expect(() => parseRules({ ...base(), kinds: [{ kind: "x".repeat(201), skill: "cleanup" }] })).toThrow();
  for (const value of [1, 525600]) expect(parseRules({ ...base(), tasks: [{ ...base().tasks[0], minutes: value }] }).tasks[0].minutes).toBe(value);
  for (const value of [0, 525601, 1.5]) expect(() => parseRules({ ...base(), tasks: [{ ...base().tasks[0], minutes: value }] })).toThrow();
  for (const key of ["tasks", "terms"] as const)
    for (const sha256 of ["", "g".repeat(64), "A".repeat(64), "a".repeat(63), "a".repeat(65)])
      expect(() => parseRules({ ...base(), [key]: [{ ...base()[key][0], sha256 }] })).toThrow();
  for (const [key, low, high] of ranges.filter(([key]) => ["feeBps", "feesCents", "minimumCents", "delayMinutes"].includes(key))) {
    for (const value of [low, high, null]) expect(() => parseRules({ ...base(), terms: [{ ...base().terms[0], [key]: value }] })).not.toThrow();
    for (const value of [low - 1, high + 1, 0.5]) expect(() => parseRules({ ...base(), terms: [{ ...base().terms[0], [key]: value }] })).toThrow();
  }
});

it("limits a review to ninety days and checks both ends of its live interval", () => {
  const rules = parseRules({ ...base(), reviewed: "2026-01-01T00:00Z", validUntil: "2026-04-01T00:00Z" });
  expect(() => parseRules({ ...rules, validUntil: "2026-04-01T00:01Z" })).toThrow();
  for (const validUntil of ["2026-01-01T00:00Z", "2025-12-31T23:59Z"]) expect(() => parseRules({ ...rules, validUntil })).toThrow();
  expect(whyNot(rules, Date.parse(rules.reviewed) - 1)).toBe("not_yet");
  expect(whyNot(rules, Date.parse(rules.reviewed))).toBeNull();
  expect(whyNot(rules, Date.parse(rules.validUntil) - 1)).toBeNull();
  expect(whyNot(rules, Date.parse(rules.validUntil))).toBe("run_out");
  expect(whyNot(rules, Date.parse(rules.validUntil) + 60000)).toBe("run_out");
  for (const automatic of ["denied", "unknown"] as const) expect(whyNot({ ...rules, automatic }, Date.parse(rules.reviewed))).toBe("not_permitted");
  for (const reading of ["paid", "unknown"] as const) expect(whyNot({ ...rules, reading }, Date.parse(rules.reviewed))).toBe("not_free");
});

it("takes an independent deeply frozen copy", () => {
  const input = structuredClone(base()), result = parseRules(input), digest = rulesSha256(result);
  (input.tasks as { sha256: string; minutes: number }[])[0].minutes++;
  expect(rulesSha256(result)).toBe(digest);
  for (const value of [result, result.kinds, result.tasks, result.terms, ...result.kinds, ...result.tasks, ...result.terms]) expect(Object.isFrozen(value)).toBe(true);
  expect(() => Object.assign(result, { pages: 1 })).toThrow();
  expect(() => Object.assign(result.tasks[0], { minutes: 1 })).toThrow();
});

it("includes every rule and every nested field in the digest independently of object key order", () => {
  const rules = base(), digest = rulesSha256(rules);
  expect(rulesSha256(Object.fromEntries(Object.entries(rules).reverse()) as unknown as typeof rules)).toBe(digest);
  for (const [key, value] of Object.entries(rules)) {
    if (Array.isArray(value)) {
      expect(rulesSha256({ ...rules, [key]: [] }), `${key} removed`).not.toBe(digest);
      for (const [nested, old] of Object.entries(value[0] as Record<string, unknown>)) {
        const changed = typeof old === "number" ? old + 1 : `${String(old)}x`;
        expect(rulesSha256({ ...rules, [key]: [{ ...value[0] as object, [nested]: changed }] }), `${key}.${nested}`).not.toBe(digest);
      }
    } else {
      const changed = typeof value === "number" ? value + 1 : `${String(value)}x`;
      expect(rulesSha256({ ...rules, [key]: changed }), key).not.toBe(digest);
    }
  }
});
