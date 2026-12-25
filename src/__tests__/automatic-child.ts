/** A real automatic-payment service process for automatic-process.test.ts: the actual protected store and
 * releaser, a disposable key and the loopback pretend node only. AFTERZERO_TEST_COMPILED=1 loads the built
 * modules from dist/ instead of the sources. AFTERZERO_TEST_KILL_AT=<boundary> kills this process with
 * SIGKILL at that releaser boundary (a test-only crash, never configurable in the product). */
import { privateKeyToAccount } from "viem/accounts";

const compiled = process.env.AFTERZERO_TEST_COMPILED === "1";
const load = async <T>(module: string): Promise<T> =>
  await import(new URL(compiled ? `../../dist/${module}.js` : `../${module}.js`, import.meta.url).href) as T;
const settings = JSON.parse(process.env.AFTERZERO_TEST_SERVICE ?? "{}") as {
  protectedRoot: string; witness: string; stateDb: string; key: `0x${string}`; node: string; modelUid: number; pauseMs: number;
};
type Store = typeof import("../own-wallet/auto-store.js");
type Releaser = typeof import("../own-wallet/auto-releaser.js");
type Node = typeof import("../own-wallet/node.js");
type State = typeof import("../state/database.js");
const { AutomaticStore } = await load<Store>("own-wallet/auto-store");
const { AutomaticReleaser } = await load<Releaser>("own-wallet/auto-releaser");
const { connectNode } = await load<Node>("own-wallet/node");
const { createDatabase } = await load<State>("state/database");

const store = new AutomaticStore(settings.protectedRoot, settings.witness, { modelUid: settings.modelUid, repairWitness: true });
const state = createDatabase(settings.stateDb);
const killAt = process.env.AFTERZERO_TEST_KILL_AT;
const releaser = new AutomaticReleaser(store, state.raw, privateKeyToAccount(settings.key), connectNode(new URL(settings.node)),
  boundary => { if (boundary === killAt) process.kill(process.pid, "SIGKILL"); });
process.stdout.write(`${JSON.stringify({ started: true, repairedWitness: store.repairedWitness })}\n`);
let tick = 0;
for (;;) {
  const released = await releaser.runOnce();
  process.stdout.write(`${JSON.stringify({ tick: ++tick, released, policy: store.policy() })}\n`);
  if (store.policy().ownerStop) break;
  await new Promise(resolve => setTimeout(resolve, settings.pauseMs));
  store.clockCheck();
}
releaser.close(); state.close(); store.close();
process.stdout.write(`${JSON.stringify({ ended: "owner stop" })}\n`);
