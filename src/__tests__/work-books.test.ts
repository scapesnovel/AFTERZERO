import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bookIncome, incomeRef, ownWallet } from "../economy/work/books.js";
import { financialReport } from "../ledger/reports.js";
import { createDatabase } from "../state/database.js";
import { WALLET } from "./work-payment-node.js";

const payment = `0x${"ab".repeat(32)}:7`, sale = { payment, cents: 451, wallet: WALLET };
let root: string, file: string, state: ReturnType<typeof createDatabase>;
const revenue = () => financialReport(state.raw, "parent").revenueCents;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "books-")); file = path.join(root, "state.db"); state = createDatabase(file); });
afterEach(() => { state.close(); fs.rmSync(root, { recursive: true, force: true }); });

it("books a payment once as income, also after a new start", () => {
  const first = bookIncome(state.raw, sale); expect(first.created).toBe(true); expect(revenue()).toBe(451);
  expect(bookIncome(state.raw, sale)).toEqual({ ...first, created: false });
  state.close(); state = createDatabase(file);
  expect(bookIncome(state.raw, sale)).toEqual({ ...first, created: false }); expect(revenue()).toBe(451);
  bookIncome(state.raw, { ...sale, payment: `0x${"ab".repeat(32)}:8`, cents: 452 }); expect(revenue()).toBe(903); // Another transfer of the same transaction.
});
it("takes no other sum for a payment that is booked", () => {
  bookIncome(state.raw, sale); expect(() => bookIncome(state.raw, { ...sale, cents: 452 })).toThrow("conflicts"); expect(revenue()).toBe(451);
});
it("books nothing that is no payment or no sum", () => {
  for (const wrong of ["", "x", payment.toUpperCase(), `0x${"ab".repeat(32)}`, `${payment} `, `0x${"ab".repeat(32)}:07`, `0x${"ab".repeat(31)}:7`]) expect(() => incomeRef(wrong), wrong).toThrow("Not a payment");
  for (const cents of [0, -1, 1.5, NaN]) expect(() => bookIncome(state.raw, { ...sale, cents })).toThrow(); expect(revenue()).toBe(0);
});
it("books nothing when customers pay into AFTERZERO's own wallet, where the proposals book", () => {
  expect(ownWallet(state.raw, WALLET)).toBe(false);
  state.raw.prepare("INSERT INTO own_wallet (id, address, created_ms) VALUES (1, ?, 1)").run(WALLET.toUpperCase().replace("0X", "0x"));
  expect(ownWallet(state.raw, WALLET)).toBe(true); expect(() => bookIncome(state.raw, sale)).toThrow("Nothing was booked"); expect(revenue()).toBe(0);
});
