/** Private operator/service entry point, never imported by model tools. No secrets in output/errors. */
import fs from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { absolute, external, privateHome } from "../state/private-paths.js";
import { readCheckpointKey } from "../state/checkpoint-archive.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { AutomaticReleaser } from "./auto-releaser.js";
import { AutomaticStore, requestAutomaticStop, restoreAutomaticStore, submitObligation, submitOwnerAnswer } from "./auto-store.js";
import { lockHeld } from "../state/writer-lock.js";
import { AutomaticPaymentError, automaticRefusal, safeReference, type CanonicalObligation } from "./auto-policy.js";
import { connectNode, nodeUrl } from "./node.js";
import { readOwnWallet } from "./record.js";
import { openSealed, readSealed } from "./sealed-key.js";

export type AutomaticControl = { readonly config: string } & (
  | { readonly kind: "status" | "init" | "enable" | "stop" | "run" | "once" | "sync" | "notices" }
  | { readonly kind: "trust" | "untrust"; readonly job: string }
  | { readonly kind: "notice-ack" | "cancel"; readonly id: number }
  | { readonly kind: "approve" | "pay-now"; readonly id: number; readonly recipient: string; readonly amountCents: number }
  | { readonly kind: "backup" | "restore" | "add"; readonly file: string }
  | { readonly kind: "limits"; readonly paymentCents: number; readonly ordinaryCents: number;
      readonly trustedCents: number; readonly feeBudgetWei: string; readonly attemptLimit: number }
);
export interface AutomaticOwnerConfig {
  readonly version: 1; readonly modelUid: number; readonly protectedRoot: string; readonly witness: string;
  readonly stateDb: string; readonly sealedWallet: string; readonly keyFile: string;
}
const count = (text: string) => /^[1-9][0-9]{0,15}$/.test(text) && Number.isSafeInteger(Number(text));
export function parseAutomaticControl(options: readonly string[]): AutomaticControl | undefined {
  const [kind, config, a, b, c, d, e] = options;
  if (!absolute(config ?? "")) return undefined;
  if (["status", "init", "enable", "stop", "run", "once", "sync", "notices"].includes(kind) && options.length === 2) {
    return { kind: kind as "status", config };
  }
  if ((kind === "trust" || kind === "untrust") && options.length === 3 && safeReference(a)) return { kind, config, job: a };
  if ((kind === "notice-ack" || kind === "cancel") && options.length === 3 && count(a)) return { kind, config, id: Number(a) };
  if ((kind === "approve" || kind === "pay-now") && options.length === 5 && count(a) && /^0x[0-9a-fA-F]{40}$/.test(b ?? "") && count(c)) {
    return { kind, config, id: Number(a), recipient: b, amountCents: Number(c) };
  }
  if ((kind === "backup" || kind === "add") && options.length === 3 && absolute(a)) return { kind, config, file: a };
  if (kind === "restore" && options.length === 4 && absolute(a) && b === "--latest-exclusive") return { kind, config, file: a };
  if (kind === "limits" && options.length === 7 && [a,b,c,e].every(count) && /^[1-9][0-9]{0,29}$/.test(d)) {
    return { kind, config, paymentCents: Number(a), ordinaryCents: Number(b), trustedCents: Number(c),
      feeBudgetWei: d, attemptLimit: Number(e) };
  }
  return undefined;
}
function ownedFile(file: string, max = 4_096): void {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > max) automaticRefusal();
}
export function readAutomaticOwnerConfig(file: string): AutomaticOwnerConfig {
  if (!absolute(file)) automaticRefusal();
  external(file, privateHome()); ownedFile(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let value: AutomaticOwnerConfig;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > 4_096 || stat.nlink !== 1) automaticRefusal();
    value = JSON.parse(fs.readFileSync(fd, "utf8")) as AutomaticOwnerConfig;
  } finally { fs.closeSync(fd); }
  if (!value || Object.keys(value).sort().join(",") !== "keyFile,modelUid,protectedRoot,sealedWallet,stateDb,version,witness" ||
      value.version !== 1 || !Number.isSafeInteger(value.modelUid) || value.modelUid < 0 || value.modelUid === process.getuid?.() ||
      ![value.keyFile,value.protectedRoot,value.sealedWallet,value.stateDb,value.witness].every(absolute) ||
      new Set([file,value.keyFile,value.protectedRoot,value.sealedWallet,value.stateDb,value.witness]).size !== 6) automaticRefusal();
  for (const ownerPath of [value.keyFile, value.sealedWallet, value.witness, value.protectedRoot]) external(ownerPath, privateHome());
  return value;
}
function openProjection(config: AutomaticOwnerConfig): AutomatonDatabase {
  if (fs.realpathSync(path.dirname(config.stateDb)) !== path.dirname(config.stateDb)) automaticRefusal();
  const stat = fs.lstatSync(config.stateDb);
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== config.modelUid) automaticRefusal();
  return createDatabase(config.stateDb, "all", "existing-local");
}
function ownerView(store: AutomaticStore) {
  const binding = store.binding();
  return { automatic: store.policy(), address: binding.wallet, historyGeneration: binding.generation,
    releases: store.releases().map(each => ({ id: each.id, state: each.state, amountCents: each.obligation.amountCents,
      trusted: each.trusted, job: each.obligation.job, transaction: each.signed?.txHash })),
    bills: store.bills(),
    noticesWaiting: [...store.notices(), ...store.serviceNotices()].filter(each => !each.delivered).length,
    stalled: store.stalls().map(each => ({ code: each.code, since: new Date(each.sinceMs).toISOString(), noticed: each.noticed })),
    feeWarning: "USDC caps do not bound ETH loss. Fee reservations are pre-sign checks, not a guaranteed mined-fee ceiling.",
    security: "The isolated releaser holds a hot key. Host/root/admin or releaser compromise can bypass software limits.",
  };
}
/** Every external failure is fixed text: no path, RPC credential, key or untrusted error escapes. */
export async function runAutomaticOwner(control: AutomaticControl): Promise<unknown> {
  let store: AutomaticStore | undefined, state: AutomatonDatabase | undefined, releaser: AutomaticReleaser | undefined;
  let operator: Buffer | undefined;
  try {
    const config = readAutomaticOwnerConfig(control.config);
    if (control.kind === "stop") {
      requestAutomaticStop(config.protectedRoot);
      return { automatic: "stop_requested", next: "The next signing/dispatch boundary is withheld. Already-dispatched transactions may settle. Stop the service before changing policy." };
    }
    if (control.kind === "add") {
      // A private owner file with one canonical bill; queued without the writer lock.
      const stat = fs.lstatSync(control.file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.size > 4_096) automaticRefusal();
      const bill = JSON.parse(fs.readFileSync(control.file, "utf8")) as CanonicalObligation;
      return { action: "add", queued: submitObligation(config.protectedRoot, bill),
        next: "The service registers it at its next tick; status then shows it as a bill." };
    }
    if (control.kind === "status" || control.kind === "notices") {
      // Read-only: works while the service holds the writer lock, and writes nothing.
      store = AutomaticStore.readOnly(config.protectedRoot, config.witness, config.modelUid);
      return control.kind === "status" ? ownerView(store) : { notices: store.notices(), serviceNotices: store.serviceNotices() };
    }
    if (control.kind === "restore") {
      store = restoreAutomaticStore(config.protectedRoot, config.witness, control.file, config.modelUid);
      return { action: "restore", ...ownerView(store), next: "Stopped. Restore the separate key and verify exclusive latest history/node/custody before explicit enablement." };
    }
    if (control.kind === "init") {
      state = openProjection(config);
      ownedFile(config.sealedWallet);
      operator = readCheckpointKey(config.keyFile);
      const opened = openSealed(readSealed(config.sealedWallet), operator), wallet = readOwnWallet(state.raw);
      if (!wallet || wallet.testedMs === null || wallet.address !== opened.account.address || wallet.createdMs !== opened.createdMs) automaticRefusal();
      store = new AutomaticStore(config.protectedRoot, config.witness, { modelUid: config.modelUid,
        initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
      return { action: "init", ...ownerView(store), next: "Default off. Choose ETH/attempt budgets, verify custody/node/independent recovery and explicitly enable only with live authority." };
    }
    // AP1f.5: while the service runs, an approval or cancellation is queued for its next tick, not refused.
    if ((control.kind === "approve" || control.kind === "pay-now" || control.kind === "cancel") &&
        lockHeld(path.join(config.protectedRoot, "writer.lock.db"))) {
      const queued = submitOwnerAnswer(config.protectedRoot, control.kind === "approve" || control.kind === "pay-now"
        ? { kind: control.kind, id: control.id, recipient: control.recipient, amountCents: control.amountCents } : { kind: "cancel", id: control.id });
      return { action: control.kind, queued, next: "The running service applies it at its next tick with the same exact checks; its notices show the result." };
    }
    // Owner controls and the service repair a witness left exactly one generation behind (AP1d.3).
    store = new AutomaticStore(config.protectedRoot, config.witness, { modelUid: config.modelUid, repairWitness: true });
    switch (control.kind) {
      case "notice-ack": store.acknowledgeNotice(control.id); return { action: "notice-ack", id: control.id };
      case "trust": case "untrust": store.trust(control.job, control.kind === "trust"); return ownerView(store);
      case "approve": store.approve(control.id, control.recipient, control.amountCents); return ownerView(store);
      case "pay-now": store.payNow(control.id, control.recipient, control.amountCents); return ownerView(store);
      case "cancel": store.cancel(control.id); return ownerView(store);
      case "limits": {
        const { paymentCents, ordinaryCents, trustedCents, feeBudgetWei, attemptLimit } = control;
        store.configure({ paymentCents, ordinaryCents, trustedCents }, feeBudgetWei, attemptLimit); return ownerView(store);
      }
      case "enable": store.enable(); return ownerView(store);
      case "backup": await store.backup(control.file); return { action: "backup", next: "Keep the current witness independently, and the wallet/key separately. Backup does not enable automation." };
    }
    // Never enabled, or stopped by the owner: no key, no node. An automatic pause still runs the service,
    // which syncs, settles and lifts the pause on independent evidence.
    if ((control.kind === "once" || control.kind === "run") && store.policy().ownerStop) {
      return { ...ownerView(store), dispatched: 0 };
    }
    state = openProjection(config);
    ownedFile(config.sealedWallet);
    operator = readCheckpointKey(config.keyFile);
    const opened = openSealed(readSealed(config.sealedWallet), operator), binding = store.binding();
    if (opened.createdMs !== binding.walletCreatedMs || opened.account.address !== binding.wallet) automaticRefusal();
    releaser = new AutomaticReleaser(store, state.raw, opened.account, connectNode(nodeUrl()));
    if (control.kind === "sync") { await releaser.sync(); return ownerView(store); }
    let dispatched = 0;
    do {
      // Held bills and node outages never end the service; only the owner's stop or failed protected
      // integrity checks (which throw) do.
      dispatched += (await releaser.runOnce()).length;
      if (control.kind !== "run" || store.policy().ownerStop) break;
      // One tick a minute; the owner's stop is noticed within a second, not at the next tick.
      for (let second = 0; second < 60 && !store.policy().ownerStop; second++) await pause(1_000);
      store.clockCheck();
    } while (true);
    return { ...ownerView(store), dispatched };
  } catch {
    throw new AutomaticPaymentError("Automatic wallet control stopped. Check the private config, separate service identity, current witness/history and owner guide. No replacement was sent.");
  } finally {
    operator?.fill(0);
    let failed = false;
    for (const close of [() => releaser?.close(), () => state?.close(), () => store?.close()]) {
      try { close(); } catch { failed = true; }
    }
    if (failed) throw new AutomaticPaymentError("Automatic wallet control stopped during private cleanup. Stop the service and inspect protected history; no replacement was sent.");
  }
}
