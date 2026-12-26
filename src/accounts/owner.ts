/** Protected AC1 owner grammar/runner. No model tool, profile migration or secret-bearing output. */
import fs from "node:fs";
import path from "node:path";
import { absolute, external, privateHome } from "../state/private-paths.js";
import { protectedFiles } from "../state/protected-files.js";
import { AccountCoordinator } from "./create.js";
import { AccountError, accountRefusal, type AccountRequest, type AccountScope } from "./policy.js";
import { AccountVault } from "./secrets.js";
import { AccountStore, requestAccount, requestAccountStop, restoreAccountStore } from "./store.js";

const files = protectedFiles(accountRefusal);
export const ACCOUNTS_USAGE = "Usage: --accounts OP /absolute/private-config; OP: status | events | init | enable | stop | once | run | scope /private/file | add /private/file | cancel ID | revoke ID | backup /private/file | restore /private/file --latest-exclusive. Pretend services only; no daily report.";
const CONTROL_FAILURE = "Account control stopped. Check the private config, separate service identity, current witness/history and account guide. No replacement account was requested.";
type Simple = "status" | "events" | "init" | "enable" | "stop" | "once" | "run";
export type AccountControl = { readonly config: string } & (
  | { readonly kind: Simple }
  | { readonly kind: "scope" | "add" | "backup" | "restore"; readonly file: string }
  | { readonly kind: "cancel" | "revoke"; readonly id: number }
);
export interface AccountCommand { readonly action: "--accounts"; readonly control?: AccountControl }
export interface AccountOwnerConfig {
  readonly version: 1; readonly modelUid: number; readonly accountsRoot: string; readonly witness: string;
  readonly vault: string; readonly keyFile: string;
}
export function parseAccountCommand(options: readonly string[]): AccountCommand {
  if (!options.length) return { action: "--accounts" };
  const [kind, config, value, latest] = options;
  if (!absolute(config ?? "")) throw new AccountError(ACCOUNTS_USAGE);
  let control: AccountControl | undefined;
  if (["status", "events", "init", "enable", "stop", "once", "run"].includes(kind) && options.length === 2) control = { kind: kind as Simple, config };
  if (["scope", "add", "backup"].includes(kind) && options.length === 3 && absolute(value)) {
    control = { kind: kind as "scope" | "add" | "backup", config, file: value };
  }
  if (kind === "restore" && options.length === 4 && absolute(value) && latest === "--latest-exclusive") control = { kind, config, file: value };
  if ((kind === "cancel" || kind === "revoke") && options.length === 3 && /^[1-9][0-9]{0,15}$/.test(value ?? "") && Number.isSafeInteger(Number(value))) {
    control = { kind, config, id: Number(value) };
  }
  if (!control) throw new AccountError(ACCOUNTS_USAGE);
  return { action: "--accounts", control };
}
function privateJson(file: string, max: number): unknown {
  if (!absolute(file)) accountRefusal();
  external(file, privateHome()); files.directory(path.dirname(file));
  return JSON.parse(files.readText(file, max)) as unknown;
}
export function readAccountOwnerConfig(file: string): AccountOwnerConfig {
  const value = privateJson(file, 4_096) as AccountOwnerConfig;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "accountsRoot,keyFile,modelUid,vault,version,witness" ||
      value.version !== 1 || !Number.isSafeInteger(value.modelUid) || value.modelUid < 0 || value.modelUid === process.getuid?.()) accountRefusal();
  const paths = [file, value.accountsRoot, value.witness, value.vault, value.keyFile];
  if (!paths.every(each => typeof each === "string" && absolute(each))) accountRefusal();
  for (const each of paths) {
    external(each, privateHome()); files.directory(path.dirname(each));
    if (paths.some(other => other !== each && each.startsWith(other + path.sep))) accountRefusal();
  }
  if (new Set(paths).size !== paths.length) accountRefusal();
  return value;
}
/** Owner-only availability check. Decrypted buffers are erased immediately; no value/handle escapes. */
function ownerView(store: AccountStore, config: AccountOwnerConfig) {
  let vault: AccountVault | undefined;
  try {
    try { vault = new AccountVault(config.vault, config.keyFile, { readOnly: true }); } catch { /* Registry-only restore must remain inspectable. */ }
    return { policy: store.policy(), historyGeneration: store.binding().generation,
      accounts: store.accounts().map(each => {
        const handles = store.handles(each.id);
        let credentials: string = "not-created";
        if (each.state === "revoked") {
          credentials = vault && [handles.secret, handles.token].every(handle => !handle || !vault!.has(handle))
            ? "revoked" : "revocation-cleanup-pending";
        } else if (each.accountRef) {
          credentials = "missing-or-unavailable";
          if (vault && handles.secret) {
            try {
              const secret = vault.get(handles.secret, "password"); secret.fill(0);
              if (handles.token) { const token = vault.get(handles.token, "token"); token.fill(0); }
              credentials = "available";
            } catch { /* Fixed status only, including malformed sealed files or a lost key. */ }
          }
        }
        return { ...each, credentials };
      }),
      externalAccounts: "Stop/revoke withholds future use; accounts are not deleted at the provider.",
      security: "Trusted service/owner only. Host/root/admin compromise can read active secrets.",
      mode: "pretend-services-only", dailyReport: "not-built" };
  } finally { vault?.close(); }
}
/** Every path/system/provider failure becomes fixed text. Output is redacted registry metadata only. */
export async function runAccountCommand(command: AccountCommand): Promise<unknown> {
  if (!command.control) return { usage: ACCOUNTS_USAGE };
  const control = command.control;
  let store: AccountStore | undefined, vault: AccountVault | undefined;
  let stopSignal: (() => void) | undefined;
  try {
    const config = readAccountOwnerConfig(control.config);
    if (control.kind === "stop") {
      requestAccountStop(config.accountsRoot);
      return { action: "stop", next: "All new calls, including status, are withheld. Already-sent signups may exist; they will be reconciled after explicit enable." };
    }
    if (control.kind === "add") {
      return { action: "add", queued: requestAccount(config.accountsRoot, privateJson(control.file, 4_096) as AccountRequest) };
    }
    if (control.kind === "status" || control.kind === "events") {
      store = AccountStore.readOnly(config.accountsRoot, config.witness, config.modelUid);
      return control.kind === "status" ? ownerView(store, config) : { events: store.events() };
    }
    if (control.kind === "init") {
      // An earlier/unknown sealed vault must never be stranded beside a new empty registry.
      // Inspect without opening or sweeping it.
      if (fs.lstatSync(config.vault, { throwIfNoEntry: false })) {
        files.directory(config.vault);
        if (fs.readdirSync(config.vault).some(name => name.endsWith(".sealed"))) accountRefusal();
      }
      store = new AccountStore(config.accountsRoot, config.witness, { modelUid: config.modelUid, initialize: true,
        prepareInstallation: () => { vault = new AccountVault(config.vault, config.keyFile, { create: true }); } });
      return { action: "init", ...ownerView(store, config), next: "Off by default. Set reviewed scope, then enable for pretend services only." };
    }
    if (control.kind === "restore") {
      store = restoreAccountStore(config.accountsRoot, config.witness, control.file, config.modelUid);
      return { action: "restore", ...ownerView(store, config),
        next: "Stopped. Keep latest witness independently, retire the old writer, and re-establish missing credentials legitimately. No live activation authorized." };
    }
    store = new AccountStore(config.accountsRoot, config.witness, { modelUid: config.modelUid, repairWitness: true });
    switch (control.kind) {
      case "scope": store.setScope(privateJson(control.file, 65_536) as AccountScope); return { action: "scope", ...ownerView(store, config) };
      case "enable": store.enable(); return { action: "enable", ...ownerView(store, config) };
      case "cancel": store.cancel(control.id); return { action: "cancel", ...ownerView(store, config) };
      case "revoke": {
        const handles = store.revoke(control.id);
        try {
          vault = new AccountVault(config.vault, config.keyFile);
          for (const handle of handles) { try { vault.shred(handle); } catch { /* Keep trying other handles; status exposes pending cleanup. */ } }
        } catch { /* Revocation is already durable; status explicitly exposes pending local cleanup. */ }
        return { action: "revoke", ...ownerView(store, config) };
      }
      case "backup":
        await store.backup(control.file);
        return { action: "backup", next: "Registry only. Keep the current witness independently; vault and key are not included." };
    }
    if (!store.policy().enabled) return { ...ownerView(store, config), calls: "withheld" };
    vault = new AccountVault(config.vault, config.keyFile);
    const coordinator = new AccountCoordinator(store, vault);
    if (control.kind === "run") {
      const lifecycle = new AbortController();
      stopSignal = () => { lifecycle.abort(); };
      process.on("SIGINT", stopSignal); process.on("SIGTERM", stopSignal);
      await coordinator.run(lifecycle.signal);
    } else await coordinator.runOnce();
    return ownerView(store, config);
  } catch {
    throw new AccountError(CONTROL_FAILURE);
  } finally {
    if (stopSignal) { process.off("SIGINT", stopSignal); process.off("SIGTERM", stopSignal); }
    vault?.close();
    try { store?.close(); } catch { throw new AccountError("Account control stopped during protected cleanup. Inspect current history before restarting; no replacement account was requested."); }
  }
}
