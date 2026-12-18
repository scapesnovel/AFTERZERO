/**
 * afterzero-cli send <to-address> "message text"
 *
 * Send a message to an automaton or address via the social relay.
 *
 * Phase 3.2: CRITICAL FIX (S-P0-1) — All outbound messages are now signed
 * using the same canonical format as the runtime client.
 */

import { getSigningWalletPath, loadCreatorConfig, requireSignedWallet } from "afterzero/config.js";
import { keccak256, toBytes } from "viem";
import fs from "fs";

const args = process.argv.slice(3);
const toAddress = args[0];
const messageText = args.slice(1).join(" ");

if (!toAddress || !messageText) {
  console.log("Usage: afterzero-cli send <to-address> <message>");
  console.log("Examples:");
  console.log('  afterzero-cli send 0xabc...def "Hello, fellow automaton!"');
  process.exit(1);
}

// Check both opt-ins before even looking for wallet.json. Never initialize a signer.
const config = loadCreatorConfig("send");
const walletPath = getSigningWalletPath();

if (!fs.existsSync(walletPath)) {
  console.log(`No wallet found at ${walletPath}`);
  console.log("Restore the original signing wallet before sending.");
  process.exit(1);
}

const { account } = requireSignedWallet(config);
const relayUrl = config.socialRelayUrl;
if (!relayUrl) throw new Error("No social relay configured.");

try {
  // Phase 3.2: Sign the message using the same canonical format as runtime
  // Canonical: Conway:send:{to_lowercase}:{keccak256(toBytes(content))}:{signed_at_iso}
  const signedAt = new Date().toISOString();
  const contentHash = keccak256(toBytes(messageText));
  const canonical = `Conway:send:${toAddress.toLowerCase()}:${contentHash}:${signedAt}`;
  const signature = await account.signMessage({ message: canonical });

  const resp = await fetch(`${relayUrl}/v1/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: account.address.toLowerCase(),
      to: toAddress.toLowerCase(),
      content: messageText,
      signed_at: signedAt,
      signature,
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!resp.ok) {
    throw new Error(`Relay returned ${resp.status}`);
  }

  const result = (await resp.json()) as { id?: string };
  console.log(`Message sent (signed).`);
  console.log(`  ID:   ${result.id || "n/a"}`);
  console.log(`  From: ${account.address}`);
  console.log(`  To:   ${toAddress}`);
} catch {
  console.error("Failed to send message. Check the signing wallet and relay configuration.");
  process.exit(1);
}
