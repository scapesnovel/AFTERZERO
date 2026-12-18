/**
 * The wallet and the configuration in the state directory that is in use.
 *
 * `src/identity/wallet.ts` and `src/config.ts` ask `src/state-dir.ts` where
 * the state directory is, at every call. These tests run them in temporary
 * home directories: a new install (`~/.afterzero`), an install from before
 * the rename (`~/.automaton`), an install that has been moved, and the one
 * case in which no new wallet may be created.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { privateKeyToAccount } from "viem/accounts";
import {
  createConfig, getConfigPath, getSigningWalletPath, loadConfig, resolvePath, saveConfig,
} from "../config.js";
import {
  getAutomatonDir,
  getWallet,
  getWalletAddress,
  getWalletChainType,
  getWalletPath,
  loadWalletAccount,
  walletExists,
} from "../identity/wallet.js";
import { StateDirConflictError, migrateStateDir, stateDirLocations } from "../state-dir.js";
import { DEFAULT_CONFIG } from "../types.js";

// The first account of the public Hardhat test mnemonic. It is published in
// the Hardhat documentation and holds nothing; it is not a secret.
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const TEST_ADDRESS = privateKeyToAccount(TEST_KEY).address;
const TEST_WALLET_BYTES = JSON.stringify(
  { chainType: "evm", privateKey: TEST_KEY, createdAt: "2026-01-01T00:00:00.000Z" },
  null,
  2,
);

let home: string;
let current: string;
let legacy: string;
let savedHome: string | undefined;

function makeHome(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-wallet-config-")));
}

function makeStateDir(dir: string, options: { wallet?: boolean } = {}): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (options.wallet) {
    fs.writeFileSync(path.join(dir, "wallet.json"), TEST_WALLET_BYTES, { mode: 0o600 });
  }
}

function nameExists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function modeOf(target: string): number {
  return fs.statSync(target).mode & 0o777;
}

function configParams(): Parameters<typeof createConfig>[0] {
  return {
    name: "test-agent",
    genesisPrompt: "Be useful.",
    creatorAddress: "0x0000000000000000000000000000000000000001",
    registeredWithConway: false,
    sandboxId: "",
    walletAddress: TEST_ADDRESS,
    apiKey: "",
  };
}

beforeEach(() => {
  savedHome = process.env.HOME;
  home = makeHome();
  process.env.HOME = home;
  ({ current, legacy } = stateDirLocations(home));
});

afterEach(() => {
  if (savedHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = savedHome;
  }
  fs.rmSync(home, { recursive: true, force: true });
});

describe("the creator CLI's read-only wallet lookup", () => {
  it("names the expected wallet without creating it or a state directory", () => {
    expect(getSigningWalletPath()).toBe(path.join(current, "wallet.json"));
    expect(fs.readdirSync(home)).toEqual([]);
    makeStateDir(legacy);
    expect(getSigningWalletPath()).toBe(path.join(legacy, "wallet.json"));
    expect(fs.readdirSync(legacy)).toEqual([]);
    expect(nameExists(current)).toBe(false);
  });

  it("follows an existing wallet before and after a runtime migration but never initiates one", () => {
    makeStateDir(legacy, { wallet: true });
    const oldPath = getSigningWalletPath();
    expect(oldPath).toBe(path.join(legacy, "wallet.json"));
    const inode = fs.statSync(oldPath).ino;
    expect(nameExists(current)).toBe(false);
    expect(migrateStateDir(home).outcome).toBe("moved");
    expect(getSigningWalletPath()).toBe(path.join(current, "wallet.json"));
    expect(fs.statSync(getSigningWalletPath()).ino).toBe(inode);
  });

  it("chooses the current wallet when both installations have one", () => {
    makeStateDir(current, { wallet: true });
    makeStateDir(legacy, { wallet: true });
    expect(getSigningWalletPath()).toBe(path.join(current, "wallet.json"));
  });

  it("refuses to sign as a different installation when only the old directory has a wallet", () => {
    makeStateDir(current);
    makeStateDir(legacy, { wallet: true });
    expect(() => getSigningWalletPath()).toThrow(StateDirConflictError);
    expect(fs.readdirSync(current)).toEqual([]);
    expect(fs.readFileSync(path.join(legacy, "wallet.json"), "utf8")).toBe(TEST_WALLET_BYTES);
  });
});

describe("the wallet: a new install", () => {
  it("looks for the wallet in ~/.afterzero", () => {
    expect(getAutomatonDir()).toBe(current);
    expect(getWalletPath()).toBe(path.join(home, ".afterzero", "wallet.json"));
  });

  it("finds no wallet, and looking creates nothing", () => {
    expect(walletExists()).toBe(false);
    expect(getWalletAddress()).toBeNull();
    expect(loadWalletAccount()).toBeNull();
    expect(getWalletChainType()).toBe("evm");
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it("creates the wallet in ~/.afterzero, readable by the owner only", async () => {
    const created = await getWallet();

    expect(created.isNew).toBe(true);
    expect(created.chainType).toBe("evm");
    expect(fs.readdirSync(home)).toEqual([".afterzero"]);
    expect(modeOf(current)).toBe(0o700);
    expect(modeOf(path.join(current, "wallet.json"))).toBe(0o600);
    expect(nameExists(legacy)).toBe(false);

    expect(walletExists()).toBe(true);
    expect(getWalletAddress()).toBe(created.account.address);
    expect(loadWalletAccount()?.address).toBe(created.account.address);

    const again = await getWallet();
    expect(again.isNew).toBe(false);
    expect(again.account.address).toBe(created.account.address);
  });

  it("creates a Solana wallet in ~/.afterzero when asked", async () => {
    const created = await getWallet("solana");
    expect(created.isNew).toBe(true);
    expect(created.chainType).toBe("solana");
    expect(fs.readdirSync(home)).toEqual([".afterzero"]);
    expect(getWalletChainType()).toBe("solana");
    expect(getWalletAddress()).toBe(created.chainIdentity.address);
  });

  it("decides at every call, not when the module is loaded", () => {
    const otherHome = makeHome();
    try {
      expect(getWalletPath()).toBe(path.join(home, ".afterzero", "wallet.json"));
      process.env.HOME = otherHome;
      expect(getWalletPath()).toBe(path.join(otherHome, ".afterzero", "wallet.json"));
      makeStateDir(path.join(otherHome, ".automaton"), { wallet: true });
      expect(getWalletPath()).toBe(path.join(otherHome, ".automaton", "wallet.json"));
      expect(getWalletAddress()).toBe(TEST_ADDRESS);
    } finally {
      fs.rmSync(otherHome, { recursive: true, force: true });
    }
  });
});

describe("the wallet: an install from before the rename", () => {
  it("uses the wallet in ~/.automaton and creates nothing", async () => {
    makeStateDir(legacy, { wallet: true });

    expect(getAutomatonDir()).toBe(legacy);
    expect(getWalletPath()).toBe(path.join(home, ".automaton", "wallet.json"));
    expect(walletExists()).toBe(true);
    expect(getWalletAddress()).toBe(TEST_ADDRESS);
    expect(loadWalletAccount()?.address).toBe(TEST_ADDRESS);

    const loaded = await getWallet();
    expect(loaded.isNew).toBe(false);
    expect(loaded.account.address).toBe(TEST_ADDRESS);

    expect(fs.readdirSync(home)).toEqual([".automaton"]);
    expect(fs.readdirSync(legacy)).toEqual(["wallet.json"]);
    expect(fs.readFileSync(path.join(legacy, "wallet.json"), "utf-8")).toBe(TEST_WALLET_BYTES);
  });

  it("creates a first wallet in ~/.automaton while that is the directory in use", async () => {
    makeStateDir(legacy);
    const created = await getWallet();
    expect(created.isNew).toBe(true);
    expect(fs.readdirSync(home)).toEqual([".automaton"]);
    expect(fs.existsSync(path.join(legacy, "wallet.json"))).toBe(true);
  });

  it("finds the same wallet after the directory has been moved", async () => {
    makeStateDir(legacy, { wallet: true });
    expect(migrateStateDir(home).outcome).toBe("moved");

    expect(getAutomatonDir()).toBe(current);
    const loaded = await getWallet();
    expect(loaded.isNew).toBe(false);
    expect(loaded.account.address).toBe(TEST_ADDRESS);
    expect(fs.readFileSync(getWalletPath(), "utf-8")).toBe(TEST_WALLET_BYTES);
    expect(fs.readdirSync(current)).toEqual(["wallet.json"]);
  });
});

describe("the wallet: two different directories", () => {
  it("uses the wallet of ~/.afterzero when both have one", async () => {
    makeStateDir(legacy, { wallet: true });
    const first = await getWallet();
    expect(first.account.address).toBe(TEST_ADDRESS);

    // A second, separate install with the new name and its own wallet.
    fs.renameSync(legacy, path.join(home, "set-aside"));
    const own = await getWallet();
    expect(own.isNew).toBe(true);
    fs.renameSync(path.join(home, "set-aside"), legacy);

    const loaded = await getWallet();
    expect(loaded.isNew).toBe(false);
    expect(loaded.account.address).toBe(own.account.address);
    expect(loaded.account.address).not.toBe(TEST_ADDRESS);
    expect(fs.readFileSync(path.join(legacy, "wallet.json"), "utf-8")).toBe(TEST_WALLET_BYTES);
  });

  it("refuses to create a wallet while only ~/.automaton holds one", async () => {
    makeStateDir(current);
    makeStateDir(legacy, { wallet: true });

    await expect(getWallet()).rejects.toBeInstanceOf(StateDirConflictError);
    await expect(getWallet("solana")).rejects.toBeInstanceOf(StateDirConflictError);

    expect(fs.readdirSync(current)).toEqual([]);
    expect(walletExists()).toBe(false);
    expect(getWalletAddress()).toBeNull();
    expect(fs.readFileSync(path.join(legacy, "wallet.json"), "utf-8")).toBe(TEST_WALLET_BYTES);
  });

  it("says which two directories are meant and what to do", async () => {
    makeStateDir(current);
    makeStateDir(legacy, { wallet: true });

    const error = await getWallet().then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(StateDirConflictError);
    const message = (error as Error).message;
    expect(message).toContain(current);
    expect(message).toContain(legacy);
    expect(message).toContain("To keep the existing wallet");
    expect(message).not.toContain(TEST_KEY);
  });

  it("creates a wallet in ~/.afterzero when ~/.automaton holds none", async () => {
    makeStateDir(current);
    makeStateDir(legacy);
    const created = await getWallet();
    expect(created.isNew).toBe(true);
    expect(fs.readdirSync(current)).toEqual(["wallet.json"]);
    expect(fs.readdirSync(legacy)).toEqual([]);
  });
});

describe("the configuration: where it is", () => {
  it("is ~/.afterzero/automaton.json on a new install", () => {
    expect(getConfigPath()).toBe(path.join(home, ".afterzero", "automaton.json"));
    expect(loadConfig()).toBeNull();
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it("is ~/.automaton/automaton.json on an install from before the rename", () => {
    makeStateDir(legacy);
    expect(getConfigPath()).toBe(path.join(home, ".automaton", "automaton.json"));
  });

  it("is saved into ~/.afterzero on a new install, readable by the owner only", () => {
    saveConfig(createConfig(configParams()));

    expect(fs.readdirSync(home)).toEqual([".afterzero"]);
    expect(modeOf(current)).toBe(0o700);
    expect(modeOf(path.join(current, "automaton.json"))).toBe(0o600);
    expect(loadConfig()?.name).toBe("test-agent");
  });

  it("is saved into ~/.automaton while that is the directory in use", () => {
    makeStateDir(legacy, { wallet: true });
    saveConfig(createConfig(configParams()));

    expect(fs.readdirSync(home)).toEqual([".automaton"]);
    expect(fs.existsSync(path.join(legacy, "automaton.json"))).toBe(true);
    expect(loadConfig()?.name).toBe("test-agent");
  });
});

describe("the configuration: the default paths", () => {
  it("are not fixed in DEFAULT_CONFIG", () => {
    expect(DEFAULT_CONFIG.heartbeatConfigPath).toBeUndefined();
    expect(DEFAULT_CONFIG.dbPath).toBeUndefined();
    expect(DEFAULT_CONFIG.skillsDir).toBeUndefined();
  });

  it("lie in ~/.afterzero for a new configuration on a new install", () => {
    const config = createConfig(configParams());
    expect(config.heartbeatConfigPath).toBe("~/.afterzero/heartbeat.yml");
    expect(config.dbPath).toBe("~/.afterzero/state.db");
    expect(config.skillsDir).toBe("~/.afterzero/skills");
    expect(resolvePath(config.dbPath)).toBe(path.join(home, ".afterzero", "state.db"));
  });

  it("lie in ~/.automaton for a new configuration on an install from before the rename", () => {
    makeStateDir(legacy, { wallet: true });
    const config = createConfig(configParams());
    expect(config.heartbeatConfigPath).toBe("~/.automaton/heartbeat.yml");
    expect(config.dbPath).toBe("~/.automaton/state.db");
    expect(config.skillsDir).toBe("~/.automaton/skills");
  });

  it("fill a stored configuration that has none, from the directory in use", () => {
    makeStateDir(current);
    fs.writeFileSync(path.join(current, "automaton.json"), JSON.stringify({ name: "hand-written" }));
    const config = loadConfig();
    expect(config?.name).toBe("hand-written");
    expect(config?.heartbeatConfigPath).toBe("~/.afterzero/heartbeat.yml");
    expect(config?.dbPath).toBe("~/.afterzero/state.db");
    expect(config?.skillsDir).toBe("~/.afterzero/skills");
    expect(config?.inferenceModel).toBe(DEFAULT_CONFIG.inferenceModel);
  });

  it("fill a stored configuration in ~/.automaton with paths in ~/.automaton", () => {
    makeStateDir(legacy);
    fs.writeFileSync(path.join(legacy, "automaton.json"), JSON.stringify({ name: "hand-written" }));
    const config = loadConfig();
    expect(config?.dbPath).toBe("~/.automaton/state.db");
    expect(config?.skillsDir).toBe("~/.automaton/skills");
  });

  it("never replace a path that is stored", () => {
    makeStateDir(current);
    fs.writeFileSync(
      path.join(current, "automaton.json"),
      JSON.stringify({ name: "stored", dbPath: "/data/agent.db", skillsDir: "~/my-skills" }),
    );
    const config = loadConfig();
    expect(config?.dbPath).toBe("/data/agent.db");
    expect(config?.skillsDir).toBe("~/my-skills");
    expect(config?.heartbeatConfigPath).toBe("~/.afterzero/heartbeat.yml");
  });

  it("stored before the move still lead to the same files after it", () => {
    makeStateDir(legacy, { wallet: true });
    saveConfig(createConfig(configParams()));
    const before = loadConfig();
    expect(before?.dbPath).toBe("~/.automaton/state.db");
    fs.writeFileSync(resolvePath(before!.dbPath), "database");

    expect(migrateStateDir(home).outcome).toBe("moved");

    // The configuration is found under the new name, with the paths it was saved with.
    expect(getConfigPath()).toBe(path.join(home, ".afterzero", "automaton.json"));
    const after = loadConfig();
    expect(after?.name).toBe("test-agent");
    expect(after?.dbPath).toBe("~/.automaton/state.db");

    // The old path goes through the link to the file in the new directory.
    const stored = resolvePath(after!.dbPath);
    expect(fs.readFileSync(stored, "utf-8")).toBe("database");
    expect(fs.realpathSync(stored)).toBe(path.join(current, "state.db"));
  });
});
