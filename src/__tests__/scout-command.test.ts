/** The only input is the bundled two-day fixture. Exercise the real parser and dispatcher. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { helpText } from "../branding.js";
import { ScoutCommandError } from "../economy/scout/command.js";
import { fictionalSource, replay } from "../economy/scout/replay.js";
import * as report from "../economy/scout/report.js";
import * as wallet from "../identity/wallet.js";
import { parseRuntimeCommand as parse } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import * as state from "../state-dir.js";
import * as db from "../state/database.js";

const flag = "--scout";
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "scout cli-"));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
});

afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("accepts only the three documented forms, with global version and help precedence", () => {
  expect(parse([flag])).toEqual({ action: flag, operation: "digest" });
  for (const operation of ["source", "report"]) {
    expect(parse([flag, operation])).toEqual({ action: flag, operation });
    expect(helpText()).toContain(`afterzero --scout ${operation}`);
  }
  expect(parse([flag, "--help"])).toEqual({ action: "--help" });
  expect(parse([flag, "report", "-h", "-v"])).toEqual({ action: "--version" });
  expect(() => parse(["--run", flag])).toThrow(/Invalid command/);
  expect(() => parse(["--scout=report"])).toThrow(/Invalid command/);
});

it.each([
  [""], ["digest"], ["json"], ["REPORT"], ["source\n"], ["source", "report"], ["report", "report"],
  ["source", "input.json"], ["source", "-"], ["report", "review.html"], ["report", "--output", "out"],
  ["https://example.invalid"], ["live"], ["bid"], ["run"], ["--wallet"], ["--run"], ["--trial"],
  ["--opportunities", "import"], ["report", "--backend", "local"], [flag],
])("rejects unsupported scout options %# before doing any work", (...options) => {
  expect(() => parse([flag, ...options])).toThrow(ScoutCommandError);
  expect(fs.readdirSync(home)).toEqual([]);
});

it("writes one exact document per call, independent of stdin, installation or backend", async () => {
  const signed = vi.fn();
  const forbidden = [
    signed, vi.spyOn(process, "stdin", "get"), vi.spyOn(state, "migrateStateDir"),
    vi.spyOn(db, "createDatabase"), vi.spyOn(wallet, "getWallet"), vi.spyOn(wallet, "readStoredWallet"),
  ];
  const output: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { output.push(String(chunk)); return true; });
  const invoke = (...args: string[]) => runCommand(parse([flag, ...args]), signed);
  await invoke();
  expect(fs.readdirSync(home)).toEqual([]);
  const { current, legacy } = state.stateDirLocations(home);
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, "automaton.json"), "not a profile");
  await invoke("source");
  await invoke("report");
  await invoke();
  const digest = JSON.stringify(replay()) + "\n";
  expect(output).toEqual([digest, JSON.stringify(fictionalSource()) + "\n", report.reviewHtml(replay()), digest]);
  for (const spy of forbidden) expect(spy).not.toHaveBeenCalled();
  expect(fs.existsSync(current)).toBe(false);
  expect(fs.lstatSync(legacy).isDirectory()).toBe(true);
  expect(fs.readdirSync(legacy)).toEqual(["automaton.json"]);
  expect(fs.readFileSync(path.join(legacy, "automaton.json"), "utf8")).toBe("not a profile");
});

it("does not publish partial HTML or expose underlying errors on render failure", async () => {
  vi.spyOn(report, "reviewHtml").mockImplementationOnce(() => { throw new Error("fixture details"); });
  const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await expect(runCommand(parse([flag, "report"]), vi.fn())).rejects.toThrow(/^Unable to produce the offline scout replay\.$/);
  expect(write).not.toHaveBeenCalled();
});

it("exits nonzero on a supplied path without echoing it or polluting redirected stdout", () => {
  const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
  const file = path.join(home, "unwanted.html");
  const result = spawnSync(process.execPath, ["--import", "tsx", entry, flag, "report", file], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: home }, timeout: 20_000,
  });
  if (result.error) throw result.error;
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Invalid scout command");
  expect(result.stderr).not.toContain(file);
  expect(fs.readdirSync(home)).toEqual([]);
});
