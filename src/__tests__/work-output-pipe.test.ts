import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, type ChildProcess } from "node:child_process";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { parseWorkCommand, runWorkCommand } from "../economy/work/owner.js";
import { policyFor } from "./work-policy-fixture.js";
import { openRules } from "./work-ads-fixture.js";
import { pretendSource } from "./work-source-server.js";

let root: string, file: string, config: string, uid: number;
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendSource>>;
const children: ChildProcess[] = [], sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
const put = (name: string, value: unknown) => { const target = path.join(root, name); fs.writeFileSync(target, JSON.stringify(value), { mode: 0o600 }); return target; };
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-output-")));
  const home = path.join(root, "home"); fs.mkdirSync(home); vi.stubEnv("HOME", home);
  file = path.join(root, "state.db"); const state = createDatabase(file); getOrCreateLocalIdentity(state); state.close();
  uid = process.getuid!() + 1;
  config = put("config.json", { version: 1, root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: uid });
  source = await pretendSource(() => ({ requests: [], next: null }));
  model = await pretendSource(() => ({ choices: [{ message: { content: "{}" } }] }));
  const now = Date.now(), minute = (value: number) => new Date(value).toISOString().slice(0, 16) + "Z";
  const limits = policyFor({
    sources: [openRules(source.origin, { reviewed: minute(now - 86_400_000), validUntil: minute(now + 86_400_000) })],
    model: { origin: model.origin, name: "pretend:1b" },
    window: { startMinuteUtc: (Math.floor(now / 60000) - 60 + 1440) % 1440, minutes: 480 },
    maxMemoryPercent: 89, maxDiskPercent: 89,
  });
  for (const args of [["init", config], ["limits", config, put("limits.json", limits)], ["enable", config]]) await runWorkCommand(parseWorkCommand(args));
});
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL"); await new Promise<void>(done => child.once("close", () => done()));
    }
  }
  await source.close(); await model.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
function program() {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import fs from "node:fs"; const real = fs.lstatSync;
    fs.lstatSync = (file, options) => { const stat = real(file, options); if (file === ${JSON.stringify(file)}) stat.uid = ${uid}; return stat; };
    process.argv.splice(1, process.argv.length, "main", "run", ${JSON.stringify(config)}, ${JSON.stringify(file)});
    await import(${JSON.stringify(fileURLToPath(new URL("../economy/work/main.ts", import.meta.url)))});`], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child); let stderr = "";
  child.stderr.on("data", chunk => { stderr += String(chunk); });
  const gone = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(done => child.once("close", (code, signal) => done({ code, signal })));
  return { child, gone, error: () => stderr };
}

it("keeps running after writing to a pipe without any reader, then obeys SIGTERM without a raw error", async () => {
  const process = program(); process.child.stdout!.destroy();
  for (let n = 0; n < 2_000 && !source.calls.length && process.child.exitCode === null; n++) await sleep(10); // A busy machine needs seconds to start it.
  expect(source.calls).toHaveLength(1); await sleep(300);
  expect(process.child.exitCode, process.error()).toBeNull();
  process.child.kill("SIGTERM"); expect(await process.gone).toEqual({ code: 0, signal: null }); expect(process.error()).toBe("");
});
it("handles the head -1 case: the first line is read but final output has no reader", async () => {
  const process = program();
  await new Promise<void>(done => process.child.stdout!.once("data", () => { process.child.stdout!.destroy(); done(); }));
  process.child.kill("SIGTERM"); expect(await process.gone).toEqual({ code: 0, signal: null }); expect(process.error()).toBe("");
});
