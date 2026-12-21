/**
 * Branding: the names and the version a user sees.
 *
 * AFTERZERO is a fork of the Conway Automaton. These tests keep the product
 * name, the command names and the version in one place (`src/branding.ts`)
 * and keep the names of the upstream product out of what a user reads.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  CLI_ENVIRONMENT,
  CLI_FLAGS,
  CLI_NAME,
  CREATOR_CLI_NAME,
  LEGACY_STATE_DIR_NAME,
  PRODUCT_NAME,
  PRODUCT_TAGLINE,
  STATE_DIR_NAME,
  VERSION,
  commandHint,
  helpText,
  versionLine,
} from "../branding.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { BANNER_ART, bannerVersionLine } from "../setup/banner.js";
import { DEFAULT_CONFIG } from "../types.js";
import { getForbiddenCommandMatch } from "../agent/policy-rules/command-safety.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function readText(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

function readJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readText(relativePath)) as Record<string, unknown>;
}

/**
 * The upstream product name, package name and command names. The word
 * "automaton" on its own is not among them: it stays the word for the agent.
 */
const UPSTREAM_NAMES: readonly RegExp[] = [
  /conway automaton/i,
  /conway-automaton/i,
  /@conway\/automaton/i,
  /\bautomaton --/,
  /\bautomaton-cli\b/,
];

function upstreamNamesIn(text: string): string[] {
  return UPSTREAM_NAMES.filter((pattern) => pattern.test(text)).map((pattern) => pattern.source);
}

describe("branding: names", () => {
  it("names the product AFTERZERO and its commands afterzero and afterzero-cli", () => {
    expect(PRODUCT_NAME).toBe("AFTERZERO");
    expect(CLI_NAME).toBe("afterzero");
    expect(CREATOR_CLI_NAME).toBe("afterzero-cli");
  });

  it("builds the command a user is told to run from the command name", () => {
    expect(commandHint("--setup")).toBe("afterzero --setup");
    expect(commandHint("--provision")).toBe(`${CLI_NAME} --provision`);
  });
});

describe("branding: version", () => {
  it("has the version of the root package.json", () => {
    expect(VERSION).toBe(readJson("package.json").version);
  });

  it("prints the product name and the version for --version", () => {
    expect(versionLine()).toBe(`AFTERZERO v${String(readJson("package.json").version)}`);
  });

  it("is the version a new configuration starts with", () => {
    expect(DEFAULT_CONFIG.version).toBe(VERSION);
  });
});

describe("branding: --help", () => {
  const help = helpText();
  const lines = help.split("\n");

  it("opens with the product name, the version and the tagline", () => {
    expect(lines[0]).toBe("");
    expect(lines[1]).toBe(versionLine());
    expect(lines[2]).toBe(PRODUCT_TAGLINE);
    expect(help.endsWith("\n")).toBe(true);
  });

  it("lists every flag with the new command name and its description", () => {
    expect(CLI_FLAGS.length).toBeGreaterThan(0);
    for (const entry of CLI_FLAGS) {
      const line = lines.find((candidate) => candidate.startsWith(`  ${CLI_NAME} ${entry.name} `));
      expect(line, `no usage line for ${entry.name}`).toBeDefined();
      expect(line?.endsWith(entry.description)).toBe(true);
    }
  });

  it("starts every description in the same column", () => {
    const columns = [...CLI_FLAGS, ...CLI_ENVIRONMENT].map((entry) => {
      const line = lines.find((candidate) => candidate.endsWith(entry.description));
      expect(line, `no line for ${entry.name}`).toBeDefined();
      return (line ?? "").length - entry.description.length;
    });
    expect(new Set(columns).size).toBe(1);
  });

  it("lists the environment variables under their own names", () => {
    for (const entry of CLI_ENVIRONMENT) {
      expect(lines.some((line) => line.startsWith(`  ${entry.name} `))).toBe(true);
    }
  });

  it("names none of the upstream product or command names", () => {
    expect(upstreamNamesIn(help)).toEqual([]);
  });

  it("lists exactly the primary flags handled by the runtime parser", () => {
    const source = readText("src/runtime-command.ts");
    const handled = new Set<string>();
    for (const match of source.matchAll(/(?:args\.includes\(|action === )"(--[a-z-]+)"/g)) {
      handled.add(match[1]);
    }
    expect([...handled].sort()).toEqual(CLI_FLAGS.map((entry) => entry.name).sort());
    for (const { name } of CLI_FLAGS) {
      const options = name === "--snapshot" || name === "--restore" ? ["/archive", "--key-file", "/key"] : [];
      expect(parseRuntimeCommand([name, ...options]).action).toBe(name);
    }
  });

  it("explains local defaults and signed opt-ins without promising a key override", () => {
    expect(help).toContain("--init --wallet");
    expect(help).toContain("--setup --backend conway --wallet");
    expect(help).toContain("--backend local");
    expect(help).toContain("loopback ollamaBaseUrl");
    expect(help).toContain("automaton.json conwayApiKey, then config.json apiKey");
    expect(help).toMatch(/CONWAY_API_KEY +Not a startup override/);
    expect(help).not.toContain("first run triggers setup wizard");
  });
});

describe("branding: messages of the runtime", () => {
  const files = [
    "src/branding.ts",
    "src/index.ts",
    "src/runtime.ts",
    "src/runtime-command.ts",
    "src/setup/banner.ts",
    "src/setup/configure.ts",
    "src/setup/model-picker.ts",
  ];

  for (const file of files) {
    it(`${file} prints none of the upstream product or command names`, () => {
      const code = readText(file)
        // the file header of branding.ts credits the upstream project by name
        .replace(/\/\*\*[\s\S]*?\*\//g, "");
      expect(upstreamNamesIn(code)).toEqual([]);
    });
  }
});

describe("branding: banner of the setup wizard", () => {
  const rows = BANNER_ART.split("\n").filter((row) => row.trim().length > 0);

  it("is one word in block letters, six rows high", () => {
    expect(rows).toHaveLength(6);
  });

  it("fits a terminal that is 80 columns wide", () => {
    for (const row of rows) {
      expect(row.length).toBeLessThanOrEqual(80);
    }
  });

  it("shows the version from src/branding.ts under the letters", () => {
    expect(bannerVersionLine()).toContain(`v${VERSION} `);
  });
});

describe("branding: packages", () => {
  const rootPackage = readJson("package.json");
  const cliPackage = readJson("packages/cli/package.json");

  it("names the root package afterzero and gives it one command, afterzero", () => {
    expect(rootPackage.name).toBe(CLI_NAME);
    expect(Object.keys(rootPackage.bin as Record<string, string>)).toEqual([CLI_NAME]);
  });

  it("names the creator CLI package and its one command afterzero-cli", () => {
    expect(cliPackage.name).toBe(CREATOR_CLI_NAME);
    expect(Object.keys(cliPackage.bin as Record<string, string>)).toEqual([CREATOR_CLI_NAME]);
  });

  it("makes the creator CLI depend on the root package of this workspace", () => {
    const dependencies = cliPackage.dependencies as Record<string, string>;
    expect(dependencies[CLI_NAME]).toBe("workspace:*");
    expect(Object.keys(dependencies)).not.toContain("@conway/automaton");
  });

  it("describes both packages with the product name", () => {
    expect(String(rootPackage.description).startsWith(`${PRODUCT_NAME} - `)).toBe(true);
    expect(String(cliPackage.description).startsWith(`${PRODUCT_NAME} - `)).toBe(true);
  });

  it("points the repository and the homepage at the AFTERZERO repository", () => {
    const repository = rootPackage.repository as { type: string; url: string };
    expect(repository.url).toBe("https://github.com/scapesnovel/AFTERZERO.git");
    expect(rootPackage.homepage).toBe("https://github.com/scapesnovel/AFTERZERO");
  });

  it("keeps the upstream package name out of pnpm-lock.yaml", () => {
    expect(readText("pnpm-lock.yaml")).not.toContain("@conway/automaton");
  });
});

describe("branding: creator CLI", () => {
  const sourceDir = "packages/cli/src";

  function sourceFiles(relativeDir: string): string[] {
    const found: string[] = [];
    for (const entry of fs.readdirSync(path.join(repoRoot, relativeDir), { withFileTypes: true })) {
      const relativePath = `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        found.push(...sourceFiles(relativePath));
      } else if (entry.name.endsWith(".ts")) {
        found.push(relativePath);
      }
    }
    return found.sort();
  }

  const files = sourceFiles(sourceDir);

  it("has an entry point and one file per command", () => {
    expect(files).toContain(`${sourceDir}/index.ts`);
    expect(files.filter((file) => file.startsWith(`${sourceDir}/commands/`)).length).toBeGreaterThan(0);
  });

  // The CLI cannot import src/branding.ts (the root package does not export
  // it), so its names are spelled out in its sources and checked here.
  for (const file of files) {
    it(`${file} names none of the upstream product or command names`, () => {
      expect(upstreamNamesIn(readText(file))).toEqual([]);
    });
  }

  it("shows its own command name in the usage text", () => {
    const usage = readText(`${sourceDir}/index.ts`);
    expect(usage).toContain(`${PRODUCT_NAME} CLI`);
    for (const command of ["status", "logs", "fund", "send"]) {
      expect(usage).toContain(`  ${CREATOR_CLI_NAME} ${command}`);
    }
  });

  it("routes send through the runtime's read-only signing path, not a hardcoded wallet", () => {
    const send = readText(`${sourceDir}/commands/send.ts`);
    expect(send).toMatch(/import \{[^}]*getSigningWalletPath[^}]*\} from "afterzero\/config\.js"/);
    expect(send).toContain("const walletPath = getSigningWalletPath()");
    expect(send).toContain("No wallet found at ${walletPath}");
    expect(send).not.toContain(STATE_DIR_NAME);
    expect(send).not.toContain(LEGACY_STATE_DIR_NAME);
    expect(send).not.toMatch(/\b(?:getWallet|migrateStateDir)\s*\(/);
  });

  it("imports the runtime by its package name, and only what the package exports", () => {
    const exported = Object.keys(readJson("package.json").exports as Record<string, unknown>).map(
      (subpath) => (subpath === "." ? CLI_NAME : `${CLI_NAME}/${subpath.slice(2)}`),
    );
    const imported = new Set<string>();
    for (const file of files) {
      const text = readText(file);
      for (const match of text.matchAll(/(?:from|declare module)\s+"([^"]+)"/g)) {
        if (match[1] === CLI_NAME || match[1].startsWith(`${CLI_NAME}/`)) {
          imported.add(match[1]);
        }
      }
    }
    expect(imported.size).toBeGreaterThan(0);
    for (const specifier of imported) {
      expect(exported, `${specifier} is not an export of the root package`).toContain(specifier);
    }
  });
});

describe("branding: the rules that protect the agent follow the names", () => {
  it("names the state directory .afterzero and the upstream one .automaton", () => {
    expect(STATE_DIR_NAME).toBe(".afterzero");
    expect(LEGACY_STATE_DIR_NAME).toBe(".automaton");
  });

  for (const dirName of [STATE_DIR_NAME, LEGACY_STATE_DIR_NAME]) {
    it(`stops a command that deletes ~/${dirName}`, () => {
      expect(getForbiddenCommandMatch(`rm -rf ~/${dirName}`)).not.toBeNull();
      expect(getForbiddenCommandMatch(`rm -r /root/${dirName}/`)).not.toBeNull();
    });
  }

  for (const processName of [CLI_NAME, "automaton"]) {
    it(`stops a command that kills or stops the ${processName} process`, () => {
      expect(getForbiddenCommandMatch(`pkill ${processName}`)).not.toBeNull();
      expect(getForbiddenCommandMatch(`kill -9 $(pgrep ${processName})`)).not.toBeNull();
      expect(getForbiddenCommandMatch(`systemctl stop ${processName}`)).not.toBeNull();
    });
  }

  it("keeps both names of the state directory out of the repository", () => {
    const ignored = readText(".gitignore").split("\n");
    for (const dirName of [STATE_DIR_NAME, LEGACY_STATE_DIR_NAME]) {
      expect(ignored).toContain(`${dirName}/wallet.json`);
      expect(ignored).toContain(`${dirName}/state.db`);
    }
  });
});
