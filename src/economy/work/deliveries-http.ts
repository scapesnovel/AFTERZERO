/** `work-http-v1`, the way back (E4f.2): how a source takes a finished package and says what became of it, over the same guarded connection that reads its
 * requests. Only the form is checked here. Nothing is noted, kept or decided, and no word of an answer gets further than as a code, a digest or a number. */
import type { CallAnswer } from "../../net/guarded-call.js";
import { PACKAGE_BYTES } from "./delivery-records.js";
import { between, exact, oneOf, orNull, refSha256, type Check } from "./rules.js";
import type { Outcome, Sending } from "./sending-records.js";
import { minute, waitOf, type WorkSource } from "./source.js";
import { sha256 } from "./store.js";

const PATH = "/v1/deliveries";
/** One question asks about so many packages at most. */
export const PER_QUESTION = 50;

/** The word of a service that it has a package of ours: for which of its requests, which bytes, since when, and who will pay how much for it. */
export interface Receipt {
  readonly id: string; readonly request: string; readonly sha256: string; readonly bytes: number;
  /** 2026-12-28T05:15Z. */
  readonly at: string;
  readonly payer: string | null; readonly cents: number | null;
}
/** All that a service can say of one key. The customer's answer and the payment it names are only its word: sending.ts notes the first and looks the second up. */
export type Said = { readonly key: string } & (
  | { readonly state: "unknown" }
  | { readonly state: "refused"; readonly reason: string }
  | { readonly state: "received"; readonly receipt: Receipt; readonly answer: "accepted" | "rejected" | null; readonly payment: string | null });

const like = (pattern: RegExp): Check => value => typeof value === "string" && pattern.test(value);
const digest = like(/^[0-9a-f]{64}$/), code = like(/^[A-Za-z0-9._:-]{1,128}$/);
const RECEIPT: Record<keyof Receipt, Check> = {
  id: code, request: value => typeof value === "string" && /^[^]{1,200}$/u.test(value) && !/\p{Surrogate}/u.test(value), sha256: digest, bytes: between(1, PACKAGE_BYTES), at: minute,
  payer: orNull(like(/^0x[0-9a-f]{40}$/)), cents: orNull(between(1, 999_999_999)),
};
const FORMS: Record<Said["state"], Record<string, Check>> = {
  unknown: { key: digest, state: oneOf("unknown") },
  refused: { key: digest, state: oneOf("refused"), reason: code },
  received: { key: digest, state: oneOf("received"), receipt: value => exact(value, RECEIPT) && (value.payer === null) === (value.cents === null),
    answer: oneOf("accepted", "rejected", null), payment: orNull(like(/^0x[0-9a-f]{64}:(0|[1-9][0-9]{0,8})$/)) },
};
const isSaid = (value: unknown): value is Said => Object.values(FORMS).some(form => exact(value, form));

/** What a 200 holds, and how long the source asks to be left alone. Every other status says nothing about a package. */
function read(answer: CallAnswer): { readonly json: unknown; readonly waitMs: number } {
  if (answer.kind !== "answer") return { json: null, waitMs: 0 };
  const { status, body, retryAfter } = answer, waitMs = status === 429 || status === 503 ? waitOf(retryAfter) : 0;
  if (status !== 200) return { json: null, waitMs };
  try { return { json: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown, waitMs }; } catch { return { json: null, waitMs }; }
}
/** Asks what became of the packages under these keys. `said` is null when the service did not answer for exactly them, each once. */
export async function ask(source: WorkSource, keys: readonly string[], authorize: () => boolean, signal?: AbortSignal): Promise<{ readonly said: readonly Said[] | null; readonly waitMs: number }> {
  const { json, waitMs } = read(await source.call({ method: "GET", path: keys.length ? `${PATH}?keys=${keys.join(",")}` : PATH, authorize, signal }));
  if (!exact(json, { deliveries: value => Array.isArray(value) && value.length === keys.length && value.every(isSaid) })) return { said: null, waitMs };
  const said = json.deliveries as Said[], named = new Set(said.map(each => each.key));
  return { said: named.size === keys.length && keys.every(key => named.has(key)) ? said : null, waitMs };
}
export interface Parcel { readonly key: string; /** The source's own number of the request. */ readonly request: string; readonly archive: Buffer; readonly sha256: string }
export interface Sent {
  /** False only when the service cannot have seen anything of it. */
  readonly left: boolean;
  /** It was not even tried, because something was in the way at the last moment. */
  readonly withheld: boolean;
  /** A receipt or a refusal under exactly this key. */
  readonly said: Said | null;
  readonly waitMs: number;
}
/** Sends one package once. `authorize` is asked right before. */
export async function send(source: WorkSource, { key, request, archive, sha256: made }: Parcel, authorize: () => boolean, signal?: AbortSignal): Promise<Sent> {
  const answer = await source.call({ method: "POST", path: PATH, body: archive, authorize, signal, headers: {
    "content-type": "application/zip", "content-length": String(archive.length), "idempotency-key": key, "work-request": encodeURIComponent(request), "work-sha256": made } });
  const { json, waitMs } = read(answer);
  return { left: answer.kind !== "not-sent", withheld: answer.kind === "not-sent" && (answer.reason === "dispatch-withheld" || answer.reason === "stopped"),
    said: isSaid(json) && json.key === key && json.state !== "unknown" ? json : null, waitMs };
}
/** What there is to note about a package after this word, or null when the word cannot be about it. A service that has other bytes under our key got them from us before a
 * restore, and it would never take these. */
export function outcomeOf(said: Said, sent: Pick<Sending, "recipient" | "package_sha256" | "package_bytes">): Outcome | null {
  if (said.state === "unknown") return { state: "absent", reason: "not_there" };
  if (said.state === "refused") return { state: "refused", receipt_sha256: sha256(["work-refusal-1", said.key, said.reason]) };
  const { receipt } = said, { payer, cents } = receipt, same = receipt.sha256 === sent.package_sha256;
  if (!sent.recipient.endsWith(`:${refSha256(receipt.request)}`) || (same && receipt.bytes !== sent.package_bytes)) return null;
  return { state: "delivered", receipt_sha256: sha256(["work-receipt-1", said.key, ...(Object.keys(RECEIPT) as (keyof Receipt)[]).map(name => receipt[name])]),
    ...(same ? {} : { reason: "other_package" as const }), ...(payer !== null && cents !== null ? { payer, cents } : {}) };
}
