/** The runtime must follow the active state directory, even after import. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgentLoop } from "../agent/loop.js";
import { buildSystemPrompt } from "../agent/system-prompt.js";
import { createBuiltinTools } from "../agent/tools.js";
import { ProviderRegistry } from "../inference/provider-registry.js";
import { AgentWorkspace, createWorkspace } from "../orchestration/workspace.js";
import { generateAgentCard, saveAgentCard } from "../registry/agent-card.js";
import { propagateConstitution } from "../replication/constitution.js";
import { loadCurrentSoul } from "../soul/model.js";
import { updateSoul } from "../soul/tools.js";
import { migrateStateDir, stateDirLocations } from "../state-dir.js";
import { createDatabase } from "../state/database.js";
import { unknownFinancialState } from "../survival/balance.js";
import type { ToolContext } from "../types.js";
import {
  createTestConfig, createTestIdentity, MockConwayClient, MockInferenceClient, noToolResponse,
} from "./mocks.js";

// Only provider path selection is under test, not network balance reads.
vi.mock("../conway/x402.js", async (original) => ({
  ...await original<typeof import("../conway/x402.js")>(),
  getUsdcBalance: async () => 0,
  getUsdcBalanceDetailed: async () => ({ ok: true, balance: 0, network: "eip155:8453" }),
}));

let home: string;
let current: string;
let legacy: string;
let conway: MockConwayClient;
let ctx: ToolContext;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-runtime-"));
  vi.stubEnv("HOME", home);
  ({ current, legacy } = stateDirLocations(home));
  conway = new MockConwayClient();
  ctx = {
    db: createDatabase(":memory:"),
    identity: createTestIdentity(),
    config: createTestConfig({ skillsDir: undefined, conwayApiKey: "" }),
    conway,
    inference: new MockInferenceClient([noToolResponse("Done.")]),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  ctx.db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

function prompt(): string {
  return buildSystemPrompt({
    ...ctx, financial: unknownFinancialState(), state: "running", tools: [], isFirstRun: false,
  });
}

describe.each([".afterzero", ".automaton"])("runtime using %s", (name) => {
  let dir: string;
  beforeEach(() => {
    dir = path.join(home, name);
    fs.mkdirSync(dir);
  });

  it("loads the provider configuration from the active directory", async () => {
    const load = vi.spyOn(ProviderRegistry, "fromConfig");
    await runAgentLoop(ctx);
    expect(load).toHaveBeenCalledWith(path.join(dir, "inference-providers.json"));
  });

  it("keeps the workspace, card and parent's constitution together", async () => {
    expect(createWorkspace("test-goal").basePath).toBe(path.join(dir, "workspace", "test-goal"));
    const card = generateAgentCard(ctx.identity, ctx.config, ctx.db);
    await saveAgentCard(card, conway);
    expect(JSON.parse(conway.files[path.join(dir, "agent-card.json")])).toEqual(card);
    fs.writeFileSync(path.join(dir, "constitution.md"), "Parent rules");
    await propagateConstitution(conway, "test-child", ctx.db.raw);
    // The child still runs the upstream program, regardless of the parent's path.
    expect(conway.files["/root/.automaton/constitution.md"]).toBe("Parent rules");
  });

  it("uses the same directory for creating, reading and removing skills", async () => {
    const tools = createBuiltinTools(ctx.identity.sandboxId);
    const skill = { name: "example", description: "test", instructions: "test" };
    const target = path.join(dir, "skills", skill.name, "SKILL.md");
    await tools.find(t => t.name === "create_skill")!.execute(skill, ctx);
    expect(conway.files[target]).toContain("example");
    await tools.find(t => t.name === "remove_skill")!.execute({ name: skill.name, delete_files: true }, ctx);
    expect(fs.existsSync(path.dirname(target))).toBe(false);
    ctx.config.skillsDir = path.join(home, "custom");
    await tools.find(t => t.name === "install_skill")!.execute({ ...skill, source: "self" }, ctx);
    expect(conway.files[path.join(home, "custom", skill.name, "SKILL.md")]).toContain("example");
  });
});

it("updates the prompt and SOUL path after a move without reloading modules", async () => {
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, "constitution.md"), "Local rules");
  fs.writeFileSync(path.join(legacy, "WORKLOG.md"), "Local worklog");
  expect(prompt()).toContain("Your ~/.automaton/ directory");
  expect(migrateStateDir(home).outcome).toBe("moved");
  expect((await updateSoul(ctx.db.raw, { corePurpose: "Local purpose" }, "human")).success).toBe(true);
  const text = prompt();
  expect(text).toContain("Local rules");
  expect(text).toContain("Local worklog");
  expect(text).toContain("Local purpose");
  expect(text).toContain("state directory (~/.afterzero/)");
  expect(text).toContain("Your ~/.afterzero/ directory");
  expect(text).not.toContain("~/.automaton/");
});

it("never mixes the old installation into the prompt or writes its SOUL when both exist", async () => {
  for (const dir of [current, legacy]) {
    fs.mkdirSync(dir);
    for (const file of ["constitution.md", "WORKLOG.md", "SOUL.md"]) {
      fs.writeFileSync(path.join(dir, file), `From ${path.basename(dir)}: ${file}`);
    }
  }
  expect(loadCurrentSoul(ctx.db.raw)?.rawContent).toBe("From .afterzero: SOUL.md");
  expect((await updateSoul(ctx.db.raw, { corePurpose: "Current purpose" }, "human")).success).toBe(true);
  const text = prompt();
  expect(text).toContain("From .afterzero: constitution.md");
  expect(text).toContain("From .afterzero: WORKLOG.md");
  expect(text).toContain("Current purpose");
  expect(text).not.toContain("From .automaton");
  expect(fs.readFileSync(path.join(legacy, "SOUL.md"), "utf8")).toBe("From .automaton: SOUL.md");
});

it("honors explicit workspace and SOUL paths without creating either state directory", async () => {
  const chosen = path.join(home, "custom");
  const soul = path.join(chosen, "SOUL.md");
  expect(new AgentWorkspace("other", chosen).basePath).toBe(chosen);
  await updateSoul(ctx.db.raw, { corePurpose: "Chosen" }, "human", "test", soul);
  expect(loadCurrentSoul(ctx.db.raw, soul)?.corePurpose).toBe("Chosen");
  expect(loadCurrentSoul(ctx.db.raw)).toBeNull();
  expect(fs.readdirSync(home)).toEqual(["custom"]);
});
