/** No provider, real identity or outbound messages. Signing and HTTP are test doubles. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getAddress } from "viem";
import { runCommand } from "../runtime.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { getConfigPath, loadRuntimeConfig } from "../config.js";
import { StructuredLogger } from "../observability/logger.js";
import * as wallet from "../identity/wallet.js";
import * as prompts from "../setup/prompts.js";
import * as identity from "../identity/provision.js";
import type { ChainType } from "../identity/chain.js";
import { createTestIdentity } from "./mocks.js";

let home: string;
let root: string;
let messages: string[];
const runSigned = vi.fn(async () => {});
const sign = vi.fn(async (_message: string) => "fixture-signature");
const fetchStub = vi.fn<typeof fetch>();
const setup = ["--setup", "--backend", "conway", "--wallet"];
const endpoint = "https://fixture.invalid";
const command = (...args: string[]) => runCommand(parseRuntimeCommand(args), runSigned);

function signer(chainType: ChainType): wallet.StoredWallet {
  const { account, address } = createTestIdentity();
  return {
    account, chainType,
    chainIdentity: { chainType, address: chainType === "evm" ? getAddress(address) : "solana-fixture", signMessage: sign },
  };
}

function writeSigned(chain: ChainType) {
  const stored = signer(chain);
  vi.mocked(wallet.readStoredWallet).mockReturnValue(stored);
  fs.mkdirSync(root);
  fs.writeFileSync(getConfigPath(), JSON.stringify({
    backend: "conway", walletEnabled: true, chainType: chain, walletAddress: stored.chainIdentity.address,
    creatorAddress: "creator", genesisPrompt: "fixture", name: "fixture", conwayApiUrl: endpoint,
  }));
}

function approvedResponses() {
  fetchStub.mockResolvedValueOnce(Response.json({ nonce: "fixture12345" }))
    .mockResolvedValueOnce(Response.json({ access_token: "mock-response" }))
    .mockResolvedValueOnce(Response.json({ key: "private-fixture", key_prefix: "hidden-prefix" }));
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-wizard-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("CONWAY_API_URL", endpoint);
  vi.stubEnv("CONWAY_SANDBOX_ID", undefined);
  root = path.dirname(getConfigPath());
  sign.mockClear();
  runSigned.mockClear();
  fetchStub.mockReset().mockRejectedValue(new Error("Unexpected request"));
  vi.stubGlobal("fetch", fetchStub);
  vi.spyOn(wallet, "readStoredWallet").mockReturnValue(undefined);
  vi.spyOn(wallet, "getWallet").mockImplementation(async (chain) => ({ ...signer(chain ?? "evm"), isNew: true }));
  vi.spyOn(prompts, "promptOptional").mockResolvedValue("");
  vi.spyOn(prompts, "promptMultiline").mockResolvedValue("test only");
  vi.spyOn(prompts, "promptRequired").mockResolvedValue("fixture");
  vi.spyOn(prompts, "promptAddress").mockResolvedValue("creator");
  vi.spyOn(prompts, "promptWithDefault").mockImplementation(async (_label, value) => value);
  messages = [];
  vi.spyOn(console, "log").mockImplementation((...args) => { messages.push(args.join(" ")); });
  StructuredLogger.setSink((entry) => messages.push(entry.message));
});

afterEach(() => {
  StructuredLogger.resetSink();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  expect(runSigned).not.toHaveBeenCalled();
  expect(messages.join(" ")).not.toMatch(/private-fixture|hidden-prefix|fixture-signature|mock-response|private-error/);
});

it.each(["evm", "solana"] as const)("provisions with the checked %s identity without reloading or creating a wallet", async (chain) => {
  writeSigned(chain);
  vi.stubEnv("CONWAY_API_URL", "https://different.invalid");
  approvedResponses();
  await command("--provision");
  expect(wallet.readStoredWallet).toHaveBeenCalledOnce();
  expect(wallet.getWallet).not.toHaveBeenCalled();
  expect(sign).toHaveBeenCalledOnce();
  expect(sign.mock.calls[0][0]).toContain(signer(chain).chainIdentity.address);
  expect(fetchStub.mock.calls.map(([url]) => url)).toEqual(
    ["nonce", "verify", "api-keys"].map((op) => `${endpoint}/v1/auth/${op}`),
  );
  const verify = JSON.parse(String(fetchStub.mock.calls[1][1]?.body));
  expect(verify.signature).toBe("fixture-signature");
  expect(verify.chain_type).toBe(chain === "solana" ? "solana" : undefined);
  expect(identity.loadApiKeyFromConfig()).toBe("private-fixture");
  expect(messages.join(" ")).toContain("key saved");
});

it("sanitizes provisioning failures, with no output or write of response content", async () => {
  writeSigned("evm");
  fetchStub.mockResolvedValueOnce(new Response("private-error", { status: 403 }));
  await expect(command("--provision")).rejects.toThrow(/^Conway provisioning failed\. Check the endpoint and installation before retrying\.$/);
  expect(sign).not.toHaveBeenCalled();
  expect(fs.readdirSync(root)).toEqual(["automaton.json"]);
});

it.each(["nonce", "access_token", "key"])("stops at a missing %s without replacing saved credentials", async (field) => {
  writeSigned("solana");
  const file = path.join(root, "config.json");
  const original = JSON.stringify({ apiKey: "inert-saved-value" });
  fs.writeFileSync(file, original);
  const replies = [
    { nonce: "fixture12345" }, { access_token: "mock-response" }, { key: "private-fixture" },
  ];
  const missing = replies.findIndex((reply) => field in reply);
  for (const reply of replies.slice(0, missing)) fetchStub.mockResolvedValueOnce(Response.json(reply));
  fetchStub.mockResolvedValueOnce(Response.json({}));
  await expect(command("--provision")).rejects.toThrow(/provisioning failed/);
  expect(fetchStub).toHaveBeenCalledTimes(missing + 1);
  expect(sign).toHaveBeenCalledTimes(missing === 0 ? 0 : 1);
  expect(fs.readFileSync(file, "utf8")).toBe(original);
});

it.each(["evm", "solana"] as const)("persists both opt-ins in fresh %s setup without starting the agent", async (chain) => {
  vi.mocked(prompts.promptOptional).mockResolvedValueOnce(chain);
  approvedResponses();
  await command(...setup);
  expect(sign).toHaveBeenCalledOnce();
  expect(wallet.getWallet).toHaveBeenCalledOnce();
  expect(wallet.getWallet).toHaveBeenCalledWith(chain);
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  expect(loadRuntimeConfig()).toMatchObject({
    backend: "conway", walletEnabled: true, chainType: chain, conwayApiKey: "private-fixture",
    walletAddress: signer(chain).chainIdentity.address, conwayApiUrl: endpoint,
  });
  expect(fs.statSync(getConfigPath()).mode & 0o777).toBe(0o600);
  expect(fs.existsSync(path.join(root, "state.db"))).toBe(false);
  await expect(command(...setup)).rejects.toThrow(/fresh/);
  expect(wallet.getWallet).toHaveBeenCalledOnce();
});

it("keeps signed startup disabled if provisioning fails and manual entry is skipped", async () => {
  fetchStub.mockResolvedValueOnce(new Response("private-error", { status: 403 }));
  await command(...setup);
  expect(fetchStub).toHaveBeenCalledOnce();
  expect(sign).not.toHaveBeenCalled();
  expect(identity.loadApiKeyFromConfig()).toBeNull();
  expect(loadRuntimeConfig()).toMatchObject({ backend: "conway", walletEnabled: true, conwayApiKey: "" });
  await expect(command("--run")).rejects.toThrow(/saved Conway key/);
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
});

it("does not replace a provisioning file created while a signed request is in progress", async () => {
  const file = path.join(root, "config.json");
  sign.mockImplementationOnce(async () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(file, "competing file");
    return "fixture-signature";
  });
  approvedResponses();
  await expect(command(...setup)).rejects.toThrow(/EEXIST/);
  expect(fs.readFileSync(file, "utf8")).toBe("competing file");
  expect(fs.existsSync(getConfigPath())).toBe(false);
});

it("never runs the wizard for a missing profile with old state or over an existing file", async () => {
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "existing"), "fixture");
  await expect(command(...setup)).rejects.toThrow(/fresh/);
  fs.writeFileSync(getConfigPath(), "bad JSON");
  await expect(command(...setup)).rejects.toThrow(/fresh/);
  expect(prompts.promptOptional).not.toHaveBeenCalled();
  expect(wallet.getWallet).not.toHaveBeenCalled();
  expect(fetchStub).not.toHaveBeenCalled();
});

it("rechecks for a competing installation after the initial prompt", async () => {
  vi.mocked(prompts.promptOptional).mockImplementationOnce(async () => {
    fs.mkdirSync(root);
    fs.writeFileSync(getConfigPath(), "competing file");
    return "evm";
  });
  await expect(command(...setup)).rejects.toThrow(/fresh/);
  expect(wallet.getWallet).not.toHaveBeenCalled();
  expect(fetchStub).not.toHaveBeenCalled();
  expect(fs.readFileSync(getConfigPath(), "utf8")).toBe("competing file");
});

it("does not replace a profile created during the rest of the wizard", async () => {
  approvedResponses();
  vi.mocked(prompts.promptAddress).mockImplementationOnce(async () => {
    fs.writeFileSync(getConfigPath(), "competing file");
    return "creator";
  });
  await expect(command(...setup)).rejects.toThrow(/EEXIST/);
  expect(fs.readFileSync(getConfigPath(), "utf8")).toBe("competing file");
  expect(fs.existsSync(path.join(root, "heartbeat.yml"))).toBe(false);
});
