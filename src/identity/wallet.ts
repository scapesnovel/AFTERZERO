/**
 * Automaton Wallet Management
 *
 * Creates and manages wallets for the automaton's identity and payments.
 * Supports both EVM (secp256k1/viem) and Solana (Ed25519/tweetnacl) wallets.
 * The private key is the automaton's sovereign identity.
 * Chain type is chosen at genesis and never changes.
 */

import type { PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import nacl from "tweetnacl";
import bs58 from "bs58";
import fs from "fs";
import path from "path";
import { randomUUID } from "node:crypto";
import type { WalletData } from "../types.js";
import type { ChainType } from "./chain.js";
import { EvmChainIdentity, SolanaChainIdentity } from "./chain.js";
import type { ChainIdentity } from "./chain.js";
import {
  WALLET_FILENAME,
  assertNoStrandedWallet,
  resolveStateDir,
} from "../state-dir.js";

/**
 * Create a stub PrivateKeyAccount for Solana wallets.
 * The stub has the Solana address but throws on any EVM signing attempt,
 * preventing accidental use of a random key.
 */
function createSolanaStubAccount(solanaAddress: string): PrivateKeyAccount {
  const throwSigning = () => {
    throw new Error(
      "Cannot use EVM signing methods on a Solana wallet. Use chainIdentity instead.",
    );
  };
  return {
    address: solanaAddress as any,
    publicKey: "0x" as any,
    source: "custom",
    type: "local",
    signMessage: throwSigning as any,
    signTypedData: throwSigning as any,
    signTransaction: throwSigning as any,
    sign: throwSigning as any,
  } as unknown as PrivateKeyAccount;
}

/**
 * The state directory that is in use: `~/.afterzero`, or `~/.automaton` on
 * an install from before the rename that has not been moved yet. Read from
 * the disk at every call (see `src/state-dir.ts`).
 */
export function getAutomatonDir(): string {
  return resolveStateDir();
}

/** The wallet file in the state directory that is in use. */
export function getWalletPath(): string {
  return path.join(getAutomatonDir(), WALLET_FILENAME);
}

/** Only our exact, private initialization leftovers are exempt from wallet-only grammar. */
export function isWalletInitializationTemporary(name: string): boolean {
  return /^\.wallet-init-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name);
}
function syncWalletDirectory(dir: string): void {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
/** No final wallet is removed, repaired or replaced, including a damaged one. */
export function clearWalletInitializationTemporaries(dir: string): void {
  try {
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })) return;
    const names = fs.readdirSync(dir).filter(isWalletInitializationTemporary);
    const final = fs.lstatSync(path.join(dir, WALLET_FILENAME), { throwIfNoEntry: false });
    // Validate all before deleting any; a second link is ours only when it is the final wallet.
    for (const name of names) {
      const stat = fs.lstatSync(path.join(dir, name));
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 ||
          (stat.nlink !== 1 && !(stat.nlink === 2 && final?.isFile() && stat.ino === final.ino && stat.dev === final.dev))) {
        throw new Error();
      }
    }
    for (const name of names) fs.unlinkSync(path.join(dir, name));
    if (names.length) syncWalletDirectory(dir);
  } catch {
    throw new Error("Wallet initialization leftovers are not private owned files. Inspect them before continuing.");
  }
}
/** Fsync a private temporary, then atomically publish without replacement.
 * Unlike rename, link is exclusive even if another creator wins between check and publication.
 * A kill after linking leaves two names for the SAME complete 0600 inode; retry removes only
 * the checked temporary name. The final wallet is never unlinked or overwritten. */
function publishWallet(file: string, data: WalletData): void {
  const dir = path.dirname(file), temporary = path.join(dir, `.wallet-init-${randomUUID()}`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, JSON.stringify(data, null, 2));
    fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    syncWalletDirectory(dir);
    fs.linkSync(temporary, file);
    syncWalletDirectory(dir);
    fs.unlinkSync(temporary);
    syncWalletDirectory(dir);
  } catch {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* Refuse below. */ } }
    try { fs.unlinkSync(temporary); syncWalletDirectory(dir); } catch { /* A safe leftover is retryable. */ }
    throw new Error("Wallet initialization stopped. Existing wallets are never replaced. Retry after checking the installation.");
  }
}

/**
 * Generate a Solana Ed25519 keypair.
 * Returns the 64-byte secret key (first 32 = private, last 32 = public).
 */
export function generateSolanaKeypair(): { secretKey: Uint8Array; publicKey: Uint8Array; address: string } {
  const keypair = nacl.sign.keyPair();
  return {
    secretKey: keypair.secretKey,
    publicKey: keypair.publicKey,
    address: bs58.encode(keypair.publicKey),
  };
}

export interface StoredWallet {
  account: PrivateKeyAccount;
  chainIdentity: ChainIdentity;
  chainType: ChainType;
}

/** Reading an existing installation is not permission to create a new signer. */
export function readStoredWallet(): StoredWallet | undefined {
  const file = getWalletPath();
  try {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
    if (!fs.statSync(file).isFile()) throw new Error();
    const data: WalletData = JSON.parse(fs.readFileSync(file, "utf8"));
    if (data.chainType === "solana" && data.secretKey) {
      const chainIdentity = new SolanaChainIdentity(bs58.decode(data.secretKey));
      return { account: createSolanaStubAccount(chainIdentity.address), chainIdentity, chainType: "solana" };
    }
    if ((data.chainType === undefined || data.chainType === "evm") && data.privateKey) {
      const account = privateKeyToAccount(data.privateKey);
      return { account, chainIdentity: new EvmChainIdentity(account), chainType: "evm" };
    }
  } catch {
    // Do not expose JSON, filesystem or key-decoder input in a command diagnostic.
  }
  throw new Error("Cannot read the stored wallet. Check wallet.json before continuing.");
}

/**
 * Get or create the automaton's wallet.
 * The private key IS the automaton's identity -- protect it.
 *
 * A new wallet is created only when no wallet can be found. If the old
 * directory (`~/.automaton`) holds a wallet that the directory in use does
 * not have, this throws a StateDirConflictError instead of creating a second
 * wallet next to the existing one.
 *
 * @param chainType - If creating a new wallet, which chain to use. Defaults to "evm".
 */
export async function getWallet(chainType?: ChainType): Promise<StoredWallet & { isNew: boolean }> {
  const existing = readStoredWallet();
  if (existing) return { ...existing, isNew: false };
  const stateDir = getAutomatonDir();
  const walletFile = path.join(stateDir, WALLET_FILENAME);
  if (!fs.existsSync(stateDir)) {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  }

  // Create new wallet, but never next to an existing one.
  assertNoStrandedWallet();
  const resolvedChain = chainType || "evm";

  if (resolvedChain === "solana") {
    const { secretKey, address } = generateSolanaKeypair();
    const solanaIdentity = new SolanaChainIdentity(secretKey);

    const walletData: WalletData = {
      chainType: "solana",
      secretKey: bs58.encode(secretKey),
      createdAt: new Date().toISOString(),
    };

    publishWallet(walletFile, walletData);

    const account = createSolanaStubAccount(address);
    return { account, chainIdentity: solanaIdentity, chainType: "solana", isNew: true };
  }

  // EVM wallet
  const privateKey = generatePrivateKey();
  const account = privateKeyToAccount(privateKey);

  const walletData: WalletData = {
    chainType: "evm",
    privateKey,
    createdAt: new Date().toISOString(),
  };

  publishWallet(walletFile, walletData);

  return { account, chainIdentity: new EvmChainIdentity(account), chainType: "evm", isNew: true };
}

/**
 * Get the wallet address without loading the full account.
 */
export function getWalletAddress(): string | null {
  const walletFile = getWalletPath();
  if (!fs.existsSync(walletFile)) {
    return null;
  }

  const walletData: WalletData = JSON.parse(
    fs.readFileSync(walletFile, "utf-8"),
  );

  if (walletData.chainType === "solana" && walletData.secretKey) {
    const secretKey = bs58.decode(walletData.secretKey);
    const keypair = nacl.sign.keyPair.fromSecretKey(secretKey);
    return bs58.encode(keypair.publicKey);
  }

  const account = privateKeyToAccount(walletData.privateKey!);
  return account.address;
}

/**
 * Load the full wallet account (needed for signing).
 * For Solana wallets, returns a proxy account.
 */
export function loadWalletAccount(): PrivateKeyAccount | null {
  const walletFile = getWalletPath();
  if (!fs.existsSync(walletFile)) {
    return null;
  }

  const walletData: WalletData = JSON.parse(
    fs.readFileSync(walletFile, "utf-8"),
  );

  if (walletData.chainType === "solana") {
    // Solana wallets don't have a PrivateKeyAccount; callers should use getWallet() instead
    return null;
  }

  return privateKeyToAccount(walletData.privateKey!);
}

/**
 * Get the chain type from the wallet file.
 */
export function getWalletChainType(): ChainType {
  const walletFile = getWalletPath();
  if (!fs.existsSync(walletFile)) {
    return "evm";
  }
  try {
    const walletData: WalletData = JSON.parse(
      fs.readFileSync(walletFile, "utf-8"),
    );
    return walletData.chainType || "evm";
  } catch {
    return "evm";
  }
}

export function walletExists(): boolean {
  return fs.existsSync(getWalletPath());
}
