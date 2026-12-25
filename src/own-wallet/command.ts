/** Operator only, and offline except for `sync` and `pay`. The running agent has no way to this command, the key file or a signer. */
import { randomBytes } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";
import { getAddress, verifyMessage } from "viem";
import { commandHint } from "../branding.js";
import { resolveStateDir } from "../state-dir.js";
import { readCheckpointKey } from "../state/checkpoint-archive.js";
import { openLocalInstallation } from "../state/local-installation.js";
import { absolute, external, inspect, privateHome } from "../state/private-paths.js";
import type { AutomatonDatabase } from "../types.js";
import { walletBalances } from "./history.js";
import { decimal } from "./history.js";
import { NodeError, connectNode, nodeUrl } from "./node.js";
import { MAX_CENTS, listPayments, type WalletPayment } from "./payments.js";
import { rejectPayment, requirePayment } from "./release.js";
import { authorizePayment, sendPayment } from "./send.js";
import { ProposalError } from "../proposals/store.js";
import { readOwnWallet, recordBackupTest, recordOwnWallet, type OwnWallet } from "./record.js";
import { newSealedWallet, openSealed, readSealed, writeSealed, type OpenedWallet } from "./sealed-key.js";
import { syncWallet } from "./sync.js";
import { parseAutomaticControl, runAutomaticOwner, type AutomaticControl } from "./auto-owner.js";

export class OwnWalletError extends Error {}
export type OwnWalletCommand = { action: "--own-wallet" } & (
  | { operation: "status" }
  | { operation: "auto"; control: AutomaticControl }
  | { operation: "sync" }
  | { operation: "reject"; id: number }
  | { operation: "pay"; id: number; recipient: string; amountCents: number; keyFile: string }
  | { operation: "create" | "verify" | "restore"; backup: string; keyFile: string }
);
type KeyFile = "present" | "missing" | "unusable";

function refuse(text: string): never { throw new OwnWalletError(text); }
function usage(operation: string): string {
  return commandHint(`--own-wallet ${operation} /absolute/backup --key-file /absolute/key`);
}

export function parseOwnWalletCommand(options: readonly string[]): OwnWalletCommand {
  const action = "--own-wallet";
  if (!options.length) return { action, operation: "status" };
  if (options[0] === "auto") {
    const control = parseAutomaticControl(options.slice(1));
    if (control) return { action, operation: "auto", control };
  }
  if (options.length === 1 && options[0] === "sync") return { action, operation: "sync" };
  if (options[0] === "reject" && options.length === 2 && /^[1-9][0-9]{0,15}$/.test(options[1]) &&
      Number.isSafeInteger(Number(options[1]))) return { action, operation: "reject", id: Number(options[1]) };
  if (options[0] === "pay" && options.length === 6) {
    const [, number, recipient, amount, flag, keyFile] = options;
    if (/^[1-9][0-9]{0,15}$/.test(number) && Number.isSafeInteger(Number(number)) &&
        /^0x[0-9a-fA-F]{40}$/.test(recipient) && /^(0|[1-9][0-9]{0,10})(\.[0-9]{1,2})?$/.test(amount) &&
        flag === "--key-file" && absolute(keyFile)) {
      const [dollars, fraction = ""] = amount.split(".");
      const cents = BigInt(dollars) * 100n + BigInt(fraction.padEnd(2, "0"));
      if (cents >= 1n && cents <= BigInt(MAX_CENTS)) {
        return { action, operation: "pay", id: Number(number), recipient, amountCents: Number(cents), keyFile };
      }
    }
  }
  const [operation, backup, flag, keyFile] = options;
  if ((operation !== "create" && operation !== "verify" && operation !== "restore") || options.length !== 4 ||
      flag !== "--key-file" || !absolute(backup) || !absolute(keyFile) || backup === keyFile) {
    refuse(`Invalid wallet command. Use ${commandHint(action)} alone or ${usage("create|verify|restore")}, ` +
      `or ${commandHint("--own-wallet sync")}, ${commandHint("--own-wallet reject NUMBER")}, ` +
      `or ${commandHint("--own-wallet pay NUMBER RECIPIENT AMOUNT --key-file /absolute/key")}, ` +
      `or ${commandHint("--own-wallet auto OP /absolute/private-config")}`);
  }
  return { action, operation, backup, keyFile };
}

function isBusy(error: unknown): boolean {
  return String((error as { code?: unknown } | null)?.code).startsWith("SQLITE_BUSY");
}

function openInstallation(): AutomatonDatabase {
  try { return openLocalInstallation("wallet"); }
  catch (error) {
    if (isBusy(error)) throw error;
    return refuse(`The wallet needs one initialized local installation. Start with ${commandHint("--init")}, ` +
      "or check the profile, the database and for a second state directory.");
  }
}

function belongs(record: OwnWallet, { account, createdMs }: OpenedWallet): boolean {
  return record.address === account.address && record.createdMs === createdMs;
}

/** Without the operator's key only the shape can be checked. With it the file must hold this wallet. */
function keyFileState(file: string, matches?: (sealed: Buffer) => boolean): KeyFile {
  try {
    if (!inspect(file)) return "missing";
    const sealed = readSealed(file);
    return !matches || matches(sealed) ? "present" : "unusable";
  } catch { return "unusable"; }
}

/** The address stays hidden until its backup has been proven. */
function paymentView(payment: WalletPayment) {
  const { id, status, to, amountCents, category, settles, reason, createdMs, txHash } = payment;
  return { id, status, recipient: to, usdc: decimal(amountCents, 2), category, settles: settles ?? undefined,
    agentSays: reason, proposedAt: new Date(createdMs).toISOString(), transaction: txHash ?? undefined };
}

function view(db: Database.Database, keyFile: KeyFile) {
  const record = readOwnWallet(db);
  if (!record) {
    return { wallet: "none", keyFile, next: keyFile === "missing" ? `Create it with ${usage("create")}`
      : `An interrupted command left a sealed key without a record. Take it over with ${usage("restore")}` };
  }
  const { address, createdMs, testedMs } = record;
  const createdAt = new Date(createdMs).toISOString();
  const repair = keyFile === "present" ? undefined
    : `The sealed key is ${keyFile}. Bring it back before anything is paid in: ${usage("restore")}`;
  if (testedMs === null) {
    return { wallet: "backup_not_tested", createdAt, keyFile, next: repair ?? "Keep the backup and the key file in two " +
      `separate places. Without the key file the wallet is lost. Then test the backup to see the address: ${usage("verify")}` };
  }
  if (getAddress(address) !== address) throw new Error("Invalid wallet record.");
  const payments = listPayments(db, 10).map(paymentView);
  return { wallet: "ready", address, receives: "USDC on Base", createdAt,
    backupTestedAt: new Date(testedMs).toISOString(), keyFile, balances: walletBalances(db), next: repair,
    ...(payments.length ? { payments } : {}) };
}

/** The only operation that uses the network. It needs no key file. */
async function sync(db: Database.Database): Promise<void> {
  const wallet = readOwnWallet(db);
  if (!wallet) return refuse(`There is no wallet yet. Create it with ${usage("create")}`);
  if (wallet.testedMs === null) return refuse(`Test the backup before anything is paid in: ${usage("verify")}`);
  try { await syncWallet(db, wallet, connectNode(nodeUrl())); }
  catch (error) {
    if (error instanceof NodeError) refuse(`The balance is unknown. ${error.message} The last good reading is unchanged.`);
    if (isBusy(error)) refuse("The local database is busy. What was found so far is kept. Try again in a moment.");
    throw error;
  }
}

/** Open the backup, sign with it and check the signature. A wrong key and a changed byte look the same. */
async function proveBackup(backup: string, operator: Buffer): Promise<OpenedWallet> {
  let sealed: Buffer, opened: OpenedWallet;
  try { sealed = readSealed(backup); }
  catch { return refuse("There is no complete sealed wallet at the backup path."); }
  try { opened = openSealed(sealed, operator); }
  catch { return refuse("The backup does not open with this key file. One of the two is wrong or damaged."); }
  if (Date.now() < opened.createdMs) refuse("The clock of this machine is earlier than the wallet. Correct it first.");
  const message = `AFTERZERO own wallet backup test ${randomBytes(16).toString("hex")}`;
  const signature = await opened.account.signMessage({ message });
  if (!await verifyMessage({ address: opened.account.address, message, signature })) throw new Error("Invalid signature");
  return opened;
}

/** Backup first, then the working copy, then the record. A crash in between never leaves a wallet that
 * is recorded without its backup, and no one has seen the address yet. */
function create(db: Database.Database, sealedKey: string, backup: string, operator: Buffer, at: (step: string) => void) {
  if (readOwnWallet(db)) refuse("This installation already has a wallet. It is never replaced.");
  if (inspect(sealedKey)) {
    refuse(`The state directory holds a sealed key without a record. Take it over with ${usage("restore")}`);
  }
  if (inspect(backup)) refuse("Something already exists at the backup path. Choose a new path.");
  const { account, createdMs, sealed } = newSealedWallet(operator, Date.now());
  at("writing the backup");
  writeSealed(backup, sealed);
  at("writing the sealed key");
  writeSealed(sealedKey, sealed);
  at("recording the wallet");
  recordOwnWallet(db, { address: account.address, createdMs, testedMs: null });
  return view(db, "present");
}

/** `restore` also writes a missing key file and takes over a wallet that is not recorded here. */
function confirm(db: Database.Database, sealedKey: string, opened: OpenedWallet, operator: Buffer, restore: boolean,
  at: (step: string) => void) {
  const record = readOwnWallet(db);
  if (!record && !restore) refuse(`No wallet is recorded here. Take over the backup with ${usage("restore")}`);
  if (record && !belongs(record, opened)) refuse("This backup belongs to another wallet. Nothing was changed.");
  let keyFile = keyFileState(sealedKey, sealed => {
    const { account, createdMs } = openSealed(sealed, operator);
    return account.address === opened.account.address && createdMs === opened.createdMs;
  });
  if (restore && keyFile === "unusable") {
    refuse("The sealed key in the state directory is damaged or belongs to another wallet. It is never " +
      "overwritten. Move it aside and repeat.");
  }
  if (restore && keyFile === "missing") {
    at("writing the sealed key");
    writeSealed(sealedKey, opened.sealed);
    keyFile = "present";
  }
  at("recording the backup test");
  if (!record) recordOwnWallet(db, { address: opened.account.address, createdMs: opened.createdMs, testedMs: Date.now() });
  else if (record.testedMs === null) recordBackupTest(db, Date.now());
  return view(db, keyFile);
}

/** Every refusal is a fixed text. No path, key, SQL or system message crosses this boundary. */
export async function runOwnWalletCommand(command: OwnWalletCommand) {
  if (command.operation === "auto") {
    try { return await runAutomaticOwner(command.control); }
    catch { throw new OwnWalletError("Automatic wallet control stopped. See DOCUMENTATION.md, Automatic payments. No replacement was sent."); }
  }
  let step = "opening the local installation";
  let operator: Buffer | undefined;
  let state: AutomatonDatabase | undefined;
  try {
    const sealedKey = path.join(resolveStateDir(), "own-wallet.key");
    if (command.operation === "status" || command.operation === "sync" || command.operation === "reject") {
      const { raw: db } = state = openInstallation();
      step = "reading the wallet record";
      if (command.operation === "status") return view(db, keyFileState(sealedKey));
      if (command.operation === "reject") {
        const { changed, payment } = rejectPayment(db, command.id);
        return { action: "reject", changed, payment: paymentView(payment) };
      }
      step = "reading the node";
      await sync(db);
      return { action: "sync", ...view(db, keyFileState(sealedKey)) };
    }
    if (command.operation === "pay") {
      const { raw: db } = state = openInstallation();
      const payment = authorizePayment(db, command.id, command.recipient, command.amountCents);
      const record = readOwnWallet(db);
      if (!record || record.testedMs === null) return refuse("There is no wallet with a tested backup yet.");
      step = "checking HOME and the key file path";
      external(command.keyFile, privateHome());
      step = "opening the sealed key with the private 32-byte key file";
      operator = readCheckpointKey(command.keyFile);
      const opened = openSealed(readSealed(sealedKey), operator);
      if (!belongs(record, opened)) refuse("The sealed key does not belong to the recorded wallet. Nothing was sent.");
      step = "releasing the payment";
      await sendPayment(db, payment, opened.account, connectNode(nodeUrl()));
      return { action: "pay", payment: paymentView(requirePayment(db, command.id)),
        next: "Run sync until the payment is final. Do not book this expense by hand; sync books it once." };
    }
    const { operation, backup, keyFile } = command;
    step = "checking HOME, the backup path and the key file path";
    const home = privateHome();
    external(backup, home);
    external(keyFile, home);
    step = "reading the private 32-byte key file";
    const key = operator = readCheckpointKey(keyFile);
    step = "testing the backup";
    const opened = operation === "create" ? undefined : await proveBackup(backup, key);
    step = "opening the local installation";
    const { raw: db } = state = openInstallation();
    step = "reading the wallet record";
    const at = (next: string) => { step = next; };
    // One writer at a time: a second command waits here and then finds the first one's record.
    const result = db.transaction(() => opened
      ? confirm(db, sealedKey, opened, key, operation === "restore", at)
      : create(db, sealedKey, backup, key, at)).immediate();
    return { action: operation, ...result };
  } catch (error) {
    if (error instanceof OwnWalletError) throw error;
    if (error instanceof ProposalError) throw new OwnWalletError(error.message);
    if (error instanceof NodeError) throw new OwnWalletError(error.message);
    if (isBusy(error)) throw new OwnWalletError("The local database is busy. Nothing was changed. Try again in a moment.");
    throw new OwnWalletError(`The wallet command stopped while ${step}. See DOCUMENTATION.md, Own wallet.`);
  } finally {
    operator?.fill(0);
    state?.close();
  }
}
