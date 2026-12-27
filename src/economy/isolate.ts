/** Internal runner for audited, self-contained functions shipped with this build, never user code.
 * A child bounds faults in trusted code. Neither vm nor Node permissions isolate hostile programs.
 */
import { spawnSync } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { parse } from "node:path";

const MAX_BYTES = 1024 * 1024;
const MAX_SOURCE_BYTES = 48 * 1024;
const TIMEOUT_MS = 5_000;
const REFUSAL = "Local processing stage failed or exceeded its limits.";
/** The child said nothing: it could not start, ran out of time or was killed from outside. The same text may work at another moment. */
export class StageAway extends Error {}

// The program is build code, not a value received from a job. Only primitive text crosses the
// context boundary. Some TS loaders emit __name to preserve nested function names.
function bootstrap(stage: (text: string) => string): string {
  const source = Function.prototype.toString.call(stage);
  if (Buffer.byteLength(source) > MAX_SOURCE_BYTES) throw new Error();
  const program = `"use strict"; const __name = value => value; (${source})(input)`;
  return `
    const fs = require("node:fs");
    const vm = require("node:vm");
    const policy = process.permission;
    if (!policy || ["fs.read", "fs.write", "child", "worker"].some(key => policy.has(key))) process.exit(1);
    const globals = Object.create(null);
    globals.input = fs.readFileSync(0, "utf8");
    globals.console = undefined;
    const output = vm.runInNewContext(${JSON.stringify(program)}, globals, {
      timeout: 2500, contextCodeGeneration: { strings: false, wasm: false }, microtaskMode: "afterEvaluate"
    });
    if (typeof output !== "string" || !output || Buffer.byteLength(output) > ${MAX_BYTES} ||
        Buffer.from(output).toString() !== output) process.exit(1);
    process.stdout.write(output);
  `;
}

/** One process per stage, only stdin/stdout. Do not pass captures, imports or data as source. */
export function runStage(stage: (text: string) => string, text: string): string {
  let away = false;
  try {
    if (typeof text !== "string" || !text || text.length > MAX_BYTES || Buffer.byteLength(text) > MAX_BYTES ||
        Buffer.from(text).toString() !== text) throw new Error();
    const result = spawnSync(process.execPath, [
      "--experimental-permission", "--no-addons", "--no-warnings", "--disallow-code-generation-from-strings",
      "--max-old-space-size=48", "--max-semi-space-size=4", "-e", bootstrap(stage),
    ], {
      cwd: parse(process.execPath).root, env: {}, shell: false, stdio: "pipe", input: text,
      timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_BYTES,
    });
    // Too much output is the text's own doing, and so is a child that ended itself.
    away = result.error ? (result.error as NodeJS.ErrnoException).code !== "ENOBUFS" : result.signal === "SIGKILL" || result.signal === "SIGTERM";
    if (result.error || result.signal || result.status !== 0 || result.stderr.length ||
        !result.stdout.length || result.stdout.length > MAX_BYTES || !isUtf8(result.stdout)) throw new Error();
    return result.stdout.toString();
  } catch {
    throw away ? new StageAway(REFUSAL) : new Error(REFUSAL);
  }
}
