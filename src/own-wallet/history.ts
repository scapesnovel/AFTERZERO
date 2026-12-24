/** What nodes have reported about the own wallet: final transfers, each once, and the last good reading of
 * each network. Local tables only. No network or signer library is loaded here. */
import type Database from "better-sqlite3";

/** The USDC contracts as Circle lists them. Any other contract is another coin, whatever it calls itself. */
export const NETWORKS = [
  { chainId: 8453, name: "Base", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
  { chainId: 84532, name: "Base Sepolia (test network, no value)", usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" },
] as const;
const SHOWN = 10;

/** Units are millionths of one USDC. One transaction can hold several transfers. */
export interface Transfer {
  readonly txHash: string;
  readonly logIndex: number;
  readonly block: number;
  readonly blockMs: number;
  readonly direction: "in" | "out";
  readonly counterparty: string;
  readonly units: number;
}
/** Pending amounts are in blocks that are not final yet. */
export interface Reading {
  readonly block: number;
  readonly blockMs: number;
  readonly units: number;
  readonly wei: string;
  readonly pendingIn: number;
  readonly pendingOut: number;
  /** How many transactions the wallet has sent, up to this block. Every sync reads it. */
  readonly sent?: number;
}

export function searchedThrough(db: Database.Database, chainId: number): number | undefined {
  return db.prepare<[number], number>("SELECT searched_block FROM wallet_search WHERE chain_id = ?").pluck().get(chainId);
}

/** Like every write below, false when another sync got there first. */
export function startSearch(db: Database.Database, chainId: number, block: number): boolean {
  return db.prepare("INSERT INTO wallet_search VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(chainId, block, block).changes === 1;
}

const SAME = "chain_id = @chainId AND tx_hash = @txHash AND log_index = @logIndex";

export function isRecorded(db: Database.Database, chainId: number, { txHash, logIndex }: Pick<Transfer, "txHash" | "logIndex">): boolean {
  return db.prepare(`SELECT 1 FROM wallet_transfers WHERE ${SAME}`).get({ chainId, txHash, logIndex }) !== undefined;
}

/** The transfers and the search position move together, so an interrupted search goes on where it stopped. */
export function recordTransfers(db: Database.Database, chainId: number, from: number, to: number, transfers: readonly Transfer[]): boolean {
  return db.transaction(() => {
    const moved = db.prepare("UPDATE wallet_search SET searched_block = ? WHERE chain_id = ? AND searched_block = ?").run(to, chainId, from);
    if (!moved.changes) return false;
    const add = db.prepare(`INSERT INTO wallet_transfers(chain_id, tx_hash, log_index, block, block_ms, direction, counterparty, units)
      SELECT @chainId, @txHash, @logIndex, @block, @blockMs, @direction, @counterparty, @units
      WHERE NOT EXISTS (SELECT 1 FROM wallet_transfers WHERE ${SAME})`);
    for (const transfer of transfers) add.run({ chainId, ...transfer });
    return true;
  }).immediate();
}

/** Records and pending amounts have to explain the balance. If they do not, something was missed, and the
 * next search starts again after the last block at which they did. */
export function saveReading(db: Database.Database, chainId: number, searched: number, reading: Reading): boolean {
  return db.transaction(() => {
    const recorded = db.prepare<[number], number>(
      "SELECT coalesce(sum(iif(direction = 'in', units, -units)), 0) FROM wallet_transfers WHERE chain_id = ?",
    ).pluck().get(chainId) ?? 0;
    const matches = recorded + reading.pendingIn - reading.pendingOut === reading.units;
    const kept = db.prepare(`UPDATE wallet_search SET ${matches ? "matched_block = searched_block" : "searched_block = matched_block"}
      WHERE chain_id = ? AND searched_block = ?`).run(chainId, searched);
    const saved = kept.changes === 1 && db.prepare(`INSERT INTO wallet_balances
      (chain_id, block, block_ms, units, wei, pending_in, pending_out, matches) VALUES (@chainId, @block, @blockMs, @units, @wei, @pendingIn, @pendingOut, @matches)
      ON CONFLICT (chain_id) DO UPDATE SET block = excluded.block, block_ms = excluded.block_ms, units = excluded.units, wei = excluded.wei,
        pending_in = excluded.pending_in, pending_out = excluded.pending_out, matches = excluded.matches
      WHERE excluded.block >= block`).run({ chainId, ...reading, matches: Number(matches) }).changes === 1;
    if (saved && reading.sent !== undefined) db.prepare("UPDATE wallet_balances SET sent = ? WHERE chain_id = ?").run(reading.sent, chainId);
    return saved;
  }).immediate();
}

/** Exact, with at least cents: 12500000 units are 12.50, and one unit is 0.000001. */
export function decimal(amount: number | string, places: number): string {
  const digits = String(amount).padStart(places + 1, "0");
  return `${digits.slice(0, -places)}.${digits.slice(-places).replace(/0+$/, "").padEnd(2, "0")}`;
}

/** Undefined until a node was read completely. That is not the same as an empty wallet. */
export function walletBalances(db: Database.Database) {
  const usdc = (units: number) => decimal(units, 6);
  const at = (ms: number) => new Date(ms).toISOString();
  const readings = NETWORKS.flatMap(({ chainId, name }) => {
    const last = db.prepare<[number], Reading & { matches: number }>(`SELECT block, block_ms AS blockMs, units, wei,
      pending_in AS pendingIn, pending_out AS pendingOut, matches FROM wallet_balances WHERE chain_id = ?`).get(chainId);
    if (!last) return [];
    const transfers = db.prepare<[number, number], Transfer & { id: number }>(`SELECT id, direction, units, block_ms AS blockMs,
      counterparty, tx_hash AS txHash FROM wallet_transfers WHERE chain_id = ? ORDER BY block DESC, log_index DESC LIMIT ?`).all(chainId, SHOWN);
    return [{
      network: name, usdc: usdc(last.units), eth: decimal(last.wei, 18), asOf: at(last.blockMs), block: last.block,
      records: last.matches ? "match the balance" : "do not match the balance. Run sync again, or name another node",
      notFinal: last.pendingIn || last.pendingOut ? { in: usdc(last.pendingIn), out: usdc(last.pendingOut) } : undefined,
      latestTransfers: transfers.map(({ id, direction, units, blockMs, counterparty, txHash }) => ({
        id, direction, usdc: usdc(units), at: at(blockMs), counterparty, transaction: txHash })),
    }];
  });
  return readings.length ? readings : undefined;
}
