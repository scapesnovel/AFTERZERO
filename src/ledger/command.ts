/** Direct operator input only. The command never starts a runtime or selects a signer. */
import fs from "node:fs";
import { commandHint } from "../branding.js";
import { loadProfileStatus, resolvePath } from "../config.js";
import { stateDirLocations } from "../state-dir.js";
import { createDatabase } from "../state/database.js";
import { createLedgerTools, isLedgerRequest } from "./tools.js";

export interface LedgerCommand {
  action: "--ledger";
  tool: string;
  args: Record<string, string | number>;
}

function invalid(): never {
  throw new Error(`Invalid ledger command. Use ${commandHint("--help")} and whole USD cents.`);
}

/** Parse key=value pairs, not JSON numbers: never round a long decimal into an integer. */
export function parseLedgerCommand(options: readonly string[]): LedgerCommand {
  const [tool = "financial_report", ...fields] = options;
  if (fields.length > 5) invalid();
  const args: LedgerCommand["args"] = {};
  for (const field of fields) {
    if (field.length > 96) invalid();
    const [key, value, extra] = field.split("=");
    if (!/^[a-z][a-z_]*$/.test(key) || !value || extra !== undefined || Object.hasOwn(args, key)) invalid();
    if (key === "amount_cents" || key === "observed_cash_cents") {
      if (!/^(0|-?[1-9][0-9]{0,15})$/.test(value)) invalid();
      args[key] = Number(value);
    } else {
      args[key] = value;
    }
  }
  if (!isLedgerRequest(tool, args)) invalid();
  return { action: "--ledger", tool, args };
}

/** No directory migration or implicit setup. Only the operator's existing local installation. */
export async function runLedgerCommand({ tool, args }: LedgerCommand): Promise<string> {
  if (!isLedgerRequest(tool, args)) invalid();
  const { current, legacy } = stateDirLocations();
  if (fs.lstatSync(current, { throwIfNoEntry: false }) && fs.lstatSync(legacy, { throwIfNoEntry: false }) &&
      fs.realpathSync(current) !== fs.realpathSync(legacy)) {
    throw new Error("Ambiguous state directories. Inspect both installations before using the ledger.");
  }
  const profile = loadProfileStatus();
  if (profile?.backend !== "local") throw new Error("Ledger requires an initialized local profile.");
  const file = resolvePath(profile.dbPath);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Local ledger database missing. Check the profile and restore existing state.");
  }
  const db = createDatabase(file, "all", "existing-local");
  try {
    const call = await createLedgerTools(db).run(tool, args, "creator");
    if (call.error) throw new Error(call.error);
    return call.result;
  } finally {
    db.close();
  }
}
