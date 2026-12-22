/** Offline operator commands only. Parse before startup and emit one complete JSON document. */
import { commandHint } from "../../branding.js";
import { financialReport } from "../../ledger/reports.js";
import { openEconomy } from "../command.js";
import { earningSnapshot } from "../store.js";
import { liquidity } from "./cash.js";
import { earningDemo } from "./demo.js";
import { EARN_BYTES } from "./register.js";
import { sampleBundle } from "./samples.js";
import { compareWork, MAX_BOX } from "./select.js";

export class EarnCommandError extends Error {}
export type EarnCommand = { action: "--earn" } & (
  | { operation: "local" | "demo" | "samples" }
  | { operation: "batch"; minutes: number }
);

export function parseEarnCommand(options: readonly string[]): EarnCommand {
  const action = "--earn";
  if (!options.length) return { action, operation: "local" };
  const [operation, value] = options;
  if (options.length === 1 && (operation === "demo" || operation === "samples")) return { action, operation };
  if (options.length === 2 && operation === "batch" && /^[1-9][0-9]{0,2}$/.test(value) && Number(value) <= MAX_BOX) {
    return { action, operation, minutes: Number(value) };
  }
  throw new EarnCommandError(`Invalid earning command. See ${commandHint("--help")} and docs/EARN.md.`);
}

async function readBatch(input: AsyncIterable<unknown>) {
  if (input === process.stdin && process.stdin.isTTY) throw new Error();
  const chunks: Buffer[] = [];
  let remaining = EARN_BYTES;
  for await (const chunk of input) {
    if (!Buffer.isBuffer(chunk) || !chunk.length || chunk.length > remaining) throw new Error();
    chunks.push(Buffer.from(chunk));
    remaining -= chunk.length;
  }
  // Never strip a high bit into an accepted ASCII code.
  return Buffer.concat(chunks).toString("latin1");
}

function localReview(db: ReturnType<typeof openEconomy>) {
  const { book, opportunities } = earningSnapshot(db);
  const cash = liquidity(book);
  // E1 groups are evidence, not a set of independently payable requests. Do not invent missing fields.
  return {
    kind: "offline-demand-review" as const, cash,
    limits: "Grouped E1 signals only. No payout, rights or fee assumptions. Not income or authorization.",
    next: cash.resolveShortfallFirst ? "Review uncovered commitments first." : !opportunities.length ?
      "No saved evidence. Do not assume demand." : "Check each distinct request and payout terms separately before comparison.",
    opportunities: opportunities.map(({ id, demand, lastSeen, requestOrigins, pricedOrigins, ceilingCents, reasons,
      canDraft, surplusIfSoldCents }) => ({ id, demand, lastSeen, requestOrigins, pricedOrigins, ceilingCents,
      canDraft, reasons, surplusIfSoldCents, netIfPaidCents: null, receiptMinutes: null,
      next: canDraft ? "Draft eligible only. Verify rights, fees, cutoff and time to usable payment." : reasons[0] })),
  };
}

export async function runEarnCommand(command: EarnCommand, input?: AsyncIterable<unknown>): Promise<string> {
  const json = (value: unknown) => JSON.stringify(value) + "\n";
  try {
    if (command.operation === "demo") return json(earningDemo());
    if (command.operation === "samples") return json(sampleBundle());
    // Consume bounded stdin before taking a snapshot. Never hold a transaction open on a pipe.
    const csv = command.operation === "batch" ? await readBatch(input ?? process.stdin) : "";
    const db = openEconomy(true);
    try {
      if (command.operation === "batch") return json(compareWork(csv, command.minutes, financialReport(db, "parent")));
      return json(localReview(db));
    } finally { db.close(); }
  } catch {
    if (command.operation === "batch") throw new EarnCommandError("Earning batch refused. Check coded input, references and local book.");
    if (command.operation === "local") throw new EarnCommandError("Earning review requires a current local profile, identity, evidence schema and valid parent book.");
    throw new EarnCommandError("Unable to verify synthetic earning example.");
  }
}
