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
  PRODUCT_NAME,
  PRODUCT_TAGLINE,
  VERSION,
  commandHint,
  helpText,
  versionLine,
} from "../branding.js";
import { BANNER_ART, bannerVersionLine } from "../setup/banner.js";
import { DEFAULT_CONFIG } from "../types.js";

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

  it("lists exactly the flags that src/index.ts handles", () => {
    const source = readText("src/index.ts");
    const handled = new Set<string>();
    for (const match of source.matchAll(/args\.includes\("(--[a-z-]+)"\)/g)) {
      handled.add(match[1]);
    }
    expect([...handled].sort()).toEqual(CLI_FLAGS.map((entry) => entry.name).sort());
  });
});

describe("branding: messages of the runtime", () => {
  const files = [
    "src/branding.ts",
    "src/index.ts",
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
