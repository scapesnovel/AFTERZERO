/** E4c.3d: a stage that could not run says nothing about its text. A stage that ran and gave no usable answer says that it does not fit. */
import type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { runStage, StageAway } from "../economy/isolate.js";

const world = vi.hoisted(() => ({ change: null as null | ((run: (options?: object) => object) => object) }));
vi.mock("node:child_process", async load => {
  const real = await load<typeof import("node:child_process")>();
  return { ...real, spawnSync: (file: string, args: string[], options: SpawnSyncOptions) => {
    const run = (more: object = {}) => real.spawnSync(file, args, { ...options, ...more });
    return world.change ? world.change(run) : run();
  } };
});
const echo = (text: string): string => text, refusal = "Local processing stage failed or exceeded its limits.";
const ended = (change: Partial<SpawnSyncReturns<Buffer>> & { error?: Error }) => () => ({ pid: 1, output: [], stdout: Buffer.from(""), stderr: Buffer.from(""), status: null, signal: null, ...change });
const failed = (code: string) => Object.assign(new Error(code), { code });
/** What the stage throws. */
const thrown = (stage = echo): Error => { try { runStage(stage, "x"); } catch (error) { return error as Error; } throw new Error("It did not fail."); };
afterEach(() => { world.change = null; });

it.each<[string, () => object]>([["no room for a process", ended({ error: failed("EAGAIN") })], ["no memory", ended({ error: failed("ENOMEM") })], ["out of time", ended({ error: failed("ETIMEDOUT"), signal: "SIGKILL" })],
  ["killed by the machine", ended({ signal: "SIGKILL" })], ["told to end", ended({ signal: "SIGTERM" })]])("says nothing about the text: %s", (_what, end) => {
  world.change = end; const error = thrown(); expect(error).toBeInstanceOf(StageAway); expect(error.message).toBe(refusal);
});
it.each<[string, () => object]>([["too much output", ended({ error: failed("ENOBUFS"), signal: "SIGKILL" })], ["an end of its own", ended({ status: 1 })], ["out of its own memory", ended({ signal: "SIGABRT" })],
  ["no output", ended({ status: 0 })], ["a complaint", ended({ status: 0, stdout: Buffer.from("x"), stderr: Buffer.from("warning") })]])("does not fit: %s", (_what, end) => {
  world.change = end; const error = thrown(); expect(error).not.toBeInstanceOf(StageAway); expect(error.message).toBe(refusal);
});
it("tells the two apart with real processes", () => {
  world.change = run => run({ timeout: 1 }); expect(thrown()).toBeInstanceOf(StageAway);
  world.change = null; expect(thrown(() => { throw new Error("no"); })).not.toBeInstanceOf(StageAway); expect(thrown(() => "x".repeat(1_048_577))).not.toBeInstanceOf(StageAway); expect(runStage(echo, "next")).toBe("next");
});
it("does not take a text it refuses for a tool that is away", () => {
  for (const text of ["", "\uD800", "x".repeat(1_048_577)]) { try { runStage(echo, text); throw new Error("It did not fail."); } catch (error) { expect(error).not.toBeInstanceOf(StageAway); expect((error as Error).message).toBe(refusal); } }
});
