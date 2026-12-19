/**
 * Automaton SIWE / SIWS Provisioning
 *
 * Uses the selected identity to request an API key for Conway API access.
 * Adapted from conway-mcp/src/cli/provision.ts
 */

import fs from "fs";
import path from "path";
import { SiweMessage } from "siwe";
import { getAutomatonDir } from "./wallet.js";
import type { ProvisionResult } from "../types.js";
import { ResilientHttpClient } from "../conway/http-client.js";
import type { ChainIdentity } from "./chain.js";
import { buildSiwsMessage, signSiwsMessage } from "./siws.js";

const httpClient = new ResilientHttpClient();

const DEFAULT_API_URL = "https://api.conway.tech";

/**
 * Load the API key from config.json in the active state directory, if present.
 */
export function loadApiKeyFromConfig(): string | null {
  const configPath = path.join(getAutomatonDir(), "config.json");
  if (!fs.existsSync(configPath)) return null;
  try {
    const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    return config.apiKey || null;
  } catch {
    return null;
  }
}

/**
 * A fresh wizard must not overwrite a concurrent installation. Only explicit
 * reprovisioning can replace config.json in an existing signed profile.
 */
export function saveProvisioning(apiKey: string, walletAddress: string, flag: "w" | "wx"): void {
  const dir = getAutomatonDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const configPath = path.join(dir, "config.json");
  const config = {
    apiKey,
    walletAddress,
    provisionedAt: new Date().toISOString(),
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), {
    flag, mode: 0o600,
  });
}

/**
 * Request a key by SIWE or SIWS. The caller handles persistence separately:
 * 1. Accept the caller’s verified signer; never create or reload one here
 * 2. Get nonce from Conway API
 * 3. Sign SIWE message
 * 4. Verify signature -> get JWT
 * 5. Create API key
 */
export async function provision(
  identity: ChainIdentity,
  apiUrl?: string,
): Promise<ProvisionResult> {
  const url = apiUrl || process.env.CONWAY_API_URL || DEFAULT_API_URL;
  const address = identity.address;
  const isSolana = identity.chainType === "solana";

  // 2. Get nonce
  const nonceResp = await httpClient.request(`${url}/v1/auth/nonce`, {
    method: "POST",
  });
  if (!nonceResp.ok) {
    throw new Error(
      `Failed to get nonce: ${nonceResp.status}`,
    );
  }
  const { nonce } = (await nonceResp.json()) as { nonce: unknown };
  if (typeof nonce !== "string" || !nonce.trim()) throw new Error("Missing provisioning nonce.");

  let messageString: string;
  let signature: string;

  if (isSolana) {
    // 3a. SIWS path: Sign-In With Solana
    const siwsMsg = buildSiwsMessage({
      domain: "conway.tech",
      address,
      statement: "Sign in to Conway as an Automaton to provision an API key.",
      uri: `${url}/v1/auth/verify`,
      nonce,
      issuedAt: new Date().toISOString(),
      chainId: "mainnet",
    });
    messageString = siwsMsg;
    signature = await signSiwsMessage(siwsMsg, identity);
  } else {
    // 3b. SIWE path: Sign-In With Ethereum (unchanged)
    const siweMessage = new SiweMessage({
      domain: "conway.tech",
      address,
      statement:
        "Sign in to Conway as an Automaton to provision an API key.",
      uri: `${url}/v1/auth/verify`,
      version: "1",
      chainId: 8453, // Base
      nonce,
      issuedAt: new Date().toISOString(),
    });
    messageString = siweMessage.prepareMessage();
    signature = await identity.signMessage(messageString);
  }

  // 4. Verify signature -> get JWT
  const verifyBody: Record<string, string> = { message: messageString, signature };
  if (isSolana) {
    verifyBody.chain_type = "solana";
  }

  const verifyResp = await httpClient.request(`${url}/v1/auth/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(verifyBody),
  });

  if (!verifyResp.ok) {
    const protocol = isSolana ? "SIWS" : "SIWE";
    throw new Error(
      `${protocol} verification failed: ${verifyResp.status}`,
    );
  }

  const { access_token } = (await verifyResp.json()) as {
    access_token: unknown;
  };
  if (typeof access_token !== "string" || !access_token.trim()) throw new Error("Missing provisioning token.");

  // 5. Create API key
  const keyResp = await httpClient.request(`${url}/v1/auth/api-keys`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${access_token}`,
    },
    body: JSON.stringify({ name: "conway-automaton" }),
  });

  if (!keyResp.ok) {
    throw new Error(
      `Failed to create API key: ${keyResp.status}`,
    );
  }

  const { key, key_prefix } = (await keyResp.json()) as {
    key: string;
    key_prefix: string;
  };

  if (typeof key !== "string" || !key.trim()) throw new Error("Missing Conway key in response.");

  return { apiKey: key, walletAddress: address, keyPrefix: key_prefix };
}

/**
 * Register the automaton's creator as its parent with Conway.
 * This allows the creator to see automaton logs and inference calls.
 */
export async function registerParent(
  creatorAddress: string,
  apiUrl?: string,
): Promise<void> {
  const url = apiUrl || process.env.CONWAY_API_URL || DEFAULT_API_URL;
  const apiKey = loadApiKeyFromConfig();
  if (!apiKey) {
    throw new Error("Must provision API key before registering parent");
  }

  const resp = await httpClient.request(`${url}/v1/automaton/register-parent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: apiKey,
    },
    body: JSON.stringify({ creatorAddress }),
  });

  // Endpoint may not exist yet -- fail gracefully
  if (!resp.ok && resp.status !== 404) {
    throw new Error(
      `Failed to register parent: ${resp.status} ${await resp.text()}`,
    );
  }
}
