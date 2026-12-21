import type { AutomatonTool, ConwayConfig, ToolContext } from "../types.js";
import { normalizeSandboxId } from "../conway/client.js";

type Context = Pick<ToolContext, "identity" | "config" | "conway" | "social">;
const sandboxTools = new Set([
  "edit_own_file", "revert_last_edit", "reset_to_upstream", "install_npm_package",
  "pull_upstream", "install_mcp_server", "install_skill", "create_skill", "remove_skill",
  "update_agent_card", "orchestrator_status", "spawn_child",
]);
const evmOnly = new Set(["topup_credits", "x402_fetch", "register_erc8004", "give_feedback"]);

/** Narrow an already selected signed backend. Never create clients or load credentials. */
export function signedToolsAvailable(ctx: Context): boolean {
  const config: Partial<ConwayConfig> = ctx.config;
  const chain = config.chainType ?? "evm";
  return config.backend === "conway" && config.walletEnabled === true && !!ctx.conway &&
    typeof config.conwayApiKey === "string" && !!config.conwayApiKey.trim() &&
    (chain === "evm" || chain === "solana") && chain === (ctx.identity.chainType ?? "evm");
}

export function hasCompute(ctx: Context): boolean {
  const { sandboxId } = ctx.config;
  if (!signedToolsAvailable(ctx) || typeof sandboxId !== "string" ||
      typeof ctx.identity.sandboxId !== "string") return false;
  const id = normalizeSandboxId(sandboxId);
  return !!id && id === normalizeSandboxId(ctx.identity.sandboxId);
}

export function hasSocial(ctx: Context): boolean {
  return signedToolsAvailable(ctx) && ctx.config.socialToolsEnabled === true &&
    typeof ctx.config.socialRelayUrl === "string" && !!ctx.config.socialRelayUrl.trim() && !!ctx.social;
}

export function available(tool: Pick<AutomatonTool, "category" | "name">, ctx: Context): boolean {
  const { name, category } = tool;
  if (!signedToolsAvailable(ctx) || name === "delete_sandbox") return false;
  if (evmOnly.has(name) && ctx.config.chainType === "solana") return false;
  if (category === "registry" && ctx.config.registryToolsEnabled !== true) return false;
  if (category === "replication" && (ctx.config.replicationToolsEnabled !== true ||
      !Number.isSafeInteger(ctx.config.maxChildren) || ctx.config.maxChildren <= 0)) return false;
  if ((name === "send_message" || name === "message_child") && !hasSocial(ctx)) return false;
  return !(category === "vm" || category === "git" || sandboxTools.has(name)) || hasCompute(ctx);
}
