/** Operator only and offline. The running agent has no way to this command or to a decision. */
import type Database from "better-sqlite3";
import { commandHint } from "../branding.js";
import { decimal } from "../own-wallet/history.js";
import { openLocalInstallation } from "../state/local-installation.js";
import type { AutomatonDatabase } from "../types.js";
import { decideProposal } from "./decide.js";
import { ProposalError, listProposals, refuse, type Proposal } from "./store.js";

export type ProposalsCommand = { action: "--proposals" } & (
  | { operation: "list" }
  | { operation: "accept" | "reject"; id: number }
);
const DECIDED_SHOWN = 10;

export function parseProposalsCommand(options: readonly string[]): ProposalsCommand {
  const action = "--proposals";
  if (!options.length) return { action, operation: "list" };
  const [operation, number] = options;
  const id = Number(number);
  if ((operation !== "accept" && operation !== "reject") || options.length !== 2 || !/^[1-9][0-9]{0,15}$/.test(number) ||
      !Number.isSafeInteger(id)) {
    refuse(`Invalid proposals command. Use ${commandHint(action)} alone or ${commandHint(`${action} accept|reject NUMBER`)}`);
  }
  return { action, operation, id };
}

function isBusy(error: unknown): boolean {
  return String((error as { code?: unknown } | null)?.code).startsWith("SQLITE_BUSY");
}

function openInstallation(): AutomatonDatabase {
  try { return openLocalInstallation("proposals"); }
  catch (error) {
    if (isBusy(error)) throw error;
    return refuse(`The proposals need one initialized local installation. Start with ${commandHint("--init")}, ` +
      "or check the profile, the database and for a second state directory.");
  }
}

/** The recorded facts, and apart from them the agent's own words. */
function view(db: Database.Database, proposal: Proposal) {
  const { id, kind, category, amountCents, transferId, settles, reason, createdMs, decision, decidedMs } = proposal;
  const payment = transferId === null ? undefined : db.prepare<[number], { units: number; blockMs: number; counterparty: string; txHash: string }>(
    "SELECT units, block_ms AS blockMs, counterparty, tx_hash AS txHash FROM wallet_transfers WHERE id = ?").get(transferId);
  if (transferId !== null && !payment) throw new Error("Missing payment.");
  return {
    id, status: decision ?? "open", kind, category: category ?? undefined, usd: decimal(amountCents, 2),
    settles: settles ?? undefined,
    payment: payment && { id: transferId, usdc: decimal(payment.units, 6), at: new Date(payment.blockMs).toISOString(),
      from: payment.counterparty, transaction: payment.txHash },
    agentSays: reason, proposedAt: new Date(createdMs).toISOString(),
    decidedAt: decidedMs === null ? undefined : new Date(decidedMs).toISOString(),
    bookedAs: decision === "accepted" ? `proposal:${id}` : undefined,
  };
}

function list(db: Database.Database) {
  const all = db.transaction(() => listProposals(db, DECIDED_SHOWN).map(each => view(db, each)))();
  const open = all.filter(each => each.status === "open");
  return { open, latestDecided: all.filter(each => each.status !== "open"), next: open.length
    ? `Check each one yourself, then ${commandHint("--proposals accept NUMBER")} to book it or ${commandHint("--proposals reject NUMBER")}`
    : undefined };
}

/** Every refusal is a fixed text. No path, SQL or system message crosses this boundary. */
export function runProposalsCommand(command: ProposalsCommand) {
  let step = "opening the local installation";
  let state: AutomatonDatabase | undefined;
  try {
    const { raw: db } = state = openInstallation();
    if (command.operation === "list") {
      step = "reading the proposals";
      return list(db);
    }
    step = "recording the decision";
    const { changed, proposal } = decideProposal(db, command.id, command.operation === "accept" ? "accepted" : "rejected");
    step = "reading the decided proposal";
    return { action: command.operation, changed, proposal: view(db, proposal) };
  } catch (error) {
    if (error instanceof ProposalError) throw error;
    if (isBusy(error)) throw new ProposalError("The local database is busy. Nothing was changed. Try again in a moment.");
    throw new ProposalError(`The proposals command stopped while ${step}. See DOCUMENTATION.md, Proposed entries.`);
  } finally {
    state?.close();
  }
}
