import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectBackend, requireSignedWallet } from "../backends/index.js";
import { createConfig, saveNewLocalConfig } from "../config.js";
import * as wallet from "../identity/wallet.js";
import type { ConwayConfig, RuntimeConfig } from "../types.js";

let home: string;
const transport = vi.fn<typeof fetch>();

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-backend-"));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", transport.mockReset());
  vi.spyOn(wallet, "readStoredWallet");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

function signed(address: string, sandboxId = "sandbox"): ConwayConfig {
  return {
    ...createConfig({
      name: "fixture", genesisPrompt: "Local tests only", apiKey: "inert",
      registeredWithConway: false, creatorAddress: "fixture", sandboxId, walletAddress: address,
    }),
    backend: "conway", walletEnabled: true,
  };
}

async function fixture(sandboxId?: string, chain: "evm" | "solana" = "evm") {
  // Ephemeral, unfunded identities only. No signing, registration or chain traffic.
  const { chainIdentity } = await wallet.getWallet(chain);
  return { ...signed(chainIdentity.address, sandboxId), chainType: chain };
}

describe("backend capabilities", () => {
  it("ignores stale wallet, sandbox, keys and environment on a local profile", () => {
    const local = saveNewLocalConfig();
    fs.writeFileSync(wallet.getWalletPath(), "unreadable fixture");
    vi.stubEnv("CONWAY_API_KEY", "ignored");
    const backend = selectBackend({ ...signed("fixture"), ...local });
    expect(backend).toStrictEqual({ backend: "local", compute: null, finance: null });
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    { backend: "conway", walletEnabled: false }, { backend: "other", walletEnabled: true },
    { backend: "local", walletEnabled: true }, { backend: "conway", walletEnabled: "true" },
  ])("refuses invalid untyped selection %# before reading anything", (overrides) => {
    const value = { ...signed("fixture"), ...overrides } as RuntimeConfig;
    expect(() => selectBackend(value)).toThrow(/Unsupported backend/);
    expect(() => requireSignedWallet(value as ConwayConfig)).toThrow(/explicitly enabled/);
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it("requires a key before looking for a signer on a normal run", () => {
    expect(() => selectBackend({ ...signed("fixture"), conwayApiKey: "" })).toThrow(/saved Conway key/);
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not create a missing signing wallet", () => {
    expect(() => selectBackend(signed("fixture"))).toThrow(/Missing signing wallet/);
    expect(fs.readdirSync(home)).toEqual([]);
    expect(transport).not.toHaveBeenCalled();
  });

  it("leaves malformed wallet material alone and out of the error", async () => {
    saveNewLocalConfig();
    fs.writeFileSync(wallet.getWalletPath(), "private fixture data");
    expect(() => selectBackend(signed("fixture"))).toThrow(/^Cannot read the stored wallet\./);
    await expect(wallet.getWallet()).rejects.toThrow(/^Cannot read the stored wallet\./);
    expect(fs.readFileSync(wallet.getWalletPath(), "utf8")).toBe("private fixture data");
  });

  it("will not follow a dangling wallet link to create a new identity", async () => {
    saveNewLocalConfig();
    const destination = path.join(home, "missing");
    fs.symlinkSync(destination, wallet.getWalletPath());
    await expect(wallet.getWallet()).rejects.toThrow(/Cannot read/);
    expect(fs.existsSync(destination)).toBe(false);
  });

  it.each(["evm", "solana"] as const)("checks chain and address for a saved %s wallet", async (chain) => {
    const config = await fixture("sandbox", chain);
    const backend = selectBackend(config);
    expect(backend.wallet.chainType).toBe(chain);
    expect(backend.wallet.chainIdentity.address).toBe(config.walletAddress);
    expect(() => selectBackend({ ...config, walletAddress: "not the stored address" })).toThrow(/does not match/);
    expect(() => selectBackend({ ...config, chainType: chain === "evm" ? "solana" : "evm" })).toThrow(/does not match/);
    expect(transport).not.toHaveBeenCalled();
  });

  it("exposes a balance read without giving compute access to finance or transfers", async () => {
    transport.mockResolvedValueOnce(Response.json({ balance_cents: 14 }));
    const config = await fixture();
    const backend = selectBackend({ ...config, walletAddress: config.walletAddress.toLowerCase() });
    expect(Object.keys(backend.finance)).toEqual(["getCreditsBalance"]);
    expect(backend.compute).not.toHaveProperty("getCreditsBalance");
    expect(backend.compute).not.toHaveProperty("transferCredits");
    await expect(backend.finance.getCreditsBalance()).resolves.toBe(14);
    expect(transport).toHaveBeenCalledOnce();
  });

  it.each(["", "   ", "null", "undefined"])("never interprets %j as permission for host access", async (id) => {
    const backend = selectBackend(await fixture(id));
    expect(backend.compute).toBeNull();
    const target = path.join(home, "untouched");
    for (const client of [backend.client, backend.client.createScopedClient(id)]) {
      await expect(client.exec("true")).rejects.toThrow(/requires a sandbox/);
      await expect(client.readFile(target)).rejects.toThrow(/requires a sandbox/);
      await expect(client.writeFile(target, "test")).rejects.toThrow(/requires a sandbox/);
      await expect(client.exposePort(1234)).rejects.toThrow(/requires a sandbox/);
      await expect(client.removePort(1234)).rejects.toThrow(/requires a sandbox/);
    }
    expect(fs.existsSync(target)).toBe(false);
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not switch to the host after a mocked 403 or an empty child scope", async () => {
    transport.mockImplementation(async () => new Response(null, { status: 403 }));
    const backend = selectBackend(await fixture());
    if (!backend.compute) throw new Error("Expected sandbox capability");
    const target = path.join(home, "unchanged");
    fs.writeFileSync(target, "original");
    await expect(backend.compute.exec("true")).rejects.toThrow(/403/);
    await expect(backend.compute.readFile(target)).rejects.toThrow(/403/);
    await expect(backend.compute.writeFile(target, "replacement")).rejects.toThrow(/403/);
    await expect(backend.client.createScopedClient("").readFile(target)).rejects.toThrow(/requires a sandbox/);
    expect(fs.readFileSync(target, "utf8")).toBe("original");
    expect(transport).toHaveBeenCalledTimes(3);
  });
});
