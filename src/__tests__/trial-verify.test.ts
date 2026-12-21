import { expect, it, vi } from "vitest";
import { cleanOrders, type Candidate } from "../economy/cleanup.js";
import { ORACLE, syntheticOrders } from "../economy/orders.js";
import { auditOrders, verifyOrders } from "../economy/verify.js";
import * as isolation from "../economy/isolate.js";

const source = syntheticOrders();
const files: Candidate = JSON.parse(cleanOrders(source));
const corrupted = (changes: Partial<Candidate>, second?: string) => {
  const altered = { ...files, ...changes };
  expect(altered).not.toEqual(files);
  return () => auditOrders(JSON.stringify({ source, files: altered, second: second ?? altered.cleaned }));
};

it("independently checks every key, destination, value, reason and control in fresh processes", () => {
  const result = verifyOrders(source, files);
  expect({ ...result, sourceSha256: ORACLE.sourceSha256 }).toMatchObject(ORACLE);
  expect(result).toMatchObject({ orders: 274, normalizedLines: 794,
    conflictFields: { order_date: 5, region: 5, units: 10, unit_price_usd: 5 },
    invalidFields: { order_date: 6, unit_price_usd: 6, line_no: 3, order_id: 3 },
    normalizedFields: { sku: 410, order_date: 545, unit_price_usd: 739 },
  });
  expect(Object.values(result.normalizedFields).reduce((a, b) => a + b)).toBe(4506);
});

it.each<[keyof Candidate, string, string]>([
  ["cleaned", "Cotton tote", "Cotton bag"], ["cleaned", "Cotton tote", "=1+3"],
  ["cleaned", "4.50", "4.51"], ["cleaned", "4.50", "4.5"],
  ["cleaned", "2024-02-20", "2024-02-30"], ["cleaned", "ORD-012020,1", "ORD-012020,3"],
  ["cleaned", "line_no", "id"], ["cleaned", "North", '"North"'], ["cleaned", "\r\n", "\n"],
  ["accounting", "1,ORD-012020:1", "2,ORD-012020:1"], ["accounting", "kept,1,1", "kept,2,1"],
  ["accounting", "duplicate", "kept"], ["accounting", "first_agreement", "unique"],
  ["accounting", "conflict,,,22", "duplicate,7,7,22"], ["accounting", "line_no|", ""],
  ["exceptions", "invalid_member", "value_disagreement"], ["exceptions", "22,ORD-012276", "95,ORD-012276"],
  ["exceptions", "See kept source", "Send immediately"], ["exceptions", "See kept source", " @unsafe"],
  ["exceptions", "order_date: 2024-02-06", "order_date: 2024-05-02"],
])("blocks mutation %# in %s even if the second pass agrees", (file, old, replacement) => {
  expect(corrupted({ [file]: files[file].replace(old, replacement) })).toThrow();
});

it.each<keyof Candidate>(["cleaned", "accounting", "exceptions"])("detects losses, insertions and swaps in %s", file => {
  const [header, a, b, ...others] = files[file].split("\r\n");
  for (const head of [[a], [a, b, a], [b, a], [a, a]]) {
    expect(corrupted({ [file]: [header, ...head, ...others].join("\r\n") })).toThrow();
  }
});

it("blocks second-pass drift, changed input, hidden extras and framing damage", () => {
  expect(() => auditOrders(JSON.stringify({ source, files, second: files.cleaned + "x" }))).toThrow();
  expect(() => auditOrders(JSON.stringify({ source: source.replace('"', ""), files, second: files.cleaned }))).toThrow();
  expect(() => verifyOrders(source.replace("tote", "case"), files)).toThrow("No review package");
  expect(() => verifyOrders(source, { ...files, extra: "unverified" } as Candidate)).toThrow("No review package");
  expect(() => verifyOrders(source, { ...files, cleaned: files.cleaned.replace("7.50", "7.51") })).toThrow("No review package");
});

it("does not accept a purported pass or partial controls in place of the oracle", () => {
  const stage = vi.spyOn(isolation, "runStage");
  try {
    for (const claimed of [{ passed: true }, { ...ORACLE, units: 0 }, { ...ORACLE, identical: 29 }]) {
      stage.mockReturnValueOnce(JSON.stringify(files)).mockReturnValueOnce(JSON.stringify(claimed));
      expect(() => verifyOrders(source, files)).toThrow("No review package");
    }
  } finally { stage.mockRestore(); }
});
