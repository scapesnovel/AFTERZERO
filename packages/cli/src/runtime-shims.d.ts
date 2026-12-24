declare module "afterzero/config.js" {
  export interface CliStatus {
    backend: "legacy" | "local" | "conway";
    name: string;
    walletAddress?: string;
    creatorAddress?: string;
    sandboxId?: string;
    dbPath: string;
    inferenceModel?: string;
  }

  export interface SignedConfig {
    backend: "conway";
    walletEnabled: true;
    name: string;
    walletAddress: string;
    conwayApiUrl: string;
    conwayApiKey: string;
    socialRelayUrl?: string;
  }

  export function getSigningWalletPath(): string;
  export function loadProfileStatus(): CliStatus | null;
  export function loadCreatorConfig(action: "send" | "fund"): SignedConfig;
  export function requireSignedWallet(config: SignedConfig): { account: import("viem").PrivateKeyAccount };
  export function resolvePath(p: string): string;
}

declare module "afterzero/state/database.js" {
  export interface CliToolCall {
    name: string;
    result: string;
    error?: string;
  }

  export interface CliTurn {
    id: string;
    timestamp: string;
    state: string;
    input?: string;
    inputSource?: string;
    thinking: string;
    toolCalls: CliToolCall[];
    tokenUsage: { totalTokens: number };
    costCents: number;
  }

  export interface CliHeartbeatEntry {
    enabled: boolean;
  }

  export interface CliInstalledTool {
    id: string;
    name: string;
  }

  export interface AutomatonCliDatabase {
    getAgentState(): string;
    getTurnCount(): number;
    getInstalledTools(): CliInstalledTool[];
    getHeartbeatEntries(): CliHeartbeatEntry[];
    getRecentTurns(limit: number): CliTurn[];
    close(): void;
  }

  export function getLocalActivity(db: AutomatonCliDatabase, limit?: number): {
    id?: string;
    state: string;
    heartbeat?: string;
    lastTier: string;
    hosting: string;
    wallet: string;
    proposals: string;
    count: number;
    turns: CliTurn[];
  };
  export function createDatabase(path: string, history?: "all" | "signed"): AutomatonCliDatabase;
}
