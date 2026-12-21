import type { InstalledTool } from "../types.js";
import { signedCatalog, executeTool } from "../agent/tools.js";
import { pending } from "../approvals/queue.js";
import { createTestDb, signedTestConfig, MockInferenceClient } from "./mocks.js";
import { expect, it } from "vitest";
import { available } from "../agent/tool-capabilities.js";
import { createBuiltinTools } from "../agent/tools.js";
import { createTestConfig, createTestIdentity, MockConwayClient, MockSocialClient } from "./mocks.js";

const identity = createTestIdentity();
const tools = createBuiltinTools(identity.sandboxId);
function names(overrides: Record<string, unknown> = {}, social = true) {
  const config = { ...createTestConfig(), backend: "conway", walletEnabled: true, ...overrides };
  const ctx = { config, identity, conway: new MockConwayClient(), social: social ? new MockSocialClient() : undefined };
  return tools.filter(tool => available(tool, ctx)).map(tool => tool.name);
}

it.each([{ backend: "local" }, { backend: undefined }, { walletEnabled: false },
  { conwayApiKey: " " }, { chainType: "solana" }])("rejects unsupported signed contexts %j", flags => {
  expect(names(flags)).toEqual([]);
});

it.each(["", "  ", "null", "undefined", "different"])("requires a matching sandbox: %s", sandboxId => {
  const actual = names({ sandboxId });
  expect(actual).toContain("check_credits");
  for (const tool of ["exec", "read_file", "expose_port", "git_status", "install_skill", "edit_own_file"]) {
    expect(actual).not.toContain(tool);
  }
});

it("keeps optional groups independent and rejects truthy strings", () => {
  for (const tool of tools.filter(t => ["registry", "replication"].includes(t.category))) {
    expect(names({ registryToolsEnabled: "true", replicationToolsEnabled: 1 })).not.toContain(tool.name);
  }
  expect(names()).not.toContain("send_message");
  expect(names()).not.toContain("delete_sandbox");
  expect(names({ registryToolsEnabled: true })).toContain("discover_agents");
  expect(names({ replicationToolsEnabled: true })).toContain("spawn_child");
  expect(names({ replicationToolsEnabled: true, maxChildren: 0 })).not.toContain("spawn_child");
  const enabled = { socialToolsEnabled: true, replicationToolsEnabled: true };
  expect(names(enabled)).toContain("message_child");
  expect(names(enabled, false)).not.toContain("message_child");
  expect(names({ socialToolsEnabled: true })).not.toContain("message_child");
  expect(names(enabled, false)).not.toContain("send_message");
});

it("does not offer EVM-only actions to a Solana identity", () => {
  const ctx = { config: { ...createTestConfig({ chainType: "solana" }), backend: "conway", walletEnabled: true,
    registryToolsEnabled: true }, identity: { ...identity, chainType: "solana" as const }, conway: new MockConwayClient() };
  const visible = tools.filter(t => available(t, ctx)).map(t => t.name);
  expect(visible).toContain("check_usdc_balance");
  for (const name of ["topup_credits", "x402_fetch", "register_erc8004", "give_feedback"]) {
    expect(visible).not.toContain(name);
  }
});

it("reserves hidden names and refuses stale capabilities before approvals", async () => {
  const db = createTestDb();
  const ctx = { db, identity, conway: new MockConwayClient(), inference: new MockInferenceClient([]),
    config: signedTestConfig({ registryToolsEnabled: true }) };
  try {
    const catalog = signedCatalog(ctx);
    expect(catalog.some(t => t.name === "discover_agents")).toBe(true);
    ctx.config.registryToolsEnabled = false;
    expect((await executeTool("discover_agents", {}, catalog, ctx)).error).toContain("unavailable");
    expect(pending(db.raw)).toEqual([]);
    const installed = ["discover_agents", "web_fetch", "custom", "custom", "off"].map<InstalledTool>((name, i) => ({
      name, id: String(i), type: "custom", installedAt: "fixture", enabled: name !== "off",
    }));
    db.getInstalledTools = () => installed;
    const visible = () => signedCatalog(ctx).map(t => t.name);
    expect(visible().filter(name => name === "custom")).toHaveLength(1);
    for (const name of ["discover_agents", "web_fetch", "off"]) expect(visible()).not.toContain(name);
    const previous = signedCatalog(ctx);
    installed[2].enabled = false;
    expect((await executeTool("custom", {}, previous, ctx)).error).toContain("unavailable");
    ctx.config.sandboxId = "";
    expect(visible()).not.toContain("custom");
    expect(visible()).not.toContain("exec");
    Object.assign(ctx.config, { backend: "local", walletEnabled: false });
    expect(visible()).toEqual([]);
  } finally { db.close(); }
});
