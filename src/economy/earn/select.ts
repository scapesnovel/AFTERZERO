/** Compare independent fixed-scope scenarios in spare time. No dispatch, storage or settlement. */
import { liquidity, type ParentBook } from "./cash.js";
import { register, type Assessment } from "./register.js";

export const MAX_BOX = 480;

type Candidate = Assessment & { minutes: number; delayMinutes: number; netIfPaidCents: number; ifFirstMinutes: number };
type Plan = { rows: Candidate[]; net: number; funded: number; used: number };

function eligible(row: Assessment): row is Candidate {
  return !row.reasons.length && row.minutes !== null && row.delayMinutes !== null &&
    row.ifFirstMinutes !== null && row.netIfPaidCents !== null && row.netIfPaidCents > 0;
}

function byRef(a: Assessment, b: Assessment) {
  return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
}

function compare(a: Plan, b: Plan) {
  return b.net - a.net || b.funded - a.funded || a.used - b.used;
}

// A fixed prefix leaves a single machine with all remaining tasks available at once.
// Any feasible subset can then run in earliest-deadline order (swap adjacent inversions).
// One best subset per exact finish time suffices: later tasks see only that time.
// With room for only `most` tasks one is kept per number of tasks as well. A fixed first task never comes with that.
function pack(sorted: Candidate[], limit: number, first?: Candidate, most = Infinity): Plan {
  const start = first?.minutes ?? 0;
  const width = limit + 1;
  const counted = most < Math.min(sorted.length, Math.floor(limit / Math.min(...sorted.map(r => r.minutes))));
  const step = counted ? width : 0, size = counted ? (most + 1) * width : width;
  const net = new Float64Array(size).fill(-1);
  const funded = new Float64Array(size);
  const take = new Uint8Array(sorted.length * size);
  net[start] = first?.netIfPaidCents ?? 0;
  if (first?.evidence === "funded") funded[start] = net[start];
  for (let i = 0; i < sorted.length; i++) {
    const job = sorted[i];
    if (job === first) continue;
    // Descend to prevent a request from funding the plan twice.
    const last = Math.min(limit, job.deadlineMinutes ?? limit);
    for (let layer = size - width; layer >= step; layer -= width) {
      for (let end = last; end >= start + job.minutes; end--) {
        const at = layer + end, prior = at - step - job.minutes;
        if (net[prior] < 0) continue;
        const total = net[prior] + job.netIfPaidCents;
        const secure = funded[prior] + (job.evidence === "funded" ? job.netIfPaidCents : 0);
        if (total > net[at] || (total === net[at] && secure > funded[at])) {
          net[at] = total;
          funded[at] = secure;
          take[i * size + at] = 1;
        }
      }
    }
  }
  let best = start;
  for (let end = start; end <= limit; end++) {
    for (let at = end; at < size; at += width) {
      if (net[at] > net[best] || (net[at] === net[best] && funded[at] > funded[best])) best = at;
    }
  }
  const rows: Candidate[] = [];
  let cursor = best;
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (take[i * size + cursor]) {
      rows.push(sorted[i]);
      cursor -= step + sorted[i].minutes;
    }
  }
  if (first) rows.push(first);
  return { rows: rows.reverse(), net: net[best], funded: funded[best], used: best % width };
}

function fastest(sorted: Candidate[], limit: number): Plan {
  // With strictly positive durations, only the first task can attain the global
  // minimum receipt time. Try every tied first instead of greedily breaking ties.
  const time = Math.min(...sorted.map(r => r.ifFirstMinutes));
  const tied = sorted.filter(r => r.ifFirstMinutes === time);
  const funded = tied.filter(r => r.evidence === "funded");
  const options = (funded.length ? funded : tied).sort(byRef);
  let best = pack(sorted, limit, options[0]);
  for (const first of options.slice(1)) {
    const alternate = pack(sorted, limit, first);
    if (compare(alternate, best) < 0) best = alternate;
  }
  return best;
}

function timeline(plan: Plan, limit: number) {
  let elapsed = 0;
  const rows = plan.rows.map(row => {
    const start = elapsed;
    elapsed += row.minutes;
    return { ref: row.ref, skill: row.skill, evidence: row.evidence, startMinute: start, finishMinute: elapsed,
      receiptMinuteIfPaid: elapsed + row.delayMinutes, netIfPaidCents: row.netIfPaidCents };
  });
  const first = rows.length ? Math.min(...rows.map(r => r.receiptMinuteIfPaid)) : null;
  const firstNet = rows.filter(r => r.receiptMinuteIfPaid === first).reduce((sum, r) => sum + r.netIfPaidCents, 0);
  if (elapsed !== plan.used || elapsed > limit || new Set(rows.map(r => r.ref)).size !== rows.length ||
      rows.some((r, i) => r.finishMinute > (plan.rows[i].deadlineMinutes ?? limit)) ||
      rows.reduce((sum, r) => sum + r.netIfPaidCents, 0) !== plan.net) throw new Error("Inconsistent comparison.");
  return { rows, usedMinutes: elapsed, spareMinutes: limit - elapsed, firstReceiptMinuteIfPaid: first,
    firstNetIfPaidCents: first === null ? null : firstNet, totalNetIfPaidCents: plan.net,
    fundedNetIfPaidCents: plan.funded };
}

function gaps(entries: Assessment[]) {
  const bySkill = new Map<string, { skill: string; refs: string[]; withTerms: number }>();
  for (const row of entries) {
    if (row.exercise || row.excluded) continue;
    const group = bySkill.get(row.skill) ?? { skill: row.skill, refs: [], withTerms: 0 };
    group.refs.push(row.ref);
    if (!row.reasons.includes("need_terms") && !row.reasons.some(code =>
      code === "future" || code === "stale" || code === "need_observation")) group.withTerms++;
    bySkill.set(row.skill, group);
  }
  return [...bySkill.values()].sort((a, b) => b.withTerms - a.withTerms || b.refs.length - a.refs.length ||
    (a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0));
}

/** `most`: how many requests the plan may hold at all. */
export function compareWork(csv: string, minutes: number, book: ParentBook, most = MAX_BOX) {
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > MAX_BOX) throw new Error("Invalid spare minutes.");
  if (!Number.isSafeInteger(most) || most < 1) throw new Error("Invalid number of places.");
  const cash = liquidity(book);
  const { entries, ...input } = register(csv, book.asOfMs);
  const sorted = entries.filter(eligible).filter(row => row.minutes <= minutes).sort((a, b) =>
    (a.deadlineMinutes ?? Infinity) - (b.deadlineMinutes ?? Infinity) || a.ifFirstMinutes - b.ifFirstMinutes || byRef(a, b));
  const maximum = pack(sorted, minutes, undefined, most);
  const quick = cash.priority === "first_payment" && sorted.length ? fastest(sorted, minutes) : maximum;
  // Few places are for what pays most, also when cash is short.
  const plan = quick.rows.length > most ? maximum : quick;
  const selected = new Set(plan.rows.map(r => r.ref));
  const counts = { selected: 0, deferred: 0, blocked: 0, excluded: 0 };
  const registerRows = entries.map(row => {
    const status = row.excluded ? "excluded" : !eligible(row) ? "blocked" : selected.has(row.ref) ? "selected" : "deferred";
    counts[status]++;
    const deferral = status !== "deferred" ? null : row.minutes! > minutes ? "larger_time_box" : "competing_schedule";
    const next = status === "excluded" ? "Do not pursue." : status === "blocked" ? row.nextChecks[0] :
      deferral === "larger_time_box" ? "Recheck with more spare time or smaller agreed scope." :
      deferral ? "Recheck in the next free window before the cutoff." :
      "Operator review only. Recheck rights, scope, funding, availability and verification before any decision.";
    return { ...row, status, deferral, next };
  });
  return {
    kind: "offline-earning-comparison" as const, version: 1, cash, minutes, input, counts,
    limits: "Conditional USD cents if all selected requests pay. Not earnings, approval or a work queue. Protect commitments first.",
    plan: timeline(plan, minutes), maximumNetAlternative: timeline(maximum, minutes),
    netTradeoffCents: maximum.net - plan.net, skillGaps: gaps(entries), register: registerRows,
  };
}
