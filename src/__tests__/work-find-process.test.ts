import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { checkReads } from "../economy/work/reads.js";
import { listed, pretendSource } from "./work-source-server.js";

let home: string, file: string, state: ReturnType<typeof createDatabase>;
let source: Awaited<ReturnType<typeof pretendSource>>;
const children: ChildProcessWithoutNullStreams[] = [], clock = Date.parse("2026-12-26T10:20Z");
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "find-process-")); file = join(home, "state.db");
  state = createDatabase(file); getOrCreateLocalIdentity(state);
  source = await pretendSource(cursor => ({ requests: [listed(cursor ?? "one", { input: cursor ?? "one" })], next: cursor === null ? "two" : null }));
});
afterEach(async () => {
  await Promise.all(children.splice(0).map(async child => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await once(child, "exit"); } }));
  await source.close(); state.close(); rmSync(home, { recursive: true, force: true });
});
function launch(at = clock, stop = "") {
  const child = spawn(process.execPath, ["--import", "tsx", "src/__tests__/work-find-child.ts", file, source.origin, String(at), stop],
    { stdio: ["pipe", "pipe", "pipe"] });
  children.push(child);
  let output = "", errors = "";
  child.stdout.on("data", (data: Buffer) => { output += data.toString(); });
  child.stderr.on("data", (data: Buffer) => { errors += data.toString(); });
  return {
    child,
    checkpoint: async () => { while (!output.includes(`CHECK ${stop}\n`)) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(errors || output);
      await Promise.race([once(child.stdout, "data"), once(child, "exit")]);
    } },
    done: async () => {
      if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
      if (child.exitCode !== 0) throw new Error(errors || `child ${child.signalCode}`);
      const line = output.split("\n").find(each => each.startsWith("RESULT "));
      if (!line) throw new Error(output);
      return JSON.parse(line.slice(7)) as { end: string; read: number | null; counts: { created: number } };
    },
  };
}
const total = (table: string) => state.raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get();

it("lets only one of two real programs start the same read", async () => {
  const a = launch(clock, "launch"), b = launch(clock, "launch");
  await Promise.all([a.checkpoint(), b.checkpoint()]);
  a.child.stdin.write("x"); b.child.stdin.write("x");
  const results = await Promise.all([a.done(), b.done()]);
  expect(results.map(r => r.end).sort()).toEqual(["complete", "too_early"]);
  expect(source.calls).toHaveLength(2); expect(total("work_requests")).toBe(2); expect(total("work_reads")).toBe(2);
});

it("a SIGSTOP process woken after a newer read sends and writes nothing", async () => {
  const old = launch(clock, "after-start"); await old.checkpoint(); old.child.kill("SIGSTOP");
  const newer = await launch(clock + 900_000).done();
  expect(newer.end).toBe("complete");
  const rows = total("work_reads"), calls = source.calls.length;
  old.child.kill("SIGCONT"); old.child.stdin.write("x");
  expect((await old.done()).end).toBe("superseded");
  expect(total("work_reads")).toBe(rows); expect(source.calls).toHaveLength(calls); expect(total("work_requests")).toBe(2);
});

it.each(["after-start", "before-page-1", "after-page-1", "before-page-2", "after-page-2", "before-end", "after-end"])(
  "real SIGKILL %s: restart at page one without a second job record", async stage => {
    const first = launch(clock, stage); await first.checkpoint();
    const exit = once(first.child, "exit"); first.child.kill("SIGKILL"); await exit;
    const committed = stage === "after-start" || stage === "before-page-1" ? 0 :
      stage === "after-page-1" || stage === "before-page-2" ? 1 : 2;
    expect(total("work_requests")).toBe(committed);
    // Decisions and the end marker commit together; killing before the end rolls them all back.
    expect(state.raw.prepare("SELECT state FROM work_events e WHERE sequence = (SELECT max(sequence) FROM work_events WHERE ref = e.ref) ORDER BY ref").pluck().all())
      .toEqual(Array.from({ length: committed }, () => stage === "after-end" ? "ready" : "received"));
    const before = source.calls.length;
    expect((await launch(clock).done()).end).toBe("too_early"); expect(source.calls).toHaveLength(before);
    expect((await launch(clock + 900_000).done()).end).toBe("complete");
    expect(source.calls.slice(before)).toEqual(["GET /v1/requests", "GET /v1/requests?cursor=two"]);
    expect(total("work_requests")).toBe(2);
    expect(state.raw.prepare("SELECT count(DISTINCT ref) FROM work_requests").pluck().get()).toBe(2);
    checkReads(state.raw);
  }, 15_000);
