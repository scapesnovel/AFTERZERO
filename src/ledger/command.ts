/** Direct operator input only. The command never starts a runtime or selects a signer. */
import { commandHint } from "../branding.js";
import { openLocalInstallation } from "../state/local-installation.js";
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

export async function runLedgerCommand({ tool, args }: LedgerCommand): Promise<string> {
  if (!isLedgerRequest(tool, args)) invalid();
  const db = openLocalInstallation("ledger");
  try {
    const call = await createLedgerTools(db).run(tool, args, "creator");
    if (call.error) throw new Error(call.error);
    return call.result;
  } finally {
    db.close();
  }
}
