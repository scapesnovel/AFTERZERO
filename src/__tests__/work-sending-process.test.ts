/** Real kills between the steps of one sending (E4f.2). The program itself runs as a process of its own and is killed with SIGKILL at each place where it can stand; what it finds at the next start is
 * what the plan says, and the customer gets one package. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkRegistry } from "../economy/work/protected-store.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
let s: Awaited<ReturnType<typeof sendingWorld>>, w: typeof s["w"], service: typeof s["service"];
beforeEach(async () => { s = await sendingWorld(); ({ w, service } = s); w.limits({}, { maxMemoryPercent: 89, maxDiskPercent: 89 }); });
afterEach(() => s.close());
const url = (file: string) => JSON.stringify(fileURLToPath(new URL(file, import.meta.url)));
type Step = "file" | "before the note" | "noted" | "at the service" | "reply" | "before the receipt" | "receipt" | "answer" | null;
/** `deliver-once` a quarter of an hour later, with the clock of this test and one user standing in for two. It kills itself at `step`, or the service kills it. */
async function program(step: Step): Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string; err: string }> {
  w.later(15); const config = path.join(w.root, "config.json"); fs.writeFileSync(config, JSON.stringify({ version: 1, ...w.place }), { mode: 0o600 }); w.registry.close();
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import fs from "node:fs"; const real = fs.lstatSync, began = performance.now(), at = ${w.now.ms}, step = ${JSON.stringify(step)};
    fs.lstatSync = (file, options) => { const stat = real(file, options); if (stat && file === ${JSON.stringify(w.file)}) stat.uid = ${w.place.modelUid}; return stat; };
    Date.now = () => at + Math.floor(performance.now() - began);
    const here = name => { if (step && name === step) process.kill(process.pid, "SIGKILL"); };
    const { WorkRegistry } = await import(${url("../economy/work/protected-store.ts")}), { SentFiles } = await import(${url("../economy/work/sent-files.ts")}), { GuardedOrigin } = await import(${url("../net/guarded-call.ts")});
    const around = (kind, name, before, after) => { const own = kind.prototype[name]; kind.prototype[name] = function (...given) { here(before); const made = own.apply(this, given); if (made instanceof Promise) return made.then(value => { here(after(given[0])); return value; }); here(after(given[0])); return made; }; };
    around(SentFiles, "write", null, () => "file"); around(WorkRegistry, "startSending", "before the note", () => "noted"); around(WorkRegistry, "settleSending", "before the receipt", () => "receipt");
    around(GuardedOrigin, "call", null, call => call.method === "POST" ? "reply" : call.path.startsWith("/v1/deliveries") ? "answer" : "");
    process.argv.splice(1, process.argv.length, "main", "deliver-once", ${JSON.stringify(config)}, ${JSON.stringify(w.file)}); await import(${url("../economy/work/main.ts")});`], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  if (step === "at the service") service.turn = () => { child.kill("SIGKILL"); return "lose"; };
  let out = "", err = ""; child.stdout.on("data", chunk => { out += String(chunk); }); child.stderr.on("data", chunk => { err += String(chunk); });
  try { return { ...await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(done => child.once("close", (code, signal) => done({ code, signal }))), out, err }; }
  finally { service.turn = () => null; w.later(1); w.registry = WorkRegistry.open(w.place); } // Its clock went on while it ran.
}

it("delivers a finished job, and the next start finds nothing more to do", async () => {
  await s.next(ad(1)); const first = await program(null); expect(first, first.err).toMatchObject({ code: 0, signal: null, err: "" }); expect(first.out).toContain('"sending":{"sent":1,"delivered":1,'); expect(first.out).not.toMatch(/job-1|ORD-/); expect(s.course()).toEqual(["sending", "delivered"]); expect(s.files()).toHaveLength(1);
  const second = await program(null); expect(second.out).not.toContain('"sending"'); expect(service.posts).toHaveLength(1);
}, 30_000);
it.each<[Exclude<Step, null>, { course: string[]; files: number; there: number; posts: number; text: boolean; ends: string[] }]>([
  ["file", { course: [], files: 1, there: 0, posts: 1, text: true, ends: ["sending", "delivered"] }],
  ["before the note", { course: [], files: 1, there: 0, posts: 1, text: true, ends: ["sending", "delivered"] }],
  ["noted", { course: ["sending"], files: 1, there: 0, posts: 1, text: true, ends: ["sending", "absent:not_there", "sending", "delivered"] }],
  ["at the service", { course: ["sending"], files: 1, there: 1, posts: 1, text: true, ends: ["sending", "delivered"] }],
  ["reply", { course: ["sending"], files: 1, there: 1, posts: 1, text: true, ends: ["sending", "delivered"] }],
  ["before the receipt", { course: ["sending"], files: 1, there: 1, posts: 1, text: true, ends: ["sending", "delivered"] }],
  ["receipt", { course: ["sending", "delivered"], files: 1, there: 1, posts: 1, text: false, ends: ["sending", "delivered"] }],
])("killed at this step: %s", async (step, { course, files, there, posts, text, ends }) => {
  await s.next(ad(1)); const killed = await program(step); expect(killed.signal, killed.err).toBe("SIGKILL"); expect(s.course()).toEqual(course); expect(s.files()).toHaveLength(files); expect(service.kept.size).toBe(there); expect(w.registry.waiting()).toHaveLength(text ? 1 : 0);
  await s.next(ad(1)); await s.next(ad(1)); expect(s.course()).toEqual(ends); expect(service.posts).toHaveLength(posts); expect(service.kept.size).toBe(1); expect(w.registry.waiting()).toEqual([]); expect(s.files()).toHaveLength(1);
}, 30_000);
it.each<["answer" | "before the receipt" | "receipt", string[]]>([["answer", ["sending"]], ["before the receipt", ["sending"]], ["receipt", ["sending", "delivered"]]])("killed while it learns what became of an open one: %s", async (step, course) => {
  await s.next(ad(1)); service.turn = () => "lose"; await s.next(ad(1)); const killed = await program(step); expect(killed.signal, killed.err).toBe("SIGKILL"); expect(s.course()).toEqual(course); await s.next(ad(1)); expect(s.course()).toEqual(["sending", "delivered"]); expect(service.posts).toHaveLength(1);
}, 30_000);
