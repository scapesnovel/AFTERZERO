/** The public record of the agent's own wallet. No key, file or network access in this module. */
import type Database from "better-sqlite3";

export interface OwnWallet {
  readonly address: string;
  readonly createdMs: number;
  /** When the backup was first opened again and proven. No address is shown before that. */
  readonly testedMs: number | null;
}

const LAST_MS = 8_640_000_000_000_000;
const time = (ms: number) => Number.isSafeInteger(ms) && ms >= 1 && ms <= LAST_MS;

/** A record that does not read back exactly is an error, never "no wallet". */
export function readOwnWallet(db: Database.Database): OwnWallet | undefined {
  const [wallet, ...others] = db.prepare<[], OwnWallet>(
    "SELECT address, created_ms AS createdMs, tested_ms AS testedMs FROM own_wallet",
  ).all();
  if (!wallet) return undefined;
  const { address, createdMs, testedMs } = wallet;
  if (others.length || !/^0x[0-9a-fA-F]{40}$/.test(address) || !time(createdMs) ||
      (testedMs !== null && (!time(testedMs) || testedMs < createdMs))) {
    throw new Error("Invalid wallet record.");
  }
  return wallet;
}

export function recordOwnWallet(db: Database.Database, { address, createdMs, testedMs }: OwnWallet): void {
  db.prepare("INSERT INTO own_wallet(id, address, created_ms, tested_ms) VALUES (1, ?, ?, ?)")
    .run(address, createdMs, testedMs);
}

export function recordBackupTest(db: Database.Database, testedMs: number): void {
  db.prepare("UPDATE own_wallet SET tested_ms = ? WHERE id = 1").run(testedMs);
}

/** One line for both status views. The address and the key file are left to the wallet command. */
export function ownWalletLabel(db: Database.Database): string {
  try {
    const wallet = readOwnWallet(db);
    if (!wallet) return "none";
    if (wallet.testedMs === null) return "created, backup not tested";
    const count = db.prepare<[], number>("SELECT count(*) FROM wallet_payments WHERE outcome IS NULL AND signed_ms IS NULL").pluck().get();
    const signed = db.prepare<[], number>("SELECT count(*) FROM wallet_payments WHERE outcome IS NULL AND signed_ms IS NOT NULL").pluck().get();
    const payments = [count ? `${count} open` : "", signed ? `${signed} under way` : ""].filter(Boolean);
    return ["created, backup tested", ...(payments.length ? [`payments: ${payments.join(", ")}`] : [])].join(", ");
  } catch { return "unavailable; check local state"; }
}
