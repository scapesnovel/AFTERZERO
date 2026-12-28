import type Database from "better-sqlite3";
import { claim } from "./queue.js";

// Only fixed internal capabilities. Never exempt installed tools by name.
const internal = new Set(["sleep", "enter_low_compute", "list_models"]);
const offline = new Set([
  "create_business", "record_capital", "record_income", "record_expense",
  "record_hold", "release_hold", "financial_report", "save_local_note", "list_local_notes",
  "read_books", "read_wallet", "propose_entry", "propose_payment",
  "read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery",
]);

export function requiresApproval(name: string, local: boolean): boolean {
  return !(local ? offline : internal).has(name);
}

/** Either return the exact snapshot authorized for dispatch or stop the call. */
export function authorize(db: Database.Database, name: string, scope: unknown, args: unknown) {
  try {
    const payload = JSON.stringify(args, (_, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error();
      return value;
    });
    const snapshot: unknown = JSON.parse(payload);
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new Error();
    const result = claim(db, name, JSON.stringify(scope), payload);
    if (result.status === "allowed") return { args: snapshot as Record<string, unknown> };
    return { error: `requires_approval: ${result.status} ${result.id}` };
  } catch {
    return { error: "requires_approval: unavailable" };
  }
}
