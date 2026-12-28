import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { WorkRegistry, requestWorkStop, type Place } from "../economy/work/protected-store.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";

let root: string, place: Place, registry: WorkRegistry;
const now = Date.parse("2026-12-28T05:00Z");
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-poll-")));
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place);
});
afterEach(() => { registry.close(); vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

it("checks all off reasons and ignores a backwards clock without weakening witness validation", () => {
  expect(registry.off()).toBe("new"); registry.setLimits(policyFor()); expect(registry.off()).toBe("new_limits");
  registry.enable(); expect(registry.off()).toBeNull();
  vi.mocked(Date.now).mockReturnValue(now - 86_400_000); expect(registry.status().off).toBe("clock"); expect(registry.off()).toBeNull();
  vi.mocked(Date.now).mockReturnValue(now); requestWorkStop(place); expect(registry.off()).toBe("stopped");
  const witness = fs.readFileSync(place.witness);
  fs.writeFileSync(place.witness, "foreign-private-value");
  expect(() => registry.off()).toThrow(); fs.writeFileSync(place.witness, witness);
});

it("measures the cheap look with 50 large sources, without reparsing their policy or changing history", () => {
  const sources = Array.from({ length: 50 }, (_, i) => rulesFor(`http://127.0.0.1:${10000 + i}`, {
    source: `o${String(i).padStart(4, "0")}`,
    kinds: Array.from({ length: 50 }, (_, n) => ({ kind: `${n}`.padEnd(200, "x"), skill: "cleanup" })),
    tasks: Array.from({ length: 50 }, (_, n) => ({ sha256: n.toString(16).padStart(64, "0"), minutes: 20 })),
    terms: [],
  }));
  const policy = policyFor({ sources }), bytes = Buffer.byteLength(JSON.stringify(policy));
  registry.setLimits(policy); registry.enable();
  const before = fs.readFileSync(place.witness), parse = vi.spyOn(JSON, "parse");
  const cheapStart = performance.now();
  for (let n = 0; n < 100; n++) expect(registry.off()).toBeNull();
  const cheapMs = performance.now() - cheapStart;
  expect(parse.mock.calls.every(([text]) => text.length < 1024)).toBe(true);
  const fullStart = performance.now();
  for (let n = 0; n < 10; n++) expect(registry.status().off).toBeNull();
  const fullMs = performance.now() - fullStart;
  expect(fs.readFileSync(place.witness)).toEqual(before); expect(bytes).toBeGreaterThan(800000);
  console.log(`50-source policy ${bytes} bytes: cheap off ${(cheapMs / 100).toFixed(3)} ms/look; full status ${(fullMs / 10).toFixed(3)} ms/look`);
}, 15000);
