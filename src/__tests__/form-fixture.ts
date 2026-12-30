/** The order form with both doors open, as a customer and as AFTERZERO reach it. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FormDoors, openDoor } from "../economy/work/form/doors.js";
import { FormStore } from "../economy/work/form/store.js";
import { shopInput, type ShopChoice } from "../economy/shop-orders.js";

export const CHOICE: ShopChoice = { delimiter: ",", dates: "unstated", decimal: "point", currency: null,
  columns: { order_id: "Order", order_date: "Date", sku: "Code", units: "Qty", unit_price: "Price" } };
/** A small file of its own for each number. */
export const fileOf = (n: number, rows = 1) => `Order,Date,Code,Qty,Price\n${Array.from({ length: rows }, (_, i) => `#${n}-${i + 1},2026-03-11,TEE-1,1,9.50\n`).join("")}`;
export const inputOf = (n: number, rows = 1) => shopInput(fileOf(n, rows), CHOICE);
export const WALLET = `0x${"a1".repeat(20)}`;
export const pageOf = (n: number) => n.toString(16).padStart(64, "0");
export const orderOf = (n: number, change: Record<string, unknown> = {}) => ({ page: pageOf(n), input: inputOf(n), payer: WALLET, cents: 450 + n, agreed: true, ...change });

export async function formWorld(tool?: ConstructorParameters<typeof FormDoors>[1]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "form-"))), folder = path.join(root, "form");
  let store = FormStore.open(folder), doors = new FormDoors(store, tool), failures = 0;
  const customers = await openDoor(0, request => doors.customer(request), () => { failures++; }), work = await openDoor(0, (request, host) => doors.afterzero(request, host), () => { failures++; });
  return {
    folder, root, customers, work, failures: () => failures, store: () => store,
    get: (at: string, headers: Record<string, string> = {}) => fetch(customers.origin + at, { headers }),
    async order(body: unknown, from = "203.0.113.1", type = "application/json") {
      const answer = await fetch(`${customers.origin}/order`, { method: "POST", headers: { "content-type": type, "x-forwarded-for": from }, body: typeof body === "string" ? body : JSON.stringify(body) });
      return { status: answer.status, ...await answer.json() as { error?: string; cents?: number } };
    },
    /** The program stops and starts again; its ports stay, so the way back is the same. */
    restart() { store.close(); store = FormStore.open(folder); doors = new FormDoors(store, tool); },
    async close() { await customers.close(); await work.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}
