/** A real process that opens one protected store as its writer and holds it until killed
 * (automatic-lock.test.ts). Disposable directories only. */
const settings = JSON.parse(process.env.AFTERZERO_TEST_HOLD ?? "{}") as { kind: "payments" | "accounts"; root: string; witness: string; modelUid: number };
if (settings.kind === "payments") {
  const { AutomaticStore } = await import("../own-wallet/auto-store.js");
  new AutomaticStore(settings.root, settings.witness, { modelUid: settings.modelUid, repairWitness: true });
} else {
  const { AccountStore } = await import("../accounts/store.js");
  new AccountStore(settings.root, settings.witness, { modelUid: settings.modelUid, repairWitness: true });
}
process.stdout.write("held\n");
setInterval(() => {}, 60_000);
