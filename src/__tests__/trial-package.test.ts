import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { buildReview, MAX_PACKAGE_BYTES } from "../economy/package.js";
import { cleanOrders } from "../economy/cleanup.js";
import { ORACLE, syntheticOrders } from "../economy/orders.js";
import { checks, qualitySheet } from "../economy/quality.js";
import * as verifier from "../economy/verify.js";
import * as isolation from "../economy/isolate.js";

function sha(data: Buffer | string) { return createHash("sha256").update(data).digest("hex"); }

/** Inspect the central directory, referenced local lengths and names, not just a magic prefix. */
function inspect(archive: Buffer) {
  const end = archive.length - 22;
  expect(archive.readUInt32LE(end)).toBe(0x06054b50);
  expect(archive.readUInt16LE(end + 10)).toBe(8);
  let at = archive.readUInt32LE(end + 16), local = 0;
  expect(archive.readUInt32LE(end + 12) + at).toBe(end);
  const first = at, files = new Map<string, string>();
  while (at < end) {
    expect(archive.readUInt32LE(at)).toBe(0x02014b50);
    expect(archive.readUInt32LE(at + 42)).toBe(local);
    expect(archive.readUInt32LE(local)).toBe(0x04034b50);
    expect(archive.readUInt16LE(local + 8)).toBe(0);
    expect(archive.readUInt32LE(at + 16)).toBe(archive.readUInt32LE(local + 14));
    const length = archive.readUInt32LE(at + 24);
    expect(archive.readUInt32LE(local + 18)).toBe(length);
    const n = archive.readUInt16LE(at + 28);
    const name = archive.toString("ascii", at + 46, at + 46 + n);
    expect(archive.toString("ascii", local + 30, local + 30 + n)).toBe(name);
    local += 30 + n;
    files.set(name, archive.toString("utf8", local, local + length));
    local += length;
    at += 46 + n;
  }
  expect(local).toBe(first);
  expect(at).toBe(end);
  return files;
}

it("ships only reproducible verified files, one manifest and no path or runtime identity", () => {
  const { archive, sha256 } = buildReview();
  expect(archive.length).toBeLessThan(MAX_PACKAGE_BYTES);
  expect(sha(archive)).toBe(sha256);
  expect(buildReview().archive.equals(archive)).toBe(true);
  const files = inspect(archive);
  expect([...files.keys()]).toEqual(["README.txt", "quality.html", "quality.json", "cleaned.csv",
    "exceptions.csv", "accounting.csv", "source.csv", "SHA256SUMS"]);
  const manifest = files.get("SHA256SUMS");
  files.delete("SHA256SUMS");
  expect(manifest).toBe([...files].map(([k, v]) => `${sha(v)}  ${k}\n`).join(""));
  expect(files.get("source.csv")).toBe(syntheticOrders());
  const candidate = JSON.parse(cleanOrders(syntheticOrders()));
  for (const key of ["cleaned", "exceptions", "accounting"]) expect(files.get(key + ".csv")).toBe(candidate[key]);
  const report = JSON.parse(files.get("quality.json")!);
  expect(report).toMatchObject({ cashSpentCents: 0, sourceSha256: ORACLE.sourceSha256, synthetic: true,
    status: "verified_for_review", evidence: { kept: 820, conflicts: 50, invalid: 30, duplicates: 100 }, checks });
  const html = qualitySheet(report.evidence);
  expect(html).toBe(files.get("quality.html"));
  for (const phrase of [...checks, "4,506 edits", "496,845.36", "4,100 units", "80 need a decision",
    "ORD-012276:3", "not", "No delivery", "25", "default-src 'none'"]) expect(html).toContain(phrase);
  expect(html).not.toMatch(/<script|https?:|file:|<iframe|<form|<img|url\(/i);
  expect(files.get("README.txt")).toContain("sha256sum -c SHA256SUMS");
});

it("returns no archive on a failed verification", () => {
  const gate = vi.spyOn(verifier, "verifyOrders").mockImplementationOnce(() => { throw new Error("refused"); });
  try { expect(() => buildReview()).toThrow("refused"); } finally { gate.mockRestore(); }
});

it("refuses corrupted results before adding any review markings", () => {
  const candidate = cleanOrders(syntheticOrders());
  const run = vi.spyOn(isolation, "runStage").mockReturnValueOnce(candidate.replace("4.50", "5.40"));
  try { expect(() => buildReview()).toThrow("No review package"); } finally { run.mockRestore(); }
});
