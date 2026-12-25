/** Trusted releaser only. No model-controlled trust, policy or counters. */
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { EXPENSE_CATEGORIES } from "../ledger/ledger.js";
import { NETWORKS } from "./history.js";

export const AUTOMATIC_LIMITS = Object.freeze({ paymentCents: 5_000, ordinaryCents: 10_000, trustedCents: 20_000 });
export const ROLLING_DAY_MS = 86_400_000;
export const CLOCK_GAP_MS = 300_000;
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
export function validateObligation(value: CanonicalObligation, own: string): void {
  if (Object.keys(value).sort().join(",") !== "amountCents,category,externalRef,groupRef,job,purpose,source,to" ||
      ![value.source, value.externalRef, value.groupRef, value.job, value.purpose].every(safeReference) ||
      !wholeCents(value.amountCents) || !EXPENSE_CATEGORIES.some(each => each === value.category) ||
      !isAddress(value.to) || getAddress(value.to) !== value.to ||
      value.to === zeroAddress || value.to === getAddress(own) ||
      NETWORKS.some(each => getAddress(each.usdc) === value.to)) automaticRefusal();
}
export function validatePolicy(limits: Pick<AutomaticPolicy, "paymentCents" | "ordinaryCents" | "trustedCents">): void {
  if (!wholeCents(limits.paymentCents) || !wholeCents(limits.ordinaryCents) || !wholeCents(limits.trustedCents) ||
      limits.paymentCents > AUTOMATIC_LIMITS.paymentCents || limits.ordinaryCents > AUTOMATIC_LIMITS.ordinaryCents ||
      limits.trustedCents > AUTOMATIC_LIMITS.trustedCents || limits.paymentCents > limits.ordinaryCents ||
      limits.ordinaryCents > limits.trustedCents) automaticRefusal();
}
export function requireAutomaticBudget(policy: AutomaticPolicy, amountCents: number, trusted: boolean, totalCents: number,
  feeReservedWei: bigint, attempts: number, reservationWei: bigint): void {
  if (!policy.enabled || policy.stopped || !wholeCents(amountCents) || amountCents > policy.paymentCents ||
      !Number.isSafeInteger(totalCents) || totalCents < 0 ||
      totalCents + amountCents > (trusted ? policy.trustedCents : policy.ordinaryCents) ||
      policy.feeBudgetWei === null || policy.attemptLimit === null ||
      feeReservedWei + reservationWei > BigInt(policy.feeBudgetWei) || attempts + 1 > policy.attemptLimit) automaticRefusal();
}
