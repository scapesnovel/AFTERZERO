/** RULE TWO, set by the owner on 27.12.2026 (HANDOFF.md, R45): AFTERZERO decides by itself. If a change makes one of these fail, the
 * change is wrong, not the test. Only the owner's yes, by name, changes this file. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseWorkPolicy } from "../economy/work/policy.js";
import { WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

let root: string, place: Place, registry: WorkRegistry | undefined;
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T05:00:00Z"));
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "owner-rules-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
});
afterEach(() => { registry?.close(); registry = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("rule two: no job waits for the owner", () => {
  it("stands where every new session reads first", () => {
    for (const file of ["AGENTS.md", "HANDOFF.md"]) expect(fs.readFileSync(file, "utf8"), file).toMatch(/RULE TWO.{0,40}AFTERZERO decides by itself/is);
    expect(fs.readFileSync("README.md", "utf8")).toContain("AFTERZERO decides by itself");
  });
  it("needs no list of approved jobs, wording, terms or customers in the owner's limits", () => {
    const limits = parseWorkPolicy(policyFor());
    expect(limits.sources.map(({ tasks, terms }) => [tasks, terms])).toEqual([[[], []]]);
    const names = JSON.stringify({ ...limits, sources: [] }).match(/"[A-Za-z0-9]+"(?=:)/g)!.join(" ");
    expect(names).not.toMatch(/approv|reviewed|wording|customer|task|terms|allowed/i);
  });
  it("lets AFTERZERO fill a whole day with jobs nobody has shown to the owner, for one cent each", () => {
    registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable();
    // From here on the owner does nothing.
    const jobs = Array.from({ length: 24 }, (_, i) => decided(i + 1, { netCents: 1, basisSha256: String(i % 10).repeat(64) }));
    for (const job of jobs) expect(registry.take([job])).toMatchObject({ taken: [{ ref: job.ref, netCents: 1 }] });
    expect(registry.status().taken.filter(job => job.counts)).toHaveLength(24);
  });
});
