import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConfigPath, loadProfileStatus } from "../config.js";
import * as provision from "../identity/provision.js";
import * as wallet from "../identity/wallet.js";
import { migrateStateDir, stateDirLocations } from "../state-dir.js";
import {
  initWalletOnly, parseRuntimeCommand as parse, requireConwayProfile, requireFreshSetup, selectStartup,
} from "../runtime-command.js";

let home: string;
let current: string;
let legacy: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-command-"));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected transport")));
  vi.spyOn(provision, "loadApiKeyFromConfig");
  vi.spyOn(wallet, "readStoredWallet");
  ({ current, legacy } = stateDirLocations(home));
});

afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(requests).toBe(0);
});

const startup = ["--init", "--setup", "--run"] as const;
const signed = {
  backend: "conway", walletEnabled: true, name: "Signed", genesisPrompt: "Test only.",
  walletAddress: "fixture", creatorAddress: "fixture", sandboxId: "",
};

function start(...args: string[]) {
  const command = parse(args);
  if (!("explicitLocal" in command)) throw new Error("Expected a startup command");
  return selectStartup(command, migrateStateDir(home));
}

function writeProfile(profile: object) {
  fs.mkdirSync(current, { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(profile));
}

describe("command grammar", () => {
  it("recognizes both explicit wallet operations, never by implication", () => {
    expect(parse(["--init", "--wallet"])).toEqual({ action: "init-wallet" });
    expect(parse(["--setup", "--backend", "conway", "--wallet"])).toEqual({ action: "setup-conway" });
    for (const flag of ["--status", "--pick-model", "--configure", "--provision"]) {
      expect(parse([flag])).toEqual({ action: flag });
    }
  });

  it.each(["--snapshot", "--restore"])("validates %s without migration or credential reads", flag => {
    fs.mkdirSync(legacy);
    const paths = ["/private/checkpoint", "--key-file", "/private/key"];
    expect(parse([flag, ...paths])).toEqual({ action: flag, archive: paths[0], keyFile: paths[2] });
    expect(parse([flag, "--help"]).action).toBe("--help");
    for (const rest of [[], ["archive"], [...paths, "--run"], [...paths, "--wallet"], ["--init", ...paths]]) {
      expect(() => parse([flag, ...rest])).toThrow();
    }
    expect(fs.existsSync(current)).toBe(false);
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it("preserves usage, help and version precedence without state access", () => {
    expect(parse([]).action).toBe("usage");
    for (const flag of ["--help", "-h"]) expect(parse(["--run", flag]).action).toBe("--help");
    for (const flag of ["--version", "-v"]) expect(parse([flag, "--wallet"]).action).toBe("--version");
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it.each([
    "--wallet", "--run --wallet", "--setup --wallet", "--init --backend conway --wallet",
    "--run --backend conway --wallet", "--setup --backend conway", "--setup --backend local --wallet",
    "--run --backend local --run", "--init --wallet --wallet", "--provision --run",
    "--status --configure", "--pick-model --backend local", "--run --backend", "--unknown",
    "--init --other", "--setup --backend local --backend conway", "--setup --backend other",
  ])("refuses %s before migration", (args) => {
    fs.mkdirSync(legacy);
    expect(() => parse(args.split(" "))).toThrow(/Invalid command/);
    expect(fs.existsSync(current)).toBe(false);
  });
});

describe("profile selection", () => {
  it.each(startup)("defaults %s to a new local profile and preserves a saved one", (flag) => {
    const config = start(flag);
    expect(config).toMatchObject({ backend: "local", walletEnabled: false });
    expect(fs.readdirSync(current)).toEqual(["automaton.json"]);
    const edited = { ...config, name: "Existing", extra: "preserve" };
    writeProfile(edited);
    expect(start(flag).name).toBe("Existing");
    expect(start(flag, "--backend", "local").name).toBe("Existing");
    expect(fs.readFileSync(getConfigPath(), "utf8")).toBe(JSON.stringify(edited));
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it.each(startup)("requires explicit local intent for %s with prior files but no profile", (flag) => {
    fs.mkdirSync(legacy);
    const old = path.join(legacy, "wallet.json");
    fs.writeFileSync(old, "untouched");
    expect(() => start(flag)).toThrow(/Existing state/);
    expect(fs.existsSync(getConfigPath())).toBe(false);
    expect(start(flag, "--backend", "local").backend).toBe("local");
    expect(fs.readFileSync(old, "utf8")).toBe("untouched");
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it("does not treat two distinct installations as an empty home", () => {
    fs.mkdirSync(legacy);
    fs.mkdirSync(current);
    expect(() => start("--run")).toThrow(/Existing state/);
    expect(() => requireFreshSetup(migrateStateDir(home))).toThrow(/fresh/);
    expect(fs.readdirSync(current)).toEqual([]);
  });

  it("cannot override a saved backend or start a wizard over a saved profile", () => {
    writeProfile(signed);
    for (const flag of startup) expect(() => start(flag, "--backend", "local")).toThrow(/cannot be overridden/);
    for (const flag of ["--init", "--setup"]) expect(() => start(flag)).toThrow(/cannot be overridden/);
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
    expect(start("--run").backend).toBe("conway");
    expect(requireConwayProfile().walletEnabled).toBe(true);
    expect(fs.readFileSync(getConfigPath(), "utf8")).toBe(JSON.stringify(signed));
  });

  it("leaves legacy and invalid profiles intact, even with an explicit local choice", () => {
    for (const profile of [{ name: "Old" }, { backend: false }, { ...signed, walletEnabled: false }]) {
      writeProfile(profile);
      for (const flag of startup) {
        expect(() => start(flag)).toThrow();
        expect(() => start(flag, "--backend", "local")).toThrow();
      }
      expect(requireConwayProfile).toThrow();
      expect(fs.readFileSync(getConfigPath(), "utf8")).toBe(JSON.stringify(profile));
    }
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it("requires a signed profile, not just an existing file", () => {
    expect(requireConwayProfile).toThrow();
    expect(fs.readdirSync(home)).toEqual([]);
    start("--init");
    expect(requireConwayProfile).toThrow();
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });
});

describe("creation boundaries", () => {
  it("only admits a new wizard in a missing or empty installation", () => {
    requireFreshSetup(migrateStateDir(home));
    fs.mkdirSync(current);
    requireFreshSetup(migrateStateDir(home));
    fs.symlinkSync("missing", getConfigPath());
    expect(() => requireFreshSetup(migrateStateDir(home))).toThrow(/fresh/);
    expect(fs.readlinkSync(getConfigPath())).toBe("missing");
  });

  it.each(["automaton.json", "config.json", "state.db", "other"])("will not create a replacement wallet beside %s", async (name) => {
    fs.mkdirSync(current);
    fs.writeFileSync(path.join(current, name), "existing");
    await expect(initWalletOnly(migrateStateDir(home))).rejects.toThrow(/separate installation/);
    expect(fs.readdirSync(current)).toEqual([name]);
    expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  });

  it.each(["evm", "solana"])("initializes only one disposable %s wallet and no backend", async (chain) => {
    if (chain === "solana") {
      fs.mkdirSync(current);
      fs.writeFileSync(path.join(current, "genesis.json"), JSON.stringify({ chainType: chain }));
    }
    const first = await initWalletOnly(migrateStateDir(home));
    expect(first.isNew).toBe(true);
    expect(Object.keys(first).sort()).toEqual(["address", "configDir", "isNew"]);
    expect(wallet.readStoredWallet()?.chainType).toBe(chain);
    expect(await initWalletOnly(migrateStateDir(home))).toEqual({ ...first, isNew: false });
    expect(loadProfileStatus()).toBeNull();
    expect(() => requireFreshSetup(migrateStateDir(home))).toThrow();
    expect(() => start("--run")).toThrow();
  });

  it("rejects a bad genesis chain instead of guessing", async () => {
    fs.mkdirSync(current);
    fs.writeFileSync(path.join(current, "genesis.json"), '{"chainType":"unknown"}');
    await expect(initWalletOnly(migrateStateDir(home))).rejects.toThrow(/genesis/);
    expect(fs.existsSync(wallet.getWalletPath())).toBe(false);
  });
});
