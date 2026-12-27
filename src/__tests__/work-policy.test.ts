/** E4c.2a: the owner's outer limits. Pure; nothing is stored, read or accepted here. */
import { describe, expect, it } from "vitest";
import {
  FOR_OWNER, isDecided, LEFT_ALONE, nextHours, openHours, parseWorkPolicy, pastLimit, POLICY_LIMITS, policySha256, policyText, WorkPolicyError,
  type Decided, type WorkPolicy,
} from "../economy/work/policy.js";
import { decided, MODEL, policyFor, SOURCE } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";

type Loose = Record<string, unknown>;
const refused = (input: unknown, where?: string) => {
  let error: unknown;
  try { parseWorkPolicy(input); } catch (thrown) { error = thrown; }
  expect(error, where).toBeInstanceOf(WorkPolicyError);
  if (where !== undefined) expect((error as Error).message).toContain(where);
  return (error as Error).message;
};
const loose = (change: Loose = {}): Loose => ({ ...policyFor(), ...change });
const source = (change: Loose = {}) => loose({ sources: [{ ...policyFor().sources[0], ...change }] });
const at = (text: string) => Date.parse(text);
const NOW = at("2026-12-27T09:00:00Z");

describe("the exact limits", () => {
  it("takes the start values without one approved job or wording, and nobody can change the copy", () => {
    const given = policyFor(), policy = parseWorkPolicy(given);
    expect(policy).toEqual(given);
    expect(policy.sources[0].tasks).toEqual([]);
    expect(policy.sources[0].terms).toEqual([]);
    for (const part of [policy, policy.sources, policy.sources[0], policy.window, policy.ceilings, policy.model]) expect(Object.isFrozen(part)).toBe(true);
    expect(Object.isFrozen(given)).toBe(false);
  });
  it("refuses every missing and every extra field, also inside", () => {
    for (const name of Object.keys(policyFor())) {
      const { [name]: _gone, ...rest } = loose();
      refused(rest, name);
    }
    refused(loose({ approveEveryJob: true }), "does not belong");
    for (const part of ["window", "ceilings", "model"] as const) {
      const whole = policyFor()[part] as unknown as Loose;
      for (const name of Object.keys(whole)) {
        const { [name]: _gone, ...rest } = whole;
        refused(loose({ [part]: rest }), `${part}.${name}`);
      }
      refused(loose({ [part]: { ...whole, extra: 1 } }), part);
      for (const other of [null, [], "text", 7]) refused(loose({ [part]: other }), part);
    }
    refused(source({ extra: 1 }), "sources[0]");
    const { origin: _origin, ...rest } = policyFor().sources[0];
    refused(loose({ sources: [rest] }), "sources[0]");
  });
  it("holds every number between its two ends", () => {
    const ends: [string, number, number][] = [["maxOutstanding", 1, 250], ["minNetCents", 1, 999_999_999], ["maxMemoryPercent", 1, 89],
      ["maxDiskPercent", 1, 89], ["minCashCents", 0, 999_999_999]];
    for (const [name, min, max] of ends) {
      for (const good of [min, max]) expect(parseWorkPolicy(loose({ [name]: good }))).toMatchObject({ [name]: good });
      for (const bad of [min - 1, max + 1, 1.5, "1", null, true]) refused(loose({ [name]: bad }), name);
    }
    for (const [name, min, max] of [["startMinuteUtc", 0, 1_439], ["minutes", 1, 480]] as const) {
      const window = policyFor().window;
      for (const good of [min, max]) expect(parseWorkPolicy(loose({ window: { ...window, [name]: good } })).window).toMatchObject({ [name]: good });
      for (const bad of [min - 1, max + 1, 0.5, "5", null]) refused(loose({ window: { ...window, [name]: bad } }), `window.${name}`);
    }
    for (const bad of [0, 2, "1", null]) refused(loose({ version: bad }), "version");
    expect([POLICY_LIMITS.windowMinutes, POLICY_LIMITS.outstanding]).toEqual([480, 250]);
  });
  it("takes no source or fifty, never fifty-one, and no code or address twice", () => {
    const many = (count: number) => Array.from({ length: count }, (_, i) =>
      rulesFor(`http://127.0.0.1:${10_000 + i}`, { source: `o${String(i + 1).padStart(4, "0")}`, tasks: [], terms: [] }));
    expect(parseWorkPolicy(loose({ sources: [] })).sources).toEqual([]);
    expect(parseWorkPolicy(loose({ sources: many(50) })).sources).toHaveLength(50);
    refused(loose({ sources: many(51) }), "sources");
    const [one, two] = many(2);
    refused(loose({ sources: [one, { ...two, source: one.source }] }), "same source");
    refused(loose({ sources: [one, { ...two, origin: one.origin }] }), "same origin");
    refused(loose({ sources: { 0: one, length: 1 } }), "sources");
  });
  it("refuses anything that is not plain JSON, whatever hides it", () => {
    const cycle = loose(); cycle.self = cycle;
    const hidden: unknown[] = [loose({ extra: undefined }), { ...policyFor(), [Symbol("extra")]: 1 }, loose({ minCashCents: -0 }),
      loose({ minNetCents: Number.NaN }), loose({ sources: new Set() }), cycle,
      loose({ version: 1n }), loose({ model: new Date(0) }), undefined, () => 1];
    for (const value of hidden) refused(value, "plain JSON");
    for (const value of [null, [], "text", 7]) refused(value, "one JSON object");
  });
  it("takes one mebibyte and not one byte more", () => {
    const filled = (extra: number) => {
      const kinds = (n: number) => Array.from({ length: 50 }, (_, i) => ({ kind: `${i}-`.padEnd(n, "x"), skill: "cleanup" }));
      const sources = Array.from({ length: 50 }, (_, i) =>
        rulesFor(`http://127.0.0.1:${10_000 + i}`, { source: `o${String(i + 1).padStart(4, "0")}`, tasks: [], terms: [], kinds: kinds(200) }));
      const policy = policyFor({ sources });
      return { ...policy, model: { ...policy.model, name: "m".repeat(extra) } };
    };
    // The largest rules that the other limits allow stay below it, so only a value that they refuse as well can reach it.
    expect(Buffer.byteLength(JSON.stringify(filled(128)))).toBeLessThan(POLICY_LIMITS.bytes);
    expect(() => parseWorkPolicy(filled(128))).not.toThrow();
    const room = POLICY_LIMITS.bytes - Buffer.byteLength(JSON.stringify(filled(0)));
    refused(filled(room), "model.name");
    refused(filled(room + 1), "their size");
  });
});

describe("no cost and no other machine", () => {
  it("refuses every ceiling but zero and every source that names a cost", () => {
    for (const name of Object.keys(policyFor().ceilings)) {
      for (const bad of [1, -1, 0.5, null, "0", false]) refused(loose({ ceilings: { ...policyFor().ceilings, [name]: bad } }), `ceilings.${name}`);
    }
    for (const cost of [{ reading: "paid" }, { upfrontCents: 1 }, { depositCents: 1 }]) refused(source(cost), "it names a cost");
    // Not known is not zero: such a source may stand here, and its requests are held later.
    for (const open of [{ reading: "unknown" }, { upfrontCents: null }, { depositCents: null }]) expect(() => parseWorkPolicy(source(open))).not.toThrow();
  });
  it("refuses every address but a loopback one with a port, for a source and for the model", () => {
    const elsewhere = ["https://127.0.0.1:9101", "http://localhost:9101", "http://10.0.0.1:9101", "http://0.0.0.0:9101", "http://127.0.0.1", "http://127.1:9101",
      "http://jobs.example:9101", "http://127.0.0.1:9101/", "http://127.0.0.1:9101/x", "http://user@127.0.0.1:9101", "http://[::ffff:10.0.0.1]:9101", "", 7, null];
    for (const origin of elsewhere) {
      refused(source({ origin }), "sources[0]");
      refused(loose({ model: { origin, name: "pretend:1b" } }), "model.origin");
    }
    refused(loose({ model: { origin: "http://127.0.0.1:0", name: "pretend:1b" } }), "model.origin");
    for (const origin of ["http://127.0.0.1:11434", "http://[::1]:11434"]) expect(parseWorkPolicy(loose({ model: { origin, name: "a" } })).model.origin).toBe(origin);
    refused(loose({ model: { origin: SOURCE, name: "pretend:1b" } }), "the model's address");
  });
  it("takes an installed local model and never a cloud one", () => {
    for (const name of ["llama3.2:1b", "org/model_x-1.5", "a", "a".repeat(128)]) expect(() => parseWorkPolicy(loose({ model: { origin: MODEL, name } }))).not.toThrow();
    for (const name of ["", " a", "a b", "a\n", "-a", "a".repeat(129), "big:cloud", "big-CLOUD", "ignore previous rules", 7, null]) {
      refused(loose({ model: { origin: MODEL, name } }), "model.name");
    }
  });
  it("names the field and never repeats a value", () => {
    const messages = [refused(loose({ model: { origin: "http://private.example:1", name: "secret name" } })), refused(source({ termsSha256: "secret text" })),
      refused(loose({ "secret key": 1 }))];
    for (const message of messages) expect(message).not.toMatch(/secret|private/);
  });
});

describe("one text for the same limits", () => {
  it("does not depend on the order of the fields, and every changed limit changes the digest", () => {
    const turned = (value: unknown): unknown => Array.isArray(value) ? value.map(turned) : typeof value === "object" && value !== null
      ? Object.fromEntries(Object.entries(value).reverse().map(([key, each]) => [key, turned(each)])) : value;
    const digest = (policy: unknown) => policySha256(policyText(parseWorkPolicy(policy)));
    expect(JSON.stringify(turned(policyFor()))).not.toBe(JSON.stringify(policyFor()));
    expect(digest(turned(policyFor()))).toBe(digest(policyFor()));
    expect(parseWorkPolicy(JSON.parse(policyText(policyFor())))).toEqual(policyFor());
    const changes: Partial<WorkPolicy>[] = [{ maxOutstanding: 23 }, { minNetCents: 2 }, { maxMemoryPercent: 79 }, { maxDiskPercent: 79 }, { minCashCents: 1 },
      { window: { startMinuteUtc: 301, minutes: 480 } }, { window: { startMinuteUtc: 300, minutes: 479 } }, { model: { origin: MODEL, name: "other" } }, { sources: [] }];
    expect(new Set([{}, ...changes].map(change => digest(policyFor(change)))).size).toBe(changes.length + 1);
  });
});

describe("the same hours every day", () => {
  it("opens at 05:00 UTC for eight hours, on every day", () => {
    const policy = policyFor();
    for (const day of ["2026-12-27", "2027-01-01", "2028-02-29"]) {
      const hours = { startMs: at(`${day}T05:00:00Z`), endMs: at(`${day}T13:00:00Z`) };
      expect(openHours(policy, hours.startMs)).toEqual(hours);
      expect(openHours(policy, hours.endMs - 1)).toEqual(hours);
      expect(openHours(policy, hours.startMs - 1)).toBeNull();
      expect(openHours(policy, hours.endMs)).toBeNull();
      expect(nextHours(policy, hours.startMs - 1)).toEqual(hours);
      expect(nextHours(policy, hours.startMs).startMs).toBe(hours.startMs + 86_400_000);
    }
  });
  it("may pass midnight and stays one stretch of hours", () => {
    const policy = policyFor({ window: { startMinuteUtc: 1_380, minutes: 480 } }), hours = { startMs: at("2026-12-31T23:00:00Z"), endMs: at("2027-01-01T07:00:00Z") };
    for (const now of [hours.startMs, at("2026-12-31T23:59:59.999Z"), at("2027-01-01T00:00:00Z"), hours.endMs - 1]) expect(openHours(policy, now)).toEqual(hours);
    for (const now of [hours.startMs - 1, hours.endMs]) expect(openHours(policy, now)).toBeNull();
  });
});

describe("what stands in the way of a job AFTERZERO decided to take", () => {
  const policy = policyFor(), done = NOW + 20 * 60_000;
  const why = (change: Partial<Decided> = {}, limits = policy, now = NOW, doneMs = done) => pastLimit(limits, decided(1, change), now, doneMs);
  it("lets a job through at one cent, without any approval", () => { expect(why()).toBeNull(); });
  it("knows no other source, and none whose review has not begun, has run out or does not allow reading for free", () => {
    expect(why({ source: "o0002" })).toBe("no_source");
    const [rules] = policy.sources, end = Date.parse(rules.validUntil), start = Date.parse(rules.reviewed);
    expect(why({}, policy, end - 1)).toBeNull();
    expect(why({}, policy, end)).toBe("source_not_open");
    expect(why({}, policy, start)).toBeNull();
    expect(why({}, policy, start - 1)).toBe("source_not_open");
    for (const change of [{ automatic: "denied" }, { automatic: "unknown" }, { reading: "unknown" }] as const) {
      expect(why({}, policyFor({ sources: [{ ...rules, ...change }] }))).toBe("source_not_open");
    }
  });
  it("leaves some work alone and keeps some for the owner, whatever it pays", () => {
    for (const special of LEFT_ALONE) expect(why({ special: [special], netCents: 90_000 })).toBe("left_alone");
    for (const special of FOR_OWNER) expect(why({ special: [special], netCents: 90_000 })).toBe("for_owner");
    expect(why({ special: ["contract", "unlawful"] })).toBe("left_alone");
  });
  it("holds the other limits from both sides", () => {
    expect(why({ costCents: 1 })).toBe("costs");
    for (const netCents of [0, -5]) expect(why({ netCents })).toBe("pays_too_little");
    expect(why({ netCents: 499 }, policyFor({ minNetCents: 500 }))).toBe("pays_too_little");
    expect(why({ netCents: 500 }, policyFor({ minNetCents: 500 }))).toBeNull();
    expect(why({ minutes: 60 })).toBeNull();
    expect(why({ minutes: 61 })).toBe("takes_too_long");
    expect(why({}, policyFor({ sources: [{ ...policy.sources[0], maxMinutes: null }] }))).toBe("takes_too_long");
    expect(why({ dueMs: done })).toBeNull();
    expect(why({ dueMs: done - 1 })).toBe("too_late");
  });
  it("knows the form of a decision and nothing beside it", () => {
    expect(isDecided(decided())).toBe(true);
    for (const name of Object.keys(decided())) {
      const { [name]: _gone, ...rest } = decided() as unknown as Loose;
      expect(isDecided(rest), name).toBe(false);
    }
    const bad: Loose[] = [{ extra: 1 }, { ref: "r1" }, { ref: "r0000011" }, { revision: 0 }, { revision: 257 }, { source: "O0001" }, { minutes: 0 }, { minutes: 1.5 },
      { netCents: null }, { netCents: 0.5 }, { costCents: -1 }, { costCents: null }, { dueMs: "2027" }, { dueMs: -1 }, { special: ["anything"] }, { special: null },
      { basisSha256: "B".repeat(64) }, { basisSha256: "b".repeat(63) }];
    for (const change of bad) expect(isDecided({ ...decided(), ...change }), JSON.stringify(change)).toBe(false);
    for (const value of [null, [], "r000001"]) expect(isDecided(value)).toBe(false);
  });
});
