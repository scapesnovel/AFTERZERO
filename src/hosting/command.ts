/** Existing local installation only. Do not mix operator attestations with model tools. */
import { commandHint } from "../branding.js";
import { openEconomy } from "../economy/command.js";
import { REFERENCE } from "../ledger/ledger.js";
import { ACCESS, compareHosting, MAX_OFFERS, type Comparison, type Offer } from "./compare.js";
import { RECEIPT_LIMIT, type IncomeEvidence } from "./earnings.js";
import { acknowledgeHosting, hostingReview, recordEarnings, recordIncident, type Incident } from "./review.js";

export class HostingCommandError extends Error {}
export type HostingCommand = { action: "--hosting" } & (
  | { operation: "show" | "earnings" | "compare" }
  | { operation: "report"; reason: Incident; observedAtMs: number }
  | { operation: "acknowledge"; revision: string }
);
const BYTES = 48 * 1024;

function invalid(): never {
  throw new HostingCommandError(`Invalid hosting command. See ${commandHint("--help")} and docs/HOSTING.md.`);
}
function integer(value: string) {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(value) || !Number.isSafeInteger(Number(value))) invalid();
  return Number(value);
}

export function parseHostingCommand(options: readonly string[]): HostingCommand {
  const action = "--hosting";
  if (!options.length) return { action, operation: "show" };
  if (options.length > 3 || options.some(x => x.length > 36)) invalid();
  const [operation, code, ms] = options;
  if (options.length === 1 && (operation === "earnings" || operation === "compare")) return { action, operation };
  if (operation === "report" && options.length === 3 && (code === "outage" || code === "terms_changed")) {
    return { action, operation, reason: code, observedAtMs: integer(ms) };
  }
  if (operation === "acknowledge" && options.length === 2 &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(code)) {
    return { action, operation, revision: code };
  }
  return invalid();
}

/** Strict positional records avoid duplicate object keys, coerced booleans and rounded decimals. */
async function records(input: AsyncIterable<unknown>) {
  if (input === process.stdin && process.stdin.isTTY) invalid();
  let text = "";
  for await (const part of input) {
    if (!Buffer.isBuffer(part) || !part.length || part.length > BYTES - text.length) invalid();
    text += part.toString("latin1");
  }
  if (!text || /[^A-Za-z0-9,.:_\n-]/.test(text)) invalid();
  const lines = text.replace(/\n$/, "").split("\n");
  if (lines.length > 3 + MAX_OFFERS + RECEIPT_LIMIT || lines.some(line => !line || line.length > 512)) invalid();
  return lines.map(line => line.split(","));
}
function take(rows: string[][], kind: string, count: number) {
  const row = rows.shift();
  if (!row || row[0] !== kind || row.length !== count + 1) invalid();
  return row.slice(1);
}
function amount(s: string) { return s === "unknown" ? null : integer(s); }
function fact(s: string) { return s === "unknown" ? null : s === "yes" ? true : s === "no" ? false : invalid(); }

function income(rows: string[][]): IncomeEvidence {
  const [date, cash, recurring, otherCost] = take(rows, "settled_parent_usd", 4);
  if (recurring !== "confirmed" && recurring !== "unconfirmed") invalid();
  if (!rows.length || rows.length > RECEIPT_LIMIT) invalid();
  const receipts = [];
  while (rows.length) {
    const [reference, cents, settled] = take(rows, "receipt", 3);
    if (!REFERENCE.test(reference)) invalid();
    receipts.push({ reference, amountCents: integer(cents), settledAtMs: integer(settled) });
  }
  return { attestation: "settled_parent_usd", checkedAtMs: integer(date), observedCashCents: integer(cash),
    recurring, monthlyOtherCostCents: amount(otherCost), receipts };
}
function offer(rows: string[][], kind: "current" | "option"): Offer {
  const [id, date, until, mode, eligible, permitted, continuous, storage, restore, memory, disk, outage,
    host, backup, transfer, move, benefit] = take(rows, kind, 17);
  const access = ACCESS.find(x => x === mode) ?? invalid();
  return {
    id, checkedAtMs: amount(date), coveredThroughMs: amount(until), access, eligible: fact(eligible),
    permitted: fact(permitted), continuous: fact(continuous), privateLocalStorage: fact(storage),
    independentRestore: fact(restore), memoryMiB: amount(memory), diskMiB: amount(disk), outageMinutes: amount(outage),
    hostCents: amount(host), backupCents: amount(backup), transferCents: amount(transfer),
    moveCents: amount(move), monthlyBenefitCents: amount(benefit),
  };
}
function comparison(rows: string[][]): Comparison {
  const [date, memory, disk, maxOutage, loss, freeSearch] = take(rows, "needs", 6);
  if (freeSearch !== "complete" && freeSearch !== "incomplete") invalid();
  const needs = { checkedAtMs: amount(date), memoryMiB: amount(memory), diskMiB: amount(disk),
    maxOutageMinutes: amount(maxOutage), monthlyLossCents: amount(loss), freeSearchComplete: freeSearch === "complete" };
  const current = offer(rows, "current");
  const alternatives = [];
  while (rows[0]?.[0] === "option") {
    if (alternatives.length >= MAX_OFFERS) invalid();
    alternatives.push(offer(rows, "option"));
  }
  return { needs, current, alternatives, income: rows.length ? income(rows) : undefined };
}

/** Read bounded stdin before opening the DB. No setup, account calls or cached recommendations. */
export async function runHostingCommand(command: HostingCommand, input?: AsyncIterable<unknown>): Promise<string> {
  try {
    const { operation } = command;
    const batch = operation === "compare" ? comparison(await records(input ?? process.stdin)) : undefined;
    const earnings = operation === "earnings" ? income(await records(input ?? process.stdin)) : undefined;
    const db = openEconomy(operation === "show" || operation === "compare");
    try {
      const json = (value: unknown) => JSON.stringify(value) + "\n";
      switch (command.operation) {
        case "show": return json(hostingReview(db));
        case "compare": return json(compareHosting(db, batch!));
        case "earnings": return json(recordEarnings(db, earnings!));
        case "report": return json(recordIncident(db, command.reason, command.observedAtMs));
        case "acknowledge": return json(acknowledgeHosting(db, command.revision));
        default: return invalid();
      }
    } finally { db.close(); }
  } catch {
    // No echo of paths, payment references, input, SQL or streamed error messages.
    throw new HostingCommandError("Hosting review refused. Check existing local state, coded evidence, clock and revision. See docs/HOSTING.md.");
  }
}
