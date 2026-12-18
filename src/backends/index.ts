/** Capabilities available after selecting a profile. Selection itself makes no requests. */
import type { ConwayClient, ConwayConfig, LocalConfig, RuntimeConfig } from "../types.js";
import { createConwayClient, normalizeSandboxId } from "../conway/client.js";
import { normalizeAddress } from "../identity/chain.js";
import { readStoredWallet, type StoredWallet } from "../identity/wallet.js";
import { assertNoStrandedWallet } from "../state-dir.js";

export type ComputeBackend = Pick<ConwayClient,
  "exec" | "readFile" | "writeFile" | "exposePort" | "removePort"
>;
export type FinanceSource = Pick<ConwayClient, "getCreditsBalance">;

export interface LocalBackend {
  readonly backend: "local";
  readonly compute: null;
  readonly finance: null;
}

export interface SignedBackend {
  readonly backend: "conway";
  readonly compute: ComputeBackend | null;
  readonly finance: FinanceSource;
  readonly wallet: StoredWallet;
  /** Compatibility for signed tools, registration and the signed heartbeat only. */
  readonly client: ConwayClient;
}

/** Check both switches at the boundary even for callers outside TypeScript. */
export function requireSignedWallet(config: ConwayConfig): StoredWallet {
  if (config.backend !== "conway" || config.walletEnabled !== true) {
    throw new Error("Conway and the wallet must both be explicitly enabled.");
  }
  assertNoStrandedWallet();
  const wallet = readStoredWallet();
  if (!wallet) throw new Error("Missing signing wallet. Restore the original wallet before continuing.");
  const chain = wallet.chainType;
  if ((config.chainType ?? "evm") !== chain ||
      normalizeAddress(wallet.chainIdentity.address, chain) !== normalizeAddress(config.walletAddress, chain)) {
    throw new Error("Stored wallet does not match the configured address and chain.");
  }
  return wallet;
}

export function selectBackend(config: LocalConfig): LocalBackend;
export function selectBackend(config: ConwayConfig): SignedBackend;
export function selectBackend(config: RuntimeConfig): LocalBackend | SignedBackend;
export function selectBackend(config: RuntimeConfig): LocalBackend | SignedBackend {
  if (config.backend === "local" && config.walletEnabled === false) {
    return { backend: "local", compute: null, finance: null };
  }
  if (config.backend !== "conway" || config.walletEnabled !== true) {
    throw new Error("Unsupported backend or wallet selection.");
  }
  if (!config.conwayApiKey?.trim()) throw new Error("A saved Conway key is required.");
  const wallet = requireSignedWallet(config);
  const sandboxId = normalizeSandboxId(config.sandboxId);
  const client = createConwayClient({
    apiUrl: config.conwayApiUrl, apiKey: config.conwayApiKey, sandboxId, requireSandbox: true,
  });
  const { exec, readFile, writeFile, exposePort, removePort, getCreditsBalance } = client;
  return {
    backend: "conway",
    compute: sandboxId ? { exec, readFile, writeFile, exposePort, removePort } : null,
    finance: { getCreditsBalance },
    wallet,
    client,
  };
}
