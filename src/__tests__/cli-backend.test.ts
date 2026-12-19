import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getConfigPath, loadCreatorConfig, saveNewLocalConfig, requireSignedWallet } from "../config.js";
import * as wallet from "../identity/wallet.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase, getLocalActivity } from "../state/database.js";
import { recordLocalSurvival } from "../survival/local.js";

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-creator-"));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
  vi.spyOn(wallet, "readStoredWallet");
});

afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(requests).toBe(0);
});

function write(overrides: object) {
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify({
    name: "fixture", creatorAddress: "creator", genesisPrompt: "Only tests.", walletAddress: "fixture",
    conwayApiKey: "ignored", ...overrides,
  }));
}

it.each(["fund", "send"] as const)("rejects %s without signed authority before any wallet read", (action) => {
  expect(() => loadCreatorConfig(action)).toThrow();
  saveNewLocalConfig();
  expect(() => loadCreatorConfig(action)).toThrow();
  for (const raw of [{}, { backend: "conway" }, { backend: "invalid" }, { backend: "local", walletEnabled: false }]) {
    write(raw);
    expect(() => loadCreatorConfig(action)).toThrow();
  }
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
});

it("stops funding if no key or no matching identity is available", () => {
  write({ backend: "conway", walletEnabled: true, conwayApiKey: "" });
  expect(() => loadCreatorConfig("fund")).toThrow(/saved Conway key/);
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  write({ backend: "conway", walletEnabled: true });
  expect(() => loadCreatorConfig("fund")).toThrow(/Missing signing wallet/);
  expect(fs.existsSync(wallet.getWalletPath())).toBe(false);
});

it("stops EVM-only send before reading a Solana signer", () => {
  write({ backend: "conway", walletEnabled: true, chainType: "solana" });
  expect(() => loadCreatorConfig("send")).toThrow(/EVM/);
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
});

it("allows explicit matching fixture profiles without sending anything", async () => {
  const { chainIdentity } = await wallet.getWallet();
  write({ backend: "conway", walletEnabled: true, walletAddress: chainIdentity.address });
  const config = loadCreatorConfig("send");
  expect(requireSignedWallet(config).chainIdentity.address).toBe(chainIdentity.address);
  expect(loadCreatorConfig("fund").walletAddress).toBe(chainIdentity.address);
});

it("projects only a validated local observation and the earliest retry time", () => {
  const db = createDatabase(":memory:");
  try {
    const { id } = getOrCreateLocalIdentity(db);
    db.setKV("current_tier", "high");
    db.setKV(`local_survival:${id}`, "private-invalid-record");
    expect(getLocalActivity(db).lastTier).toBe("not observed");
    const retryAtMs = Date.now() + 180_000;
    const result = recordLocalSurvival(db, id, { servicesReady: true, freeCapacity: "rate_limited", retryAtMs });
    const time = new Date(result.observedAtMs).toISOString();
    expect(getLocalActivity(db).lastTier).toBe(`waiting (rate limited) at ${time}; not before ${new Date(retryAtMs).toISOString()}`);
  } finally { db.close(); }
});

it("keeps status and logs separate from old activity, including before initialization", () => {
  const db = createDatabase(":memory:");
  try {
    db.setAgentState("dead");
    const turn = {
      timestamp: new Date().toISOString(), state: "running" as const, thinking: "text", toolCalls: [],
      tokenUsage: { totalTokens: 2, promptTokens: 1, completionTokens: 1 }, costCents: 0,
    };
    db.insertTurn({ ...turn, id: "signed" });
    expect(getLocalActivity(db)).toMatchObject({ id: undefined, count: 0, turns: [], state: "not started" });
    expect(db.getIdentity("localId")).toBeUndefined();
    const { id } = getOrCreateLocalIdentity(db);
    db.setKV("local_state", "waiting");
    db.setKV("local_last_heartbeat", "fixture");
    db.insertTurn({ ...turn, id: `local:${id}:1` });
    db.insertTurn({ ...turn, id: `local:${id}:2` });
    db.insertTurn({ ...turn, id: "local:another:1" });
    expect(getLocalActivity(db, 1)).toMatchObject({
      id, count: 2, turns: [{ id: `local:${id}:2` }], heartbeat: "fixture", state: "waiting",
    });
    expect(getLocalActivity(db, 0).turns).toEqual([]);
    expect(getLocalActivity(db).turns.map((t) => t.id)).toEqual([`local:${id}:1`, `local:${id}:2`]);
    expect(db.getAgentState()).toBe("dead");
  } finally {
    db.close();
  }
});

it("keeps newer local records out of signed history, count and per-turn tools", () => {
  const file = path.join(home, "profile.db");
  const db = createDatabase(file);
  const signed = createDatabase(file, "signed");
  try {
    const turn = {
      state: "running" as const, thinking: "fixture", toolCalls: [],
      tokenUsage: { totalTokens: 2, promptTokens: 1, completionTokens: 1 }, costCents: 0,
    };
    const { id } = getOrCreateLocalIdentity(db);
    const localId = `local:${id}:1`;
    const tool = { id: "fixture", name: "save_local_note", arguments: {}, result: "ok", durationMs: 1 };
    db.insertTurn({ ...turn, id: localId, timestamp: new Date(2).toISOString() });
    db.insertToolCall(localId, tool);
    expect(signed.getTurnCount()).toBe(0);
    expect(signed.getRecentTurns(3)).toEqual([]);
    db.insertTurn({ ...turn, id: "signed", timestamp: new Date(1).toISOString() });
    db.insertTurn({ ...turn, id: "local:another:1", timestamp: new Date(3).toISOString() });
    expect(signed.getTurnCount()).toBe(1);
    expect(signed.getRecentTurns(1).map((t) => t.id)).toEqual(["signed"]);
    expect(signed.getTurnById("signed")?.thinking).toBe("fixture");
    expect(signed.getTurnById(localId)).toBeUndefined();
    expect(signed.getToolCallsForTurn(localId)).toEqual([]);
    expect(db.getTurnCount()).toBe(3);
    expect(db.getToolCallsForTurn(localId)).toEqual([tool]);
    expect(getLocalActivity(db, 1).turns[0].id).toBe(localId);
  } finally {
    signed.close();
    db.close();
  }
});
