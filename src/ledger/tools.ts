/** Operator catalog only. Never append to model, installed-tool or worker catalogs. */
import { randomUUID } from "node:crypto";
import { PolicyEngine } from "../agent/policy-engine.js";
import { createDefaultRules } from "../agent/policy-rules/index.js";
import { SpendTracker } from "../agent/spend-tracker.js";
import { executeTool, toolsToInferenceFormat } from "../agent/tools.js";
import type {
  AutomatonDatabase, AutomatonTool, InputSource, PolicyDecision, PolicyRule, ToolCallResult,
} from "../types.js";
import {
  createBusiness, ENTITY_ID, EXPENSE_CATEGORIES, INCOME_CATEGORIES, postEntry,
  recordHold, REFERENCE, releaseHold,
} from "./ledger.js";
import { financialReport } from "./reports.js";

type Field =
  | { type: "integer"; minimum: number; maximum: number }
  | { type: "string"; pattern: string }
  | { type: "string"; enum: readonly string[] };
type Shape = Record<string, Field>;
type Values<T extends Shape> = {
  [K in keyof T]: T[K] extends { type: "integer" } ? number :
    T[K] extends { enum: readonly (infer V)[] } ? V : string;
};
type Context = { db: AutomatonDatabase };

const entity = { entity_id: { type: "string", pattern: ENTITY_ID.source } } as const;
const reference = { type: "string", pattern: REFERENCE.source } as const;
const identified = { ...entity, reference };
const amount = {
  ...identified, amount_cents: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
} as const;

function matches(field: Field, value: unknown): boolean {
  if (field.type === "integer") {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= field.minimum && value <= field.maximum;
  }
  return typeof value === "string" && ("enum" in field ? field.enum.includes(value) : new RegExp(field.pattern).test(value));
}

/** A single field specification drives tool metadata, runtime validation and handler types. */
function define<const R extends Shape, const O extends Shape>(
  name: string, description: string, required: R, optional: O,
  apply: (db: AutomatonDatabase["raw"], args: Values<R> & Partial<Values<O>>) => object,
) {
  const properties: Shape = { ...required, ...optional };
  const keys = Object.keys(required);
  const valid = (args: Record<string, unknown>): args is Values<R> & Partial<Values<O>> =>
    args !== null && typeof args === "object" && Object.getPrototypeOf(args) === Object.prototype &&
    keys.every((key) => Object.hasOwn(args, key)) &&
    Object.keys(args).every((key) => Object.hasOwn(properties, key) && matches(properties[key], args[key]));
  const tool: AutomatonTool<Context> = {
    name, description, category: "financial", riskLevel: name === "financial_report" ? "safe" : "caution",
    parameters: { type: "object", properties, required: keys, additionalProperties: false },
    async execute(args, { db }) {
      if (!valid(args)) throw new Error("Invalid ledger arguments.");
      return JSON.stringify(apply(db.raw, args));
    },
  };
  return { tool, valid };
}

const catalog = [
  define("create_business", "Create a separate book under parent, not a legal entity.", entity, {},
    (db, args) => createBusiness(db, args.entity_id)),
  define("record_capital", "Record contributed cash in USD cents, not revenue.", amount, {},
    (db, args) => postEntry(db, {
      entityId: args.entity_id, reference: args.reference, amountCents: args.amount_cents, kind: "capital",
    })),
  define("record_income", "Record received revenue in USD cents. Does not collect money.",
    { ...amount, category: { type: "string", enum: INCOME_CATEGORIES } }, {},
    (db, args) => postEntry(db, {
      entityId: args.entity_id, reference: args.reference, amountCents: args.amount_cents,
      kind: "income", category: args.category,
    })),
  define("record_expense", "Record a paid expense in USD cents, optionally settling a commitment. Never pays.",
    { ...amount, category: { type: "string", enum: EXPENSE_CATEGORIES } }, { commitment_ref: reference },
    (db, args) => postEntry(db, {
      entityId: args.entity_id, reference: args.reference, amountCents: args.amount_cents,
      kind: "expense", category: args.category, commitmentRef: args.commitment_ref,
    })),
  define("record_hold", "Earmark USD cents as a commitment or reserve, without spending.",
    { ...amount, kind: { type: "string", enum: ["commitment", "reserve"] } }, {},
    (db, args) => recordHold(db, {
      entityId: args.entity_id, reference: args.reference, amountCents: args.amount_cents, kind: args.kind,
    })),
  define("release_hold", "Release a reserve or cancel an open commitment.", identified, {},
    (db, args) => releaseHold(db, args.entity_id, args.reference)),
  define("financial_report", "Report one book (default parent); optionally compare observed USD cents.", {}, {
    ...entity, observed_cash_cents: { type: "integer", minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
  }, (db, args) => financialReport(db, args.entity_id, args.observed_cash_cents)),
];

export function isLedgerRequest(name: string, args: Record<string, unknown>): boolean {
  return catalog.find(({ tool }) => tool.name === name)?.valid(args) ?? false;
}

const rule: PolicyRule = {
  id: "ledger.operator", priority: 1, appliesTo: { by: "all" },
  description: "Only explicit, validated operator instructions can access this installation's books.",
  evaluate({ tool, args, turnContext }) {
    if (turnContext.inputSource !== "creator") {
      return { rule: this.id, action: "deny", reasonCode: "LEDGER_OPERATOR", humanMessage: "Operator input required." };
    }
    if (!isLedgerRequest(tool.name, args)) {
      return { rule: this.id, action: "deny", reasonCode: "LEDGER_ARGUMENTS", humanMessage: "Invalid ledger arguments." };
    }
    return null;
  },
};

/** The inherited logger is best-effort. Require this request's decision before ledger access. */
class LedgerPolicy extends PolicyEngine {
  constructor(private readonly book: AutomatonDatabase) {
    super(book.raw, [rule, ...createDefaultRules()]);
  }

  override logDecision(decision: PolicyDecision): void {
    const requestId = `ledger:${randomUUID()}`;
    super.logDecision(decision, requestId);
    const recorded = this.book.raw.prepare(`SELECT 1 FROM policy_decisions WHERE rowid = last_insert_rowid()
      AND turn_id = ? AND decision = ? AND tool_name = ?`).get(requestId, decision.action, decision.toolName);
    if (!recorded) throw new Error("Ledger policy decision could not be recorded. Tool not executed.");
  }
}

/** Input origin is supplied by the host, never taken from a tool argument. */
export function createLedgerTools(db: AutomatonDatabase) {
  const tools = catalog.map(({ tool }) => tool);
  const policy = new LedgerPolicy(db);
  const sessionSpend = new SpendTracker(db.raw);
  return {
    definitions: structuredClone(toolsToInferenceFormat(tools)),
    async run(name: string, args: Record<string, unknown>, source: InputSource | undefined): Promise<ToolCallResult> {
      const response = await executeTool(name, args, tools, { db }, policy, {
        inputSource: source, turnToolCallCount: 0, sessionSpend,
      });
      response.arguments = {};
      return response;
    },
  };
}
