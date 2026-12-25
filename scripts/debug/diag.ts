/**
 * Purpose: diagnose one soak seed (src/__tests__/soak-world.ts) by logging every call of the protected store's
 * remapMirror, mirrorTrouble, hold and freshProjection, and any refused beginSigning, next to the world's own log.
 * Observation only. Introduced with AP1f.6a (25.12.2026) while tracing F10 and F11. Pretend node and money only.
 * Run: node --import tsx scripts/debug/diag.ts <seed>
 */
import { createRequire, syncBuiltinESMExports } from "node:module";
const timers = createRequire(import.meta.url)("node:timers/promises") as { setTimeout: (...a: unknown[]) => Promise<unknown> };
timers.setTimeout = async () => undefined; syncBuiltinESMExports();
const { AutomaticStore } = await import("../../src/own-wallet/auto-store.js");
const { runSoak } = await import("../../src/__tests__/soak-world.js");
const proto = AutomaticStore.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const name of ["remapMirror", "mirrorTrouble", "hold", "beginSigning", "freshProjection"]) {
  const original = proto[name];
  proto[name] = function (this: unknown, ...args: unknown[]) {
    try { const r = original.apply(this, args); if (name !== "beginSigning") process.stderr.write(`[diag] ${name}(${JSON.stringify(args)})\n`); return r; }
    catch (e) { process.stderr.write(`[diag] ${name}(${JSON.stringify(args)}) threw ${(e as Error).message}\n`); throw e; }
  };
}
const r = await runSoak({ seed: Number(process.argv[2]), log: l => process.stderr.write(`[w] ${l}\n`) });
console.log(JSON.stringify(r.violations));
