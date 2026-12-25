/** Trusted releaser only. No model-controlled trust, policy or counters. */
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { EXPENSE_CATEGORIES } from "../ledger/ledger.js";
import { NETWORKS } from "./history.js";
import { MAX_CENTS } from "./payments.js";

export const AUTOMATIC_LIMITS = Object.freeze({ paymentCents: 5_000, ordinaryCents: 10_000, trustedCents: 20_000 });
export const ROLLING_DAY_MS = 86_400_000;
export const CLOCK_GAP_MS = 300_000;
/** How long the node may stay unreachable, or the balance unexplained, before one durable notice (AP1f.4). A stated choice. */
export const STALL_MS = 1_800_000;
export const SAFE_REFERENCE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
export class AutomaticPaymentError extends Error {}
export function automaticRefusal(): never {
  throw new AutomaticPaymentError("Automatic payment is withheld. Check the protected owner status; no replacement was sent.");
}
export function safeReference(value: unknown): value is string {
  return typeof value === "string" && SAFE_REFERENCE.test(value);
}
export function wholeCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 20_000;
}
/** A canonical bill may exceed every automatic limit: it is then held for the owner, never split. */
export function billCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= MAX_CENTS;
}
/** Why a bill waits. `owner` codes wait for an owner-only decision on exactly that bill; the
 * others go ahead by themselves once there is room. Fixed codes only, never untrusted prose. */
export const HOLD_CODES = Object.freeze({
  "above-payment-limit": "owner", "possible-duplicate": "owner", "records-closed": "owner", conflict: "owner",
  "daily-total": "automatic", "fee-budget": "automatic", funds: "automatic", preflight: "automatic",
} as const);
export type HoldCode = keyof typeof HOLD_CODES;
/** Owner holds an approval of exactly that bill may answer. A conflict is never approved away. */
export const APPROVABLE: readonly HoldCode[] = Object.freeze(["above-payment-limit", "possible-duplicate", "records-closed"]);
export interface AutomaticPolicy {
  readonly revision: number;
  readonly enabled: boolean;
  readonly stopped: boolean;
  readonly paymentCents: number;
  readonly ordinaryCents: number;
  readonly trustedCents: number;
  /** Reservation ceiling at preflight, NOT a guaranteed mined-fee ceiling. */
  readonly feeBudgetWei: string | null;
  readonly attemptLimit: number | null;
}
export interface CanonicalObligation {
  readonly source: string;
  readonly externalRef: string;
  /** The upstream whole invoice, not an agent-created instalment identifier. */
  readonly groupRef: string;
  readonly job: string;
  readonly to: Address;
  readonly amountCents: number;
  readonly category: typeof EXPENSE_CATEGORIES[number];
  readonly purpose: string;
}
/** `own` is the wallet itself; omitted only for the shape check before a bill enters the private inbox. */
export function validateObligation(value: CanonicalObligation, own?: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "amountCents,category,externalRef,groupRef,job,purpose,source,to" ||
      ![value.source, value.externalRef, value.groupRef, value.job, value.purpose].every(safeReference) ||
      !billCents(value.amountCents) || !EXPENSE_CATEGORIES.some(each => each === value.category) ||
      !isAddress(value.to) || getAddress(value.to) !== value.to ||
      value.to === zeroAddress || (own !== undefined && value.to === getAddress(own)) ||
      NETWORKS.some(each => getAddress(each.usdc) === value.to)) automaticRefusal();
}
export function validatePolicy(limits: Pick<AutomaticPolicy, "paymentCents" | "ordinaryCents" | "trustedCents">): void {
  if (!wholeCents(limits.paymentCents) || !wholeCents(limits.ordinaryCents) || !wholeCents(limits.trustedCents) ||
      limits.paymentCents > AUTOMATIC_LIMITS.paymentCents || limits.ordinaryCents > AUTOMATIC_LIMITS.ordinaryCents ||
      limits.trustedCents > AUTOMATIC_LIMITS.trustedCents || limits.paymentCents > limits.ordinaryCents ||
      limits.ordinaryCents > limits.trustedCents) automaticRefusal();
}
/** `off` = not running or invalid input; a hold code = this bill waits; null = within every limit.
 * `approved` is the owner's approval of exactly this bill above the per-payment limit: it lifts the
 * per-payment and shared-total checks for that bill only, never the ETH/attempt budget or stop. */
/** `paidNow` (AP1f.5) is the owner's `pay-now` of exactly this bill: it lifts the shared total only. */
export function automaticBudgetHold(policy: AutomaticPolicy, amountCents: number, trusted: boolean, totalCents: number,
  feeReservedWei: bigint, attempts: number, reservationWei: bigint, approved = false, paidNow = false): "off" | "above-payment-limit" | "daily-total" | "fee-budget" | null {
  if (!policy.enabled || policy.stopped || !billCents(amountCents) || !Number.isSafeInteger(totalCents) || totalCents < 0 ||
      policy.feeBudgetWei === null || policy.attemptLimit === null) return "off";
  if (!approved && amountCents > policy.paymentCents) return "above-payment-limit";
  if (!approved && !paidNow && totalCents + amountCents > (trusted ? policy.trustedCents : policy.ordinaryCents)) return "daily-total";
  if (feeReservedWei + reservationWei > BigInt(policy.feeBudgetWei) || attempts + 1 > policy.attemptLimit) return "fee-budget";
  return null;
}
export function requireAutomaticBudget(policy: AutomaticPolicy, amountCents: number, trusted: boolean, totalCents: number,
  feeReservedWei: bigint, attempts: number, reservationWei: bigint, approved = false, paidNow = false): void {
  if (automaticBudgetHold(policy, amountCents, trusted, totalCents, feeReservedWei, attempts, reservationWei, approved, paidNow) !== null) automaticRefusal();
}
