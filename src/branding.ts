/**
 * AFTERZERO: the names and the version a user sees
 *
 * The one place for the product name, the command names and the version.
 * Every message that names the product, or tells the user which command to
 * run, reads them from here, so that the texts cannot drift apart.
 *
 * AFTERZERO is a fork of the Conway Automaton by Conway Research (see the
 * NOTICE file). Names that belong to the Conway backend, such as
 * CONWAY_API_URL, are not names of this product and are listed as they are.
 */

/** The product name, as printed. */
export const PRODUCT_NAME = "AFTERZERO";

/** One line that says what the product is. */
export const PRODUCT_TAGLINE = "Sovereign AI Agent Runtime";

/** The command that starts the runtime: the `bin` name of the root package. */
export const CLI_NAME = "afterzero";

/** The command of the creator tools: the `bin` name of `packages/cli`. */
export const CREATOR_CLI_NAME = "afterzero-cli";

/** The directory under the home directory that holds the agent's state. */
export const STATE_DIR_NAME = ".afterzero";

/** The name the upstream project gives that directory. */
export const LEGACY_STATE_DIR_NAME = ".automaton";

/**
 * The runtime version. It has to equal `version` in the root `package.json`;
 * `src/__tests__/branding.test.ts` fails when the two differ.
 */
export const VERSION = "0.2.1";

/** One line of the `--help` listing: a name and what it does. */
export interface HelpEntry {
  readonly name: string;
  readonly description: string;
}

/** The flags of the runtime command, in the order `--help` lists them. */
export const CLI_FLAGS: readonly HelpEntry[] = [
  { name: "--run", description: "Run the saved profile; a fresh installation starts locally" },
  { name: "--setup", description: "Initialize a local profile and show setup guidance" },
  { name: "--configure", description: "Edit a signed Conway profile" },
  { name: "--pick-model", description: "Choose a model for a signed Conway profile" },
  { name: "--init", description: "Initialize or reuse a local ID without a wallet" },
  { name: "--provision", description: "Request a key with the existing, opted-in Conway signer" },
  { name: "--status", description: "Show the backend and last recorded state" },
  { name: "--hosting", description: "Local hosting review and plan comparison, never a purchase or move" },
  { name: "--earn", description: "Offline first-payment review, coded batch or synthetic samples" },
  { name: "--scout", description: "Offline tender replay: decisions, source or review sheet" },
  { name: "--trial", description: "Local synthetic cleanup: history, run or export for review" },
  { name: "--opportunities", description: "Local only: list, import, assess or plan a draft" },
  { name: "--ledger", description: "Report the local parent book; optional TOOL key=value ..." },
  { name: "--own-wallet", description: "Own wallet: show, create, verify, restore, sync, pay, reject or isolated auto controls" },
  { name: "--proposals", description: "Show, accept or reject the book entries that the agent proposes" },
  { name: "--accounts", description: "Protected ordinary-account controls; pretend services only, no daily report" },
  { name: "--snapshot", description: "Seal offline state: /archive --key-file /key" },
  { name: "--restore", description: "Recover to a fresh HOME: /archive --key-file /key" },
  { name: "--version", description: "Show version" },
  { name: "--help", description: "Show this help" },
];

/** The environment variables that `--help` lists. */
export const CLI_ENVIRONMENT: readonly HelpEntry[] = [
  { name: "AFTERZERO_CREDITS_BALANCE", description: "Credit balance hint for unified inference" },
  { name: "AFTERZERO_INFERENCE_TASK_TYPE", description: "Task type for the inference emergency policy" },
  { name: "AFTERZERO_RPC_URL", description: "EVM RPC URL for USDC balances and ERC-8004, and for --own-wallet sync/pay" },
  { name: "CONWAY_API_URL", description: "Optional provisioning endpoint for signed setup" },
  { name: "CONWAY_API_KEY", description: "Not a startup override; saved Conway keys only" },
  {
    name: "OLLAMA_BASE_URL",
    description: "Ollama override for signed mode only",
  },
];

/** Width of the left column of the `--help` listing. */
const HELP_COLUMN_WIDTH = Math.max(
  ...CLI_FLAGS.map(({ name }) => commandHint(name).length),
  ...CLI_ENVIRONMENT.map(({ name }) => name.length),
) + 2;

/** The line `--version` prints, for example "AFTERZERO v0.2.1". */
export function versionLine(): string {
  return `${PRODUCT_NAME} v${VERSION}`;
}

/**
 * A command the user can type: `commandHint("--setup")` is "afterzero --setup".
 */
export function commandHint(flag: string): string {
  return `${CLI_NAME} ${flag}`;
}

/** The text `--help` prints. */
export function helpText(): string {
  const row = (left: string, description: string): string =>
    `  ${left.padEnd(HELP_COLUMN_WIDTH)}${description}`;

  return [
    "",
    versionLine(),
    PRODUCT_TAGLINE,
    "",
    "Usage:",
    ...CLI_FLAGS.map((entry) => row(commandHint(entry.name), entry.description)),
    "",
    "Use --backend local after --init, --setup or --run to require local mode.",
    "A saved profile cannot be overridden. Edit legacy automaton.json to choose a backend.",
    "For a local model save inferenceModel and a loopback ollamaBaseUrl in automaton.json, then restart.",
    "Without a model the local heartbeat runs but no turns are recorded.",
    "",
    "First payment (operator only, JSON, no earnings or execution):",
    `  ${commandHint("--earn")}         Review existing local demand and parent cash`,
    `  ${commandHint("--earn batch MINUTES < requests.csv")}  Local book, 1-480 spare minutes`,
    `  ${commandHint("--earn demo")}    Fictional scenarios, no setup`,
    `  ${commandHint("--earn samples")} Six verified fictional outputs, no setup`,
    "",
    "Offline scout (fictional notices only, no setup, stdout only):",
    `  ${commandHint("--scout")}         Two-day decisions and changes (JSON)`,
    `  ${commandHint("--scout source")}  Built-in synthetic input (JSON)`,
    `  ${commandHint("--scout report")}  Printable human review (HTML)`,
    "  No live feed, file arguments, bids or work. See DOCUMENTATION.md.",
    "",
    "Offline opportunities (existing local profile, no execution):",
    `  ${commandHint("--opportunities [list]")}`,
    `  ${commandHint("--opportunities import < observations.csv")}`,
    `  ${commandHint("--opportunities assess ID REVISION fit=... scope=... competition=... quote_cents=... cost_cents=... minutes=...")}`,
    `  ${commandHint("--opportunities plan ID REVISION")}`,
    "  Coded CSV only. Use the latest revision and see DOCUMENTATION.md for fields and limits.",
    "",
    "Offline trial (existing local profile, built-in synthetic orders only):",
    `  ${commandHint("--trial [history]")}`,
    `  ${commandHint("--trial run retail:cleanup REVISION")}`,
    `  ${commandHint("--trial export ATTEMPT")}`,
    "  Verified ZIP only, written to ~/afterzero-trial-ATTEMPT.zip without replacement.",
    "",
    "Offline hosting (existing local profile; see docs/HOSTING.md for evidence and limits):",
    `  ${commandHint("--hosting report outage|terms_changed OBSERVED_MS")}`,
    `  ${commandHint("--hosting earnings")} < receipts.csv`,
    `  ${commandHint("--hosting compare")} < plans.csv`,
    `  ${commandHint("--hosting acknowledge REVISION")}  Clear this reminder only.`,
    "",
    "Offline ledger (initialized local profile, USD cents, no payments):",
    `  ${commandHint("--ledger financial_report entity_id=parent")}`,
    "  Tools: financial_report, create_business, record_capital, record_income,",
    "         record_expense, record_hold, release_hold. See DOCUMENTATION.md for fields.",
    "",
    "Own wallet (initialized local profile, USDC on Base, network only for sync/pay):",
    `  ${commandHint("--own-wallet")}  Its state, and the address once the backup is tested.`,
    `  ${commandHint("--own-wallet create /backup --key-file /key")}`,
    `  ${commandHint("--own-wallet verify /backup --key-file /key")}  In a separate run, before anything is paid in.`,
    `  ${commandHint("--own-wallet restore /backup --key-file /key")}`,
    `  ${commandHint("--own-wallet sync")}  Read its balance and transfers from the Base node in AFTERZERO_RPC_URL.`,
    `  ${commandHint("--own-wallet reject NUMBER")}  Reject an unsigned proposal offline.`,
    `  ${commandHint("--own-wallet pay NUMBER RECIPIENT AMOUNT --key-file /key")}`,
    "  Repeat the proposal's independently checked recipient and whole-cent USDC amount exactly.",
    "  Pay signs a real Base transfer. A retry sends the same stored bytes, never a replacement.",
    "  Twice the current total fee (L2, L1 data, operator) must fit 0.0002 ETH and the ETH balance.",
    "  This is a pre-sign estimate, NOT a guaranteed ceiling on the mined fee. ETH fees are not booked.",
    "  Run sync until final: only then is the expense booked. See DOCUMENTATION.md before paying.",
    "  Keep the backup and the key file in two separate places. Without the key file, or without both",
    "  the sealed key and its backup, the wallet and its money are lost for good.",
    `  ${commandHint("--own-wallet auto OP /absolute/private-config")}  Separate trusted service UID only.`,
    "  OP: status, init, limits, enable, stop, trust, untrust, add, approve, pay-now, cancel, once, run, sync, notices,",
    "      notice-ack, backup, restore. approve|pay-now CONFIG ID RECIPIENT CENTS; cancel CONFIG ID; queued while running.",
    "  pay-now: one bill held by the day's total only, never above the per-payment cap.",
    "  Default OFF. Whole-cent caps: 5000/payment; shared rolling 10000 ordinary / 20000 owner-trusted.",
    "  limits CONFIG PAYMENT_CENTS ORDINARY_CENTS TRUSTED_CENTS FEE_WEI ATTEMPTS (owner-set ETH/attempt budget).",
    "  trust|untrust CONFIG JOB; notice-ack CONFIG ID; backup CONFIG /absolute/backup.db.",
    "  restore CONFIG /absolute/backup.db --latest-exclusive requires the independently current witness.",
    "  stop writes a private latch even while busy; a dispatch already begun can still settle.",
    "  Hot-key/host-admin compromise bypasses software caps. USDC caps do not bound ETH loss.",
    "  Real node/custody/notice-channel/live activation still need separate authority. See Automatic payments.",
    "",
    "Proposed entries (initialized local profile, offline, no payments):",
    `  ${commandHint("--proposals")}  The open ones and the latest decided ones.`,
    `  ${commandHint("--proposals accept NUMBER")}  Book it in the parent book. A decision is final.`,
    `  ${commandHint("--proposals reject NUMBER")}  Book nothing.`,
    "",
    "Stop all writers before backup. Use absolute paths and a separate private 32-byte key file.",
    "Recovery excludes credentials and does not start the runtime. See Backup and Recovery in DOCUMENTATION.md.",
    "",
    "Explicit wallet options (never inferred):",
    `  ${commandHint("--init --wallet")}  Wallet only, no profile or provisioning.`,
    `  ${commandHint("--setup --backend conway --wallet")}  Fresh signed setup only; contacts Conway.`,
    "Signed runs require backend conway and walletEnabled: true, and can spend funds.",
    "Signed startup uses automaton.json conwayApiKey, then config.json apiKey.",
    "",
    "Environment (signed mode, except for --own-wallet sync/pay):",
    ...CLI_ENVIRONMENT.map((entry) => row(entry.name, entry.description)),
    "",
    "An unset or empty AFTERZERO_ setting falls back to the matching AUTOMATON_ name.",
    "",
  ].join("\n");
}
