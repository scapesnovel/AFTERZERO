/**
 * Purpose: run the AP1f.6 lifelike soak of the automatic payment service (src/__tests__/soak-world.ts) for any
 * seeds and any length on a workbench, several seeds side by side. Introduced with AP1f.6a (25.12.2026).
 * Pretend node on loopback, disposable keys, pretend money only. Read-only towards everything outside its
 * own temporary folders.
 * Run:   node --import tsx scripts/debug/ap1f-soak.ts [--seeds 1-60] [--days N] [--jobs 8] [--steady] [--verbose]
 *        --steady: the service never rests, it ticks through every quiet hour (slower, closer to a real run).
 * Prints one line per seed (violations and counts) and exits 1 if any seed has a violation.
 */
import { spawn } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
function seeds(text: string): number[] {
  return text.split(",").flatMap(part => {
    const [from, to] = part.split("-").map(Number);
    return Array.from({ length: (to ?? from) - from + 1 }, (_, i) => from + i);
  });
}
const days = option("days", ""), jobs = Number(option("jobs", "1")), verbose = args.includes("--verbose"), steady = args.includes("--steady");
const one = option("one", "");

if (one) {
  // The node client's waits between retries (1, 3 and 9 seconds) are not what the soak is about: simulated
  // time is. The same as the suite's mock of node:timers/promises.
  const timers = createRequire(import.meta.url)("node:timers/promises") as { setTimeout: (...a: unknown[]) => Promise<unknown> };
  timers.setTimeout = async () => undefined;
  syncBuiltinESMExports();
  const { runSoak } = await import("../../src/__tests__/soak-world.js");
  const started = performance.now();
  const result = await runSoak({ seed: Number(one), days: days ? Number(days) : undefined, rests: steady ? false : undefined, log: verbose ? line => process.stderr.write(`[${one}] ${line}\n`) : undefined });
  process.stdout.write(`${JSON.stringify({ ...result, seconds: Math.round((performance.now() - started) / 100) / 10 })}\n`);
  process.exit(result.violations.length ? 1 : 0);
}

const queue = seeds(option("seeds", "1-6"));
let failed = 0, running = 0;
const results: string[] = [];
await new Promise<void>(done => {
  const next = () => {
    if (!queue.length && !running) return done();
    while (running < jobs && queue.length) {
      const seed = queue.shift()!; running++;
      const child = spawn(process.execPath, ["--import", "tsx", import.meta.filename, "--one", String(seed), ...(days ? ["--days", days] : []), ...(steady ? ["--steady"] : []),
        ...(verbose ? ["--verbose"] : [])], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      child.stdout.on("data", chunk => { out += chunk; });
      child.on("close", code => {
        running--;
        if (code !== 0) failed++;
        const line = out.trim() || `{"seed":${seed},"crashed":${code}}`;
        results.push(line); process.stdout.write(`${line}\n`);
        next();
      });
    }
  };
  next();
});
process.stdout.write(`${results.length} seeds, ${failed} with violations or crashes\n`);
process.exit(failed ? 1 : 0);
