import type { Brief } from "./brief.js";

/** Trusted, self-contained data transforms for runStage. The caller supplies only paper-shop-v1. */
export function transformShop(text: string): string {
  const source: Brief = JSON.parse(text);
  const { stock, activity, periods, tickets } = source;
  const csv = (rows: (number | string)[][]) => rows.map(row => row.join(",") + "\r\n").join("");
  const items = source.catalogTsv.trimEnd().split("\n").slice(1).map(line => {
    const [sku, collection, name, detail, price] = line.split("\t");
    return { sku, collection, name, detail, priceCents: Number(price.replace(".", "")) };
  });
  const prices = new Map(items.map(item => [item.sku, item.priceCents]));
  const previous = new Map(Object.entries(source.priorCents));
  const keys = [...new Set([...previous.keys(), ...prices.keys()])].sort();
  const comparison = keys.map(sku => {
    const old = previous.get(sku), price = prices.get(sku);
    const delta = old === undefined || price === undefined ? "" : price - old;
    const status = old === undefined ? "added" : price === undefined ? "removed" : price === old ? "same" :
      price > old ? "up" : "down";
    return [sku, old ?? "", price ?? "", delta, status];
  });
  const positions = stock.map(([sku, onHand, held, incoming, floor, target]) => {
    const available = onHand - held;
    const projected = available + incoming;
    const gap = Math.max(0, -available);
    const reorder = projected <= floor ? target - projected : 0;
    const action = gap ? "shortage" : reorder ? "reorder" : "covered";
    return [sku, available, projected, gap, reorder, action];
  });
  let prior: number | undefined;
  const monthly = periods.map(month => {
    let count = 0, sales = 0, returns = 0;
    for (const [day, kind, sku, qty] of activity) {
      if (!day.startsWith(month)) continue;
      count++;
      const cents = prices.get(sku)! * qty;
      if (kind === "sale") sales += cents;
      else returns += cents;
    }
    const total = sales - returns;
    const change = prior === undefined ? "" : total - prior;
    prior = total;
    return [month, count, sales, returns, total, change, count ? "recorded" : "empty"];
  });

  // Route once per unambiguous ID, never dispatch. Hold every row of a conflicted ID.
  const queues = new Map([["shipping", "fulfillment"], ["receipt", "billing"], ["exchange", "returns"], ["availability", "stock"]]);
  const first = new Map<string, number>();
  const disputes = new Set<string>();
  for (const [i, event] of tickets.entries()) {
    const previous = first.get(event[0]);
    if (previous === undefined) first.set(event[0], i);
    else if (JSON.stringify(tickets[previous]) !== JSON.stringify(event)) disputes.add(event[0]);
  }
  const routes = tickets.map(([id, topic, urgent], i) => {
    const original = first.get(id)!;
    if (disputes.has(id)) return [i + 1, id, "conflict", "review", "", ""];
    if (i !== original) return [i + 1, id, "retry", "", "", original + 1];
    const queue = queues.get(topic);
    return [i + 1, id, queue ? "route" : "manual", queue ?? "review", urgent ? 30 : 240, ""];
  });
  return JSON.stringify({
    "catalog.json": JSON.stringify({ currency: source.currency, items }, null, 2) + "\n",
    "comparison.csv": csv([["sku", "prior_cents", "current_cents", "delta_cents", "status"], ...comparison]),
    "inventory.csv": csv([["sku", "available", "projected", "short_now", "reorder_units", "attention"], ...positions]),
    "monthly.csv": csv([["month", "lines", "sales_cents", "returns_cents", "net_cents", "change_cents", "activity"], ...monthly]),
    "routing.csv": csv([["event", "ticket", "decision", "queue", "review_minutes", "original_event"], ...routes]),
  });
}
