/** What the agent may read about the parent book and its own wallet. Recorded figures only: nothing here writes,
 * asks a node or shows more than fits into one tool result. Names match the fields of a proposal. */
import type Database from "better-sqlite3";
import { financialReport } from "../ledger/reports.js";
import { NETWORKS, decimal } from "../own-wallet/history.js";
import { readOwnWallet } from "../own-wallet/record.js";
import { listPayments } from "../own-wallet/payments.js";
import { countOpen, listProposals, openCommitments, paymentsWithoutProposal } from "./store.js";

const COMMITMENTS_SHOWN = 20;
const PROPOSALS_SHOWN = 10;
const PAYMENTS_SHOWN = 10;
const at = (ms: number) => new Date(ms).toISOString();

export function readBooks(db: Database.Database) {
  return db.transaction(() => {
    const report = financialReport(db);
    const commitments = openCommitments(db);
    return {
      as_of: at(report.asOfMs), currency: "USD", unit: "cents",
      revenue: report.revenueCents, expense: report.expenseCents, profit: report.profitCents, capital: report.capitalCents,
      cash: report.bookCashCents, committed: report.committedCents, reserved: report.reservedCents,
      available: report.availableCents, shortfall: report.shortfallCents, runway_days: report.runway.days,
      open_commitments: { total: commitments.length, oldest: commitments.slice(0, COMMITMENTS_SHOWN)
        .map(({ reference, amountCents }) => ({ reference, amount_cents: amountCents })) },
      proposals: { open: countOpen(db), latest: listProposals(db, PROPOSALS_SHOWN).slice(0, PROPOSALS_SHOWN)
        .map(({ id, kind, category, amountCents, transferId, settles, reason, decision }) => ({
          id, status: decision ?? "open", kind, category: category ?? undefined, amount_cents: amountCents,
          transfer_id: transferId ?? undefined, settles: settles ?? undefined, reason })) },
    };
  })();
}

/** The last reading may be old. No reading is not the same as an empty wallet. */
function balances(db: Database.Database) {
  const readings = NETWORKS.flatMap(({ chainId, name }) => {
    const last = db.prepare<[number], { units: number; blockMs: number; matches: number; pendingIn: number; pendingOut: number }>(
      `SELECT units, block_ms AS blockMs, matches, pending_in AS pendingIn, pending_out AS pendingOut
       FROM wallet_balances WHERE chain_id = ?`).get(chainId);
    return last ? [{ network: name, usdc: decimal(last.units, 6), as_of: at(last.blockMs), records_match: last.matches === 1,
      not_final: last.pendingIn || last.pendingOut ? { in: decimal(last.pendingIn, 6), out: decimal(last.pendingOut, 6) } : undefined }] : [];
  });
  return readings.length ? readings : "unknown";
}

/** The address stays hidden until the operator has proven its backup. */
export function readWallet(db: Database.Database) {
  return db.transaction(() => {
    const wallet = readOwnWallet(db);
    if (!wallet) return { wallet: "none" };
    if (wallet.testedMs === null) return { wallet: "backup_not_tested" };
    const { total, oldest } = paymentsWithoutProposal(db, PAYMENTS_SHOWN);
    const proposals = listPayments(db, 5).map(({ id, status, to, amountCents, category, settles, reason, txHash }) => ({
      id, status, to, amount_cents: amountCents, category, settles: settles ?? undefined, reason, transaction: txHash ?? undefined,
    }));
    return {
      wallet: "ready", address: wallet.address, receives: "USDC on Base", balances: balances(db),
      ...(proposals.length ? { payment_proposals: proposals } : {}),
      payments_without_proposal: { total, oldest: oldest.map(({ id, units, blockMs, counterparty }) => ({
        transfer_id: id, usdc: decimal(units, 6), amount_cents: Math.floor(units / 10_000), at: at(blockMs), from: counterparty })) },
    };
  })();
}
