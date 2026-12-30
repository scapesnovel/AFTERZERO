/** What the form finds out about a file before it takes an order (O1): the same tool and the same separate checker as AFTERZERO's work program, in the same
 * isolated processes. The package that will come back is known from here on, because the same result always gives the same bytes. */
import type { Candidate } from "../../cleanup.js";
import { runStage, StageAway } from "../../isolate.js";
import { cleanShopOrders, isShopInput } from "../../shop-orders.js";
import { verifyCleanup } from "../../verify.js";
import { packageOf } from "../delivery.js";
import { sha256 } from "../store.js";
import { requestOf } from "./text.js";

/** One request must fit well into a page of the source, counted as JSON. */
export const ORDER_BYTES = 240_000;
/** What the customer sees of his result before he pays. */
export interface Preview {
  readonly rows: number; readonly kept: number; readonly duplicates: number; readonly conflicts: number; readonly invalid: number; readonly valueCents: number;
  /** The first line is the header. Cells as written, for a page that escapes them. */
  readonly first: readonly (readonly string[])[];
}
export interface Expected { readonly preview: Preview; readonly sha256: string; readonly bytes: number }
/** Why a file is not taken, in fixed words. */
export class FileRefused extends Error {}

/** The first lines of a cleaned file. Its form is known: commas, quotes only where needed, CRLF, no line break inside a cell. */
const firstOf = (cleaned: string): string[][] => cleaned.split("\r\n", 6).filter(Boolean).map(line =>
  [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(([, quoted, plain]) => quoted === undefined ? plain : quoted.replace(/""/g, '"')));

/** Throws `FileRefused` for what the file does, and `StageAway` when the tool could not run at this moment. `tool` is asked right before the tool runs. */
export function expect(input: string, tool: () => void): Expected {
  if (!isShopInput(input) || /\p{Surrogate}/u.test(input)) throw new FileRefused("This is not a file from this form.");
  if (Buffer.byteLength(JSON.stringify(requestOf({ input, cents: 500, dueMs: 0 }))) > ORDER_BYTES) throw new FileRefused("The chosen columns hold too much text. Split the file into two.");
  tool();
  let candidate: Candidate, evidence: ReturnType<typeof verifyCleanup>;
  try {
    candidate = JSON.parse(runStage(cleanShopOrders, input)) as Candidate;
    evidence = verifyCleanup(input, candidate, sha256(["work-input-1", input]));
  } catch (error) {
    if (error instanceof StageAway) throw error;
    throw new FileRefused("The tool cannot read this file. Check that every row has the same columns and that no cell holds more than 2,000 characters.");
  }
  const { records: rows, kept, duplicates, conflicts, invalid, valueCents } = evidence;
  if (!kept) throw new FileRefused("No row of this file could be read with these choices. Check which column is which, and how dates and prices are written.");
  const made = packageOf(JSON.stringify({ source: input, candidate, evidence }), "synthetic");
  return { preview: { rows, kept, duplicates, conflicts, invalid, valueCents, first: firstOf(candidate.cleaned) }, sha256: made.sha256, bytes: made.bytes };
}
