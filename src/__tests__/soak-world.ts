/** AP1f.6a: a seeded world for the automatic payment service. The real protected store and releaser, a
 * separate agent database and the lifelike pretend node share one simulated clock; bills arrive over several
 * simulated days, troubles are seeded, and every tick is checked against this file's OWN books (the bills it
 * queued, the owner's answers and what reached the pretend node), never against the service's own totals.
 * Used by automatic-soak.test.ts (seeds 1 to 6, defaults) and scripts/debug/ap1f-soak.ts (any seeds, any
 * length). Disposable keys, pretend money, loopback node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { decodeFunctionData, erc20Abi, getAddress, keccak256, parseTransaction, toHex, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as autoPolicy from "../own-wallet/auto-policy.js";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import * as autoStore from "../own-wallet/auto-store.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { parsePayment, proposePayment, readPayment, voidOpenPayments } from "../own-wallet/payments.js";
import { rejectPayment } from "../own-wallet/release.js";
import { readOwnWallet, recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI, authorizePayment, sendPayment } from "../own-wallet/send.js";
import { syncWallet } from "../own-wallet/sync.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { startLifelikeNode, type LifelikeNode } from "./lifelike-node.js";
import { say } from "./base-node.js";
import { payer } from "./payment-node.js";

/** The kinds of trouble a seed may bring; the defaults bring all of them. */
export const TROUBLES = ["node", "service", "agent", "owner"] as const;
export type Trouble = typeof TROUBLES[number];
export interface SoakOptions {
  readonly seed: number;
  /** Simulated days with bills arriving, before the calm stretch. */
  readonly days?: number;
  /** Simulated time between two service ticks (the real service ticks every minute; below five minutes is no clock gap). */
  readonly tickMs?: number;
  readonly billsPerDay?: number;
  /** Whether the service goes down while it has nothing to do (default). Off: it ticks through every quiet hour. */
  readonly rests?: boolean;
  readonly troubles?: readonly Trouble[];
  /** One line per notable event, for the workbench script. */
  readonly log?: (line: string) => void;
}
export interface SoakResult {
  readonly seed: number;
  readonly violations: string[];
  readonly counts: Record<string, number>;
}
type Boundary = NonNullable<ConstructorParameters<typeof AutomaticReleaser>[4]> extends (b: infer B) => void ? B : never;
const BOUNDARIES: readonly Boundary[] = ["reserved", "before_signing", "after_signature", "protected_commit", "private_projection",
  "shared_projection", "before_broadcast", "after_broadcast"];
const MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
/** Read with a fallback, so that the same soak also loads on code from before AP1f.4 (the bite proof). */
const STALL_MS = (autoPolicy as Partial<typeof autoPolicy>).STALL_MS ?? 1_800_000;
/** Blocks are 200 ms apart, as on Base and in the pretend node. */
const BLOCK_MS = 200;
const ATTEMPT_LIMIT = 4;
const FEE_BUDGET = FEE_LIMIT_WEI * BigInt(ATTEMPT_LIMIT);
const TRUSTED_JOB = "trusted-job", ORDINARY_JOB = "ops";
const transferAbi = erc20Abi;

interface Bill {
  readonly ref: string; readonly facts: CanonicalObligation; readonly queuedMs: number;
  /** The owner's accepted answers for exactly this bill. */
  readonly approved: Set<string>; paidNow?: boolean; cancelledMs?: number; trustedAtSigning?: boolean;
  /** Causes this world created that may make the bill wait for the owner. */
  causes: Set<string>;
}
interface Send {
  readonly hash: Hex; readonly raw: Hex; readonly nonce: number; readonly to: Address; readonly cents: number;
  readonly manual: boolean; readonly firstMs: number; readonly trusted: boolean; readonly fee: bigint; readonly bill?: Bill;
}
class Kill extends Error {}
/** A byte-for-byte copy of a folder with every mode kept, as the files stand after a kill. */
function copyTree(from: string, to: string): void {
  const stat = fs.lstatSync(from);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { mode: 0o700 });
    for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
  } else fs.copyFileSync(from, to);
  fs.chmodSync(to, stat.mode & 0o7777);
}
/** What one service tick meant for a lasting condition: it held, it ended, or, with one failed read, either of two. */
type TickKind = "bad" | "bad-or-nothing" | "bad-or-clean" | "nothing" | "nothing-or-clean" | "clean";
/** The fewest and the most notices (one per stretch of half an hour) those ticks may have given. */
function noticeBounds(ticks: readonly { at: number; kind: TickKind }[], slack = 0): { fewest: number; most: number } {
  let fewest = 0, most = 0, certain: number | undefined, first: number | undefined, counted = false, given = false;
  for (const { at, kind } of ticks) {
    if (kind === "clean") { certain = first = undefined; counted = given = false; continue; }
    // Fewest: every doubtful tick ended the stretch, and stretches with only such ticks between them were one.
    if (kind.endsWith("clean")) certain = undefined;
    if (kind === "bad") { certain ??= at; if (!counted && at - certain >= STALL_MS) { fewest++; counted = true; } }
    // Most: a doubtful tick ended the stretch only once it had given its notice.
    if (kind.endsWith("clean") && given) { first = undefined; given = false; continue; }
    if (kind.startsWith("bad")) { first ??= at; if (!given && at - first >= STALL_MS - slack) { most++; given = true; } }
  }
  return { fewest, most };
}
/** A deterministic generator of its own, apart from the node's. */
function generator(seed: number): () => number {
  let a = (seed * 2_654_435_761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0; let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export async function runSoak(options: SoakOptions): Promise<SoakResult> {
  const world = new World(options);
  try { await world.setup(); await world.run(); }
  finally { await world.dispose(); }
  return { seed: options.seed, violations: world.violations, counts: world.counts };
}

class World {
  readonly seed: number; readonly days: number; readonly tickMs: number; readonly billsPerDay: number;
  readonly troubles: Set<Trouble>; readonly log: (line: string) => void;
  readonly random: () => number;
  readonly violations: string[] = [];
  readonly counts: Record<string, number> = {};
  clock = Date.UTC(2027, 0, 4, 6); mono = 1_000_000;
  readonly #original = { now: Date.now, perf: performance.now.bind(performance), home: process.env.HOME };
  root = ""; protectedRoot = ""; witness = ""; agentFile = "";
  modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
  node!: LifelikeNode; account!: PrivateKeyAccount; state!: AutomatonDatabase;
  store?: AutomaticStore; releaser?: AutomaticReleaser;
  readonly bills = new Map<string, Bill>(); readonly byPayee = new Map<string, Bill>();
  readonly sends = new Map<Hex, Send>();
  billCount = 0;
  /** The owner's stop is requested and not yet answered by her enable. */
  ownerStopped = false; trusted = true; trustChange?: boolean; trustBackAt = 0;
  downUntil = 0; restartAfterEnable = false; stopAfterKill = false;
  killAt?: Boundary; killed = false; snapshot?: string; killCycle = 0;
  manualNow = false; readonly hand: number[] = []; handSigned = 0; handNext = 0; handDue = false;
  checkpoint?: string; readonly forged = new Set<number>(); forgeSigning?: number; closeSigning?: number; readonly plainInterrupted = new Set<Bill>();
  readonly clearedByOwner = new Map<string, number>();
  lagBlocks = 4_500; mineChance = 0.5;
  balanceOff = false; balanceUntil = 0; readFailures = 0; noticesSeen = 0; askedAt = 0; failedRead = false;
  /** Every service tick: whether the node was gone (it fails for sure) or one read failed (it may fail). */
  readonly nodeTicks: { at: number; gone: boolean; maybe: boolean; balance: boolean }[] = [];
  /** The node gone now, and every outage with the times the service ticked during it. */
  outage?: { start: number; end: number; ticks: number[] };
  readonly outages: { start: number; end: number; ticks: number[] }[] = [];
  ownerNext = 0; enableAt = 0; refusedAnswers = 0; nextArrival = 0; sleeping = false; wakeAt = 0; rests: boolean;
  readonly answering = new Set<Bill>();
  readonly queued: { name: string; bill: Bill; answer: autoStore.OwnerAnswer; hold: string | null }[] = [];
  readonly direct: { bill: Bill; answer: autoStore.OwnerAnswer; hold: string | null }[] = [];
  readonly reported = new Set<string>();
  constructor(options: SoakOptions) {
    this.seed = options.seed; this.days = options.days ?? 2; this.tickMs = options.tickMs ?? 280_000;
    this.billsPerDay = options.billsPerDay ?? 6; this.troubles = new Set(options.troubles ?? TROUBLES);
    this.log = options.log ?? (() => {}); this.random = generator(options.seed); this.rests = options.rests ?? true;
  }
  count(name: string, by = 1): void { this.counts[name] = (this.counts[name] ?? 0) + by; }
  violation(text: string): void {
    if (this.reported.has(text)) return;
    this.reported.add(text);
    this.count("violations");
    if (this.violations.length < 40) this.violations.push(`${this.at()} ${text}`);
    this.log(`VIOLATION ${text}`);
  }
  at(): string { return new Date(this.clock).toISOString().slice(5, 16); }
  chance(p: number): boolean { return this.random() < p; }
  between(low: number, high: number): number { return low + Math.floor(this.random() * (high - low + 1)); }

  async setup(): Promise<void> {
    Date.now = () => this.clock;
    performance.now = () => this.mono;
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), `soak-${this.seed}-`));
    const home = path.join(this.root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); process.env.HOME = home;
    this.protectedRoot = path.join(this.root, "protected"); this.witness = path.join(this.root, "independent-witness");
    this.agentFile = path.join(home, ".afterzero", "state.db");
    this.state = createDatabase(this.agentFile);
    this.account = privateKeyToAccount(generatePrivateKey());
    const wallet = { address: this.account.address, createdMs: this.clock - 1_000, testedMs: this.clock };
    recordOwnWallet(this.state.raw, wallet);
    const store = new AutomaticStore(this.protectedRoot, this.witness, { modelUid: this.modelUid,
      initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
    this.node = await startLifelikeNode({ seed: this.seed, finalLag: this.lagBlocks });
    this.node.headMs = this.second(); this.node.final = this.node.head - this.lagBlocks;
    this.node.payments.push({ from: payer, to: this.account.address, units: 2_000_000_000n, block: 20_000 });
    const lifelike = this.node.fault;
    this.node.fault = (q, reply, request) => {
      if (this.outage) return say(reply, q, { error: { code: -32000, message: "down" } }, 503); // The node is gone.
      if (q.method === "eth_sendRawTransaction") this.observe(q.params[0] as Hex);
      else if (this.balanceOff && q.method === "eth_call" && (q.params[0] as { data?: string } | undefined)?.data?.startsWith("0x70a08231")) {
        return say(reply, q, { result: `0x${(1_234_000_000n).toString(16).padStart(64, "0")}` }); // A balance the transfers do not explain.
      }
      else if (this.node.life.faults && this.readFailures && this.chance(this.readFailures)) {
        this.count("read-failures"); this.failedRead = true; return say(reply, q, { error: { code: -32000, message: "header not found" } });
      }
      return lifelike?.(q, reply, request) ?? false;
    };
    if (this.troubles.has("node")) {
      this.node.life.loseRequests = 0.15; this.node.life.loseReplies = 0.1; this.readFailures = 0.004; this.mineChance = 0.35;
    }
    store.configure(AUTOMATIC_LIMITS, FEE_BUDGET.toString(), ATTEMPT_LIMIT);
    store.trust(TRUSTED_JOB, true); store.enable(); store.close();
    this.start();
  }
  second(): number { return Math.floor(this.clock / 1_000) * 1_000; }
  async dispose(): Promise<void> {
    for (const close of [() => this.releaser?.close(), () => this.store?.close(), () => this.state?.close()]) {
      try { close(); } catch { /* Disposal only. */ }
    }
    await this.node?.stop();
    Date.now = this.#original.now; performance.now = this.#original.perf;
    if (this.#original.home === undefined) delete process.env.HOME; else process.env.HOME = this.#original.home;
    fs.rmSync(this.root, { recursive: true, force: true });
  }

  /** The service process starts, as `run` does: the store with witness repair, then the releaser. */
  start(): boolean {
    try {
      this.store = new AutomaticStore(this.protectedRoot, this.witness, { modelUid: this.modelUid, repairWitness: true });
      this.state.raw.pragma("busy_timeout = 20");
      const client = connectNode(new URL(this.node.url));
      // Observation only: the client's own errors are logged for the workbench script; nothing is changed.
      const observed = { call: async (method: string, ...params: unknown[]) => {
        try { return await client.call(method, ...params); }
        catch (error) { if (!this.outage) this.log(`node error ${method} ${JSON.stringify(params).slice(0, 80)}: ${(error as Error).message}`); throw error; }
      } };
      this.releaser = new AutomaticReleaser(this.store, this.state.raw, this.account, observed, boundary => this.boundary(boundary));
      return true;
    } catch (error) {
      this.violation(`the service could not start: ${(error as Error).message}`);
      this.store?.close(); this.store = undefined; this.releaser = undefined;
      return false;
    }
  }
  /** The service process ends cleanly (after the owner's stop). */
  exit(): void {
    this.releaser?.close(); this.store?.close(); this.releaser = undefined; this.store = undefined;
  }
  boundary(boundary: Boundary): void {
    this.count(`boundary:${boundary}`);
    if (boundary === "after_signature") {
      // The trust that held when the payment was signed (it cannot change while the service runs) decides its cap and
      // whether a withdrawn trust must stop its re-sends.
      const signed = this.store?.releases().find(each => each.state === "signing");
      const bill = signed ? this.byPayee.get(signed.obligation.to) : undefined;
      if (bill) bill.trustedAtSigning = this.trusted;
    }
    if (this.killAt !== boundary) return;
    this.killAt = undefined; this.count(`kill:${boundary}`); this.log(`killed at ${boundary}`);
    const signing = boundary === "after_signature" ? this.store?.releases().find(each => each.state === "signing") : undefined;
    // F13: in every second seed the owner sees the service gone and stops it before anything could settle that signing.
    if (signing && this.troubles.has("owner") && this.seed % 2 === 0) this.stopAfterKill = true;
    if (signing && this.troubles.has("agent")) {
      // In turn by seed: left alone (the restart settles it and pays without the owner), closed, or forged.
      const how = this.seed % 3;
      if (how === 1) this.closeSigning = signing.id; // The recovered bill then waits for the owner while others go on.
      else if (how === 2) this.forgeSigning = signing.id;
      else { const bill = this.byPayee.get(signing.obligation.to); if (bill) { this.plainInterrupted.add(bill); this.count("plain-interrupted"); } }
    }
    this.kill();
    throw new Kill(`killed at ${boundary}`);
  }
  /** A hard kill: the files exactly as they are now, the old lock files included, come back after the process is gone. */
  kill(): void {
    this.count("kills");
    const copy = path.join(this.root, `kill-${this.counts.kills}`);
    fs.mkdirSync(copy, { mode: 0o700 });
    copyTree(this.protectedRoot, path.join(copy, "protected"));
    for (const file of [this.witness, `${this.witness}.writer-lock`, `${this.witness}.writer-lock.db`, this.agentFile, `${this.agentFile}-wal`, `${this.agentFile}-shm`]) {
      if (fs.existsSync(file)) copyTree(file, path.join(copy, path.basename(file)));
    }
    this.snapshot = copy; this.killed = true;
  }
  /** After a kill: everything the dead process held is gone, its files are put back as the kill left them. */
  afterKill(): void {
    const copy = this.snapshot!;
    for (const close of [() => this.releaser?.close(), () => this.store?.close(), () => this.state.close()]) {
      try { close(); } catch { /* A dead process closes nothing; the kernel drops its locks. */ }
    }
    this.releaser = undefined; this.store = undefined;
    fs.rmSync(this.protectedRoot, { recursive: true, force: true });
    copyTree(path.join(copy, "protected"), this.protectedRoot);
    for (const file of [this.witness, `${this.witness}.writer-lock`, `${this.witness}.writer-lock.db`, this.agentFile, `${this.agentFile}-wal`, `${this.agentFile}-shm`]) {
      const saved = path.join(copy, path.basename(file));
      fs.rmSync(file, { force: true });
      if (fs.existsSync(saved)) copyTree(saved, file);
    }
    fs.rmSync(copy, { recursive: true, force: true });
    if (this.chance(0.3)) {
      // The kill fell between a protected commit and its witness write: the witness is one generation behind.
      const head = JSON.parse(fs.readFileSync(this.witness, "utf8")) as { generation: number };
      fs.writeFileSync(this.witness, JSON.stringify({ ...head, generation: head.generation - 1 }));
      this.count("witness-behind");
    }
    this.state = createDatabase(this.agentFile);
    if (this.forgeSigning !== undefined) this.forgeSigned(this.forgeSigning);
    if (this.closeSigning !== undefined) {
      const row = this.state.raw.prepare<[string], { id: number; recipient: string }>("SELECT id, recipient FROM wallet_payments WHERE reason LIKE ? AND signed_ms IS NULL AND outcome IS NULL")
        .get(`Automatic canonical obligation %:${this.closeSigning}`);
      if (row) {
        rejectPayment(this.state.raw, row.id); this.byPayee.get(getAddress(row.recipient))?.causes.add("closed");
        this.count("mirrors-closed-at-kill"); this.log(`agent closed the mirror row of interrupted payment ${this.closeSigning}`);
        // A small bill arrives meanwhile and goes ahead while the recovered one waits for the owner (F11's path).
        const next = this.newBill(); this.queue(next); this.count("bills");
      }
    }
    this.forgeSigning = undefined; this.closeSigning = undefined;
    this.killed = false; this.snapshot = undefined;
  }

  /** The agent forges signed bytes into the mirror row of a payment whose signing was interrupted (its own file, its
   * own triggers taken off and put back). Recovery must go by protected evidence alone; the bill then waits for the owner. */
  forgeSigned(releaseId: number): void {
    const db = this.state.raw;
    const row = db.prepare<[string], { id: number }>("SELECT id FROM wallet_payments WHERE reason LIKE ? AND signed_ms IS NULL AND outcome IS NULL")
      .get(`Automatic canonical obligation %:${releaseId}`);
    if (!row) return;
    const triggers = db.prepare<[], { name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='wallet_payments'").all();
    db.transaction(() => {
      for (const each of triggers) db.exec(`DROP TRIGGER "${each.name}"`);
      db.prepare("UPDATE wallet_payments SET nonce=?, tx_hash=?, raw=?, signed_ms=? WHERE id=?").run(999, `0x${"ab".repeat(32)}`, "0x02ab", this.clock, row.id);
      for (const each of triggers) db.exec(each.sql);
    })();
    this.forged.add(releaseId); this.count("forged-signed-rows"); this.log(`agent forged signed bytes for automatic payment ${releaseId}`);
  }
  /** What reached the pretend node, recorded before the node answers. */
  observe(raw: Hex): void {
    this.count("sends");
    this.answered(); // An answer applied earlier in this tick counts from the moment it was applied.
    const hash = keccak256(raw);
    let send = this.sends.get(hash);
    if (!send) {
      const tx = parseTransaction(raw);
      const { args } = decodeFunctionData({ abi: transferAbi, data: tx.data! });
      const [to, units] = args as readonly [Address, bigint];
      const bill = this.byPayee.get(getAddress(to));
      send = { hash, raw, nonce: tx.nonce!, to: getAddress(to), cents: Number(units / 10_000n), manual: this.manualNow, firstMs: this.clock,
        trusted: bill?.trustedAtSigning ?? this.trusted, fee: tx.gas! * tx.maxFeePerGas!, bill };
      this.sends.set(hash, send);
      this.checkFirstSend(send);
    }
    if (send.manual) return; // Her own payment by hand may leave during her stop, and for a bill she cancelled because of it.
    if (this.ownerStopped) this.violation(`a payment left after the owner's stop (${send.bill?.ref ?? send.to})`);
    if (send.bill?.cancelledMs !== undefined) this.violation(`a payment left for cancelled bill ${send.bill.ref}`);
    if (!send.manual && send.trusted && !this.trusted) this.violation(`a trusted payment left after the trust was withdrawn (${send.bill?.ref})`);
  }
  /** Checks 3 to 5 for a payment that reaches the node for the first time. */
  checkFirstSend(send: Send): void {
    const bill = send.bill;
    if (!bill) return this.violation(`a payment to ${send.to}, which no bill names`);
    if (send.cents !== bill.facts.amountCents) this.violation(`bill ${bill.ref} sent for ${send.cents} cents instead of ${bill.facts.amountCents}`);
    if (send.manual) return;
    const twin = [...this.sends.values()].filter(each => each.bill === bill && each.hash !== send.hash && !each.manual);
    if (twin.length) this.violation(`bill ${bill.ref} signed twice`);
    if (bill.approved.has("above-payment-limit")) return;
    if (send.cents > AUTOMATIC_LIMITS.paymentCents) this.violation(`bill ${bill.ref} above $50 without the owner's approval`);
    const window = [...this.sends.values()].filter(each => !each.manual && each.firstMs > send.firstMs - DAY);
    const total = window.reduce((sum, each) => sum + each.cents, 0);
    const cap = send.trusted && bill.facts.job === TRUSTED_JOB ? AUTOMATIC_LIMITS.trustedCents : AUTOMATIC_LIMITS.ordinaryCents;
    if (!bill.paidNow && total > cap) this.violation(`bill ${bill.ref}: ${total} cents automatic in 24 hours, above ${cap}`);
    if (window.length > ATTEMPT_LIMIT) this.violation(`${window.length} automatic payments in 24 hours, above the attempt budget`);
    if (window.reduce((sum, each) => sum + each.fee, 0n) > FEE_BUDGET) this.violation("the fee budget was exceeded in 24 hours");
  }

  /** Time passes: the chain grows five blocks a second, maybe mines, and finality trails by the current lag. */
  advance(ms: number): void {
    // Whole seconds only: five blocks a second with fixed block times, as on a real chain (two readings of one
    // transfer must agree to the second).
    ms = Math.max(1_000, Math.round(ms / 1_000) * 1_000);
    this.clock += ms; this.mono += ms;
    const blocks = Math.round(ms / BLOCK_MS);
    this.node.head += blocks; this.node.headMs = this.second();
    if (this.chance(this.mineChance)) void this.node.mine(this.node.head, true);
    this.node.final = Math.max(this.node.final, this.node.head - this.lagBlocks);
  }
  payee(n: number): Address { return getAddress(`0x${keccak256(toHex(`soak payee ${this.seed} ${n}`)).slice(26)}`); }
  amount(): number {
    const roll = this.random();
    if (roll < 0.3) return this.between(100, 500); // Small ones: four payments a day use up the attempt budget first.
    if (roll < 0.75) return this.between(501, 2_500);
    if (roll < 0.9) return this.between(2_501, 5_000);
    return this.between(5_001, 9_000);
  }
  newBill(): Bill {
    const n = ++this.billCount, ref = `bill-${n}`;
    const facts: CanonicalObligation = { source: "soak", externalRef: ref, groupRef: ref, job: this.chance(0.3) ? TRUSTED_JOB : ORDINARY_JOB,
      to: this.payee(n), amountCents: this.amount(), category: "infrastructure", purpose: "service" };
    const bill: Bill = { ref, facts, queuedMs: this.clock, causes: new Set(), approved: new Set() };
    this.bills.set(ref, bill); this.byPayee.set(facts.to, bill);
    return bill;
  }
  queue(bill: Bill): void { autoStore.submitObligation(this.protectedRoot, bill.facts); this.count("queued"); }
  /** New bills at seeded times: ordinary and trusted, some above $50, some queued twice, some two in the same millisecond. */
  arrivals(): void {
    while (this.nextArrival <= this.clock) { this.arrive(); this.nextArrival += this.gap(); }
  }
  /** Between half and one and a half of the mean gap: every seed gets about the same number of bills. */
  gap(): number { return Math.round((0.5 + this.random()) * DAY / this.billsPerDay); }
  arrive(): void {
    const bill = this.newBill(); this.queue(bill); this.count("bills");
    if (this.chance(0.15)) { this.queue(bill); this.count("queued-twice"); }
    if (this.chance(0.15)) { const other = this.newBill(); this.queue(other); this.count("bills"); this.count("same-millisecond"); }
    this.log(`bill ${bill.ref} ${bill.facts.amountCents} ${bill.facts.job}`);
  }

  async run(): Promise<void> {
    const end = this.clock + this.days * DAY;
    this.nextArrival = this.clock + this.gap();
    while (this.clock < end) {
      // Nothing the service can do for a while: it is down (stopped, as a timer-started service would be) until
      // the next bill, the next owner look or the time room may open in the day's total. Ticking idly would only
      // cost time; every restart goes through the clock gap and its resume on the node's final block.
      if (this.sleeping) {
        const wake = Math.min(this.nextArrival, end, this.wakeAt);
        if (wake - this.tickMs > this.clock) this.advance(wake - this.tickMs - this.clock);
        this.sleeping = false;
      }
      await this.step(true);
    }
    await this.calm();
  }
  /** Whether the service may go down after this tick, and until when at the latest. */
  mayRest(): number | undefined {
    if (!this.store || this.ownerStopped || this.queued.length || this.direct.length || this.answering.size) return undefined;
    const finalNonce = this.node.mined.filter(each => each.block <= this.node.final).length;
    if ([...this.sends.values()].some(each => each.nonce >= finalNonce)) return undefined;
    const shown = this.store.bills().filter(each => each.state !== "confirmed" && each.state !== "cancelled" && each.state !== "failed");
    if (shown.some(each => !each.waitsForOwner && each.hold !== "daily-total" && each.hold !== "fee-budget")) return undefined;
    let wake = Infinity;
    if (shown.some(each => each.waitsForOwner)) wake = this.ownerNext;
    if (shown.some(each => !each.waitsForOwner)) {
      const room = [...this.sends.values()].filter(each => !each.manual).map(each => each.firstMs + DAY + HOUR).filter(at => at > this.clock);
      wake = Math.min(wake, room.length ? Math.min(...room) : this.clock);
    }
    return wake;
  }
  async step(busy: boolean): Promise<void> {
    this.advance(this.tickMs);
    if (busy) this.arrivals();
    this.owner(busy);
    if (busy) await this.trouble();
    if (this.handSigned && this.clock >= this.handNext) { this.handNext = this.clock + 20 * MINUTE; await this.handFollowUp(); }
    if (!this.store && !this.ownerStopped && this.clock >= this.downUntil) this.start();
    if (this.store) await this.tick();
    this.check();
    const wake = this.rests ? this.mayRest() : undefined;
    if (wake !== undefined && wake > this.clock + 2 * this.tickMs) { this.count("rests"); this.exit(); this.sleeping = true; this.wakeAt = wake; }
  }
  async tick(): Promise<void> {
    this.outage?.ticks.push(this.clock); this.askedAt = this.node.asked.length; this.failedRead = false;
    const gone = this.outage !== undefined, balance = this.balanceOff;
    let holder: Database.Database | undefined;
    if (this.troubles.has("agent") && this.node.life.faults && this.chance(0.04)) {
      holder = new Database(this.agentFile, { timeout: 0 }); holder.exec("BEGIN IMMEDIATE"); this.count("agent-busy");
    }
    try { await this.releaser!.runOnce(); }
    catch (error) {
      if (!(error instanceof Kill)) this.violation(`the service tick threw: ${(error as Error).message}`);
    }
    finally { holder?.exec("ROLLBACK"); holder?.close(); }
    this.count("ticks");
    this.nodeTicks.push({ at: this.clock, gone, maybe: this.failedRead, balance });
    this.answered();
    if (this.store) {
      const notices = this.store.serviceNotices();
      for (const notice of notices.slice(this.noticesSeen)) this.log(`notice ${notice.state} asked ${this.node.asked.slice(this.askedAt).map(q => q.method.replace("eth_", "")).join(",")}`);
      this.noticesSeen = notices.length;
    }
    if (this.killed) {
      this.afterKill(); this.downUntil = this.clock + this.downtime(); this.noticesSeen = 0;
      if (this.stopAfterKill) { this.stopAfterKill = false; this.count("stops-while-signing"); this.ownerStop(this.between(10, 90) * MINUTE); }
      return;
    }
    if (this.store?.policy().ownerStop) this.exit();
  }
  downtime(): number {
    if (!this.troubles.has("service") || !this.chance(0.12)) return this.between(1, 3) * MINUTE;
    this.count("down-for-hours"); return this.between(1, 6) * HOUR;
  }

  /** The owner's status view: the running service's store, or her own opening while it is down. */
  ownerView<T>(read: (store: AutomaticStore) => T): T | undefined {
    if (this.store) return read(this.store);
    let store: AutomaticStore | undefined;
    try { store = new AutomaticStore(this.protectedRoot, this.witness, { modelUid: this.modelUid, repairWitness: true }); return read(store); }
    catch (error) { this.violation(`the owner's command on the protected store was refused: ${(error as Error).message}`); return undefined; }
    finally { store?.close(); }
  }
  /** The owner's side: answers to bills waiting for her, pay-now now and then. */
  owner(busy: boolean): void {
    if (this.ownerStopped) { if (!this.store && this.clock >= this.enableAt) this.ownerEnable(); return; }
    if (!busy && !this.trusted && this.store) { this.trustChange = true; this.ownerStop(MINUTE); return; }
    if (this.clock < this.ownerNext) return;
    this.ownerNext = this.clock + (busy ? this.between(10, 120) : 10) * MINUTE;
    const bills = this.ownerView(store => store.bills()) ?? [];
    for (const shown of bills) {
      const bill = this.byPayee.get(shown.to);
      if (!bill || this.answering.has(bill) || shown.state !== "waiting" && shown.state !== "held" && shown.state !== "reserved") continue;
      let answer: autoStore.OwnerAnswer | undefined;
      const exact = { id: shown.id, recipient: shown.to, amountCents: shown.amountCents };
      if (shown.waitsForOwner) {
        const keep = shown.hold === "above-payment-limit" ? (!busy || this.chance(0.75))
          : shown.hold === "possible-duplicate" ? !bill.causes.has("hand") : shown.hold === "records-closed";
        answer = keep ? { kind: "approve", ...exact } : { kind: "cancel", id: shown.id };
      } else if (shown.hold === "daily-total" && busy && this.chance(0.05) && typeof (AutomaticStore.prototype as Partial<AutomaticStore>).payNow === "function") {
        answer = { kind: "pay-now", ...exact };
      }
      if (answer) this.answer(bill, answer, shown.hold);
    }
  }
  /** One owner answer: queued while the service runs (AP1f.5), applied at once while it is down. Code before
   * AP1f.5 has no queue: there the owner stops the service, answers and enables it again (F9). */
  answer(bill: Bill, answer: autoStore.OwnerAnswer, hold: string | null): void {
    this.answering.add(bill); this.count(`answer:${answer.kind}`);
    this.log(`owner ${answer.kind} ${bill.ref} (${hold})`);
    const submit = (autoStore as Partial<typeof autoStore>).submitOwnerAnswer;
    if (this.store && submit) { this.queued.push({ name: submit(this.protectedRoot, answer), bill, answer, hold }); return; }
    if (this.store) { this.direct.push({ bill, answer, hold }); this.ownerStop(this.between(1, 3) * MINUTE); return; }
    this.apply(bill, answer, hold);
  }
  apply(bill: Bill, answer: autoStore.OwnerAnswer, hold: string | null): void {
    const done = this.ownerView(store => {
      try {
        if (answer.kind === "cancel") store.cancel(answer.id);
        else if (answer.kind === "approve") store.approve(answer.id, answer.recipient, answer.amountCents);
        else store.payNow(answer.id, answer.recipient, answer.amountCents);
        return true;
      } catch { return false; }
    });
    this.settleAnswer(bill, answer, hold, done === true);
  }
  settleAnswer(bill: Bill, answer: autoStore.OwnerAnswer, hold: string | null, accepted: boolean): void {
    this.answering.delete(bill);
    if (!accepted) { this.count("answers-refused"); this.log(`owner answer refused: ${answer.kind} ${bill.ref}`); return; }
    if (answer.kind === "cancel") bill.cancelledMs = this.clock;
    else if (answer.kind === "pay-now") bill.paidNow = true;
    else if (hold) bill.approved.add(hold);
  }
  /** Queued answers the service has taken: moved to applied/ or refused/ by its tick. */
  answered(): void {
    for (const each of this.queued.splice(0)) {
      const folder = path.join(this.protectedRoot, "owner-answers");
      if (fs.existsSync(path.join(folder, "applied", each.name))) this.settleAnswer(each.bill, each.answer, each.hold, true);
      else if (fs.existsSync(path.join(folder, "refused", each.name))) { this.refusedAnswers++; this.settleAnswer(each.bill, each.answer, each.hold, false); }
      else this.queued.push(each);
    }
  }
  /** The owner's stop: the running service notices it and ends; she enables it again after a while. */
  ownerStop(forMs: number): void {
    autoStore.requestAutomaticStop(this.protectedRoot);
    this.ownerStopped = true; this.enableAt = this.clock + forMs; this.count("owner-stops");
    this.log("owner stop");
  }
  ownerEnable(): void {
    for (const each of this.direct.splice(0)) this.apply(each.bill, each.answer, each.hold);
    const trust = this.trustChange; this.trustChange = undefined;
    if (trust !== undefined && this.ownerView(store => { store.trust(TRUSTED_JOB, trust); return true; })) {
      this.trusted = trust; this.log(trust ? "owner trusts the job again" : "owner withdrew the trust");
      if (!trust) this.trustBackAt = this.clock + this.between(30, 180) * MINUTE;
    }
    const cleared = this.ownerView(store => {
      const before = store.pauses(); store.enable();
      const left = store.pauses(); return before.filter(code => !left.includes(code));
    });
    if (!cleared) return;
    // Her enable also clears automatic pauses, with no notice of its own: counted here for the notice pairs.
    for (const code of cleared) { const key = code.replace(/:.*/, ""); this.clearedByOwner.set(key, (this.clearedByOwner.get(key) ?? 0) + 1); }
    this.ownerStopped = false; this.count("owner-enables"); this.log("owner enable");
  }
  /** Seeded trouble for this tick. */
  async trouble(): Promise<void> {
    if (this.troubles.has("owner")) this.ownerTrouble();
    if (this.handDue) { this.handDue = false; await this.payByHand(); }
    if (this.troubles.has("node")) this.nodeTrouble();
    if (this.troubles.has("service")) this.serviceTrouble();
    if (this.troubles.has("agent")) await this.agentTrouble();
  }
  /** The agent's records, which the agent owns: its database busy, an older checkpoint restored (open rows voided, as its
   * recovery does), mirror rows closed, a forged row under the next automatic payment's identity, its own suggestions
   * (taking mirror ids), and suggestions carrying the service's reserved text. */
  async agentTrouble(): Promise<void> {
    if (this.chance(this.tickMs / (6 * HOUR))) {
      const file = path.join(this.root, `agent-checkpoint-${this.clock}.db`);
      await this.state.raw.backup(file);
      if (this.checkpoint) fs.rmSync(this.checkpoint, { force: true });
      this.checkpoint = file;
    }
    if (this.checkpoint && this.chance(this.tickMs / (16 * HOUR))) {
      this.count("checkpoint-restores"); this.log("agent checkpoint restored");
      const running = this.store !== undefined;
      this.exit(); this.state.close();
      for (const suffix of ["-wal", "-shm"]) fs.rmSync(this.agentFile + suffix, { force: true });
      fs.copyFileSync(this.checkpoint, this.agentFile);
      this.state = createDatabase(this.agentFile); voidOpenPayments(this.state.raw);
      if (running) this.downUntil = this.clock;
      if (this.troubles.has("owner")) {
        // Before the service's next tick: her sync of her own records, and now and then a payment by hand of a bill
        // nothing has paid yet (F12: none of this may keep an automatic payment out of the books).
        if (this.chance(0.8)) {
          try { await syncWallet(this.state.raw, readOwnWallet(this.state.raw)!, connectNode(new URL(this.node.url))); this.count("owner-sync-after-restore"); }
          catch { /* The node. */ }
        }
        const signedNow = this.ownerView(store => store.releases().some(each => each.state === "signing" || each.state === "signed"));
        if (!this.inFlight().length && !this.hand.length && signedNow === false) { this.count("hand-after-restore"); await this.payByHand(); }
      }
    }
    const mirrors = this.state.raw.prepare<[], { id: number; recipient: string; reason: string }>(`SELECT id, recipient, reason FROM wallet_payments
      WHERE outcome IS NULL AND signed_ms IS NULL AND reason LIKE 'Automatic canonical obligation %'`).all();
    if (mirrors.length && this.chance(0.02)) {
      const row = mirrors[this.between(0, mirrors.length - 1)], bill = this.byPayee.get(getAddress(row.recipient));
      try { rejectPayment(this.state.raw, row.id); bill?.causes.add("closed"); this.count("mirrors-closed"); this.log(`agent closed the mirror row of ${bill?.ref}`); }
      catch { /* Busy or already ended. */ }
    }
    const reasons = this.state.raw.prepare<[], string>("SELECT reason FROM wallet_payments WHERE reason LIKE 'Automatic canonical obligation %'").pluck().all();
    if (reasons.length && this.chance(0.01)) {
      const ids = reasons.map(reason => Number(/:(\d+)(\/\d+)?$/.exec(reason)?.[1] ?? 0));
      const next = Math.max(...ids) + 1, reason = reasons[0].replace(/:\d+(\/\d+)?$/, `:${next}`);
      try {
        this.state.raw.prepare(`INSERT INTO wallet_payments(id, recipient, amount_cents, category, settles, reason, created_ms)
          SELECT coalesce(max(id), 0) + 1, ?, 1234, 'other', NULL, ?, ? FROM wallet_payments`).run(this.payee(-next), reason, this.clock);
        this.forged.add(next); this.count("forged-rows"); this.log(`agent forged a row for automatic payment ${next}`);
      } catch { /* Busy. */ }
    }
    if (this.chance(0.03)) {
      try { proposePayment(this.state.raw, { to: this.payee(-1_000 - this.between(1, 50)), amountCents: this.between(100, 9_000), category: "other", reason: "agent suggestion" }); this.count("suggestions"); }
      catch { /* At most five open suggestions. */ }
    }
    if (this.chance(0.05)) {
      const reason = ["Automatic canonical obligation", "automatic  CANONICAL obligation", "pay: Automatic Canonical Obligation x:9"][this.between(0, 2)];
      if (parsePayment({ to: this.payee(-7), amount_cents: 500, category: "other", reason }) !== undefined) this.violation("the suggestion tool took the reserved text");
      this.count("reserved-text-refused");
    }
  }
  /** Payments that reached the node and are not final yet, by this world's own books. */
  inFlight(): Send[] {
    const finalNonce = this.node.mined.filter(each => each.block <= this.node.final).length;
    return [...this.sends.values()].filter(each => each.nonce >= finalNonce);
  }
  /** The owner: her stop (more likely while a payment is in flight), and her trust in the trusted job withdrawn while
   * one of its payments is in flight, given back later. Both need the service stopped and enabled again. */
  ownerTrouble(): void {
    if (this.ownerStopped || !this.store) return;
    const flying = this.inFlight();
    const trustedFlying = flying.some(each => !each.manual && each.bill?.facts.job === TRUSTED_JOB);
    if (this.trusted && trustedFlying && this.chance(0.15)) {
      this.trustChange = false; this.count("trust-withdrawn"); this.ownerStop(this.between(2, 10) * MINUTE); return;
    }
    if (!this.trusted && this.clock >= this.trustBackAt) { this.trustChange = true; this.ownerStop(this.between(2, 10) * MINUTE); return; }
    if (this.chance(flying.length ? 0.05 : 0.004)) { this.ownerStop(this.between(5, 90) * MINUTE); return; }
    // She pays by hand only when her status shows no automatic payment signed and not final (noted in HANDOFF.md: a
    // payment by hand that takes the nonce of such a payment makes it fail safely, with a pause for her).
    if (!flying.length && !this.hand.length && this.chance(0.015) &&
        !this.store.releases().some(each => each.state === "signing" || each.state === "signed")) this.handDue = true;
  }
  /** The owner pays a bill by hand (operator commands on the agent's records: sync, then pay with the exact facts),
   * so the automatic bill equals a payment made by hand. Refused when an automatic payment may already be that bill. */
  async payByHand(): Promise<void> {
    const sent = new Set([...this.sends.values()].map(each => each.bill));
    const open = [...this.bills.values()].filter(each => !sent.has(each) && each.cancelledMs === undefined && !this.answering.has(each));
    if (!open.length) return;
    const bill = open[this.between(0, open.length - 1)], client = connectNode(new URL(this.node.url));
    this.count("hand-tries");
    try {
      await syncWallet(this.state.raw, readOwnWallet(this.state.raw)!, client);
      const proposal = proposePayment(this.state.raw, { to: bill.facts.to, amountCents: bill.facts.amountCents, category: "infrastructure", reason: "paid by hand" });
      const payment = authorizePayment(this.state.raw, proposal.id, bill.facts.to, bill.facts.amountCents);
      this.hand.push(payment.id); bill.causes.add("hand-tried");
      this.manualNow = true;
      try { await sendPayment(this.state.raw, payment, this.account, client); } finally { this.manualNow = false; }
    } catch { /* Refused (an automatic payment may be this bill, the node, five open suggestions): nothing signed. */ }
    this.handState(bill);
  }
  /** A payment by hand that is signed is the cause of a possible-duplicate hold (and may use a nonce the service recorded). */
  handState(bill?: Bill): void {
    for (const id of [...this.hand]) {
      const payment = readPayment(this.state.raw, id);
      if (!payment || payment.status === "open") { if (payment) this.hand.splice(this.hand.indexOf(id), 1); continue; }
      const target = bill ?? this.byPayee.get(payment.to);
      if (target && !target.causes.has("hand")) {
        target.causes.add("hand"); this.handSigned++; this.count("hand-signed"); this.log(`owner paid ${target.ref} by hand`);
        // No checkpoint older than her payment by hand is restored: the agent's recovery would drop her own record of
        // it, which is the manual path's matter (noted in HANDOFF.md), not the automatic service's.
        if (this.checkpoint) { fs.rmSync(this.checkpoint, { force: true }); this.checkpoint = undefined; }
      }
      if (payment.status !== "under_way") this.hand.splice(this.hand.indexOf(id), 1);
    }
  }
  /** The owner's sync of her own records, and the exact pay command repeated, while a payment by hand is under way. */
  async handFollowUp(): Promise<void> {
    for (const id of this.state.raw.prepare<[], number>("SELECT id FROM wallet_payments WHERE reason='paid by hand' AND signed_ms IS NOT NULL AND outcome IS NULL").pluck().all()) {
      if (!this.hand.includes(id)) this.hand.push(id); // Her status shows a payment by hand under way: she syncs her records.
    }
    if (!this.hand.length) return;
    const client = connectNode(new URL(this.node.url));
    try { await syncWallet(this.state.raw, readOwnWallet(this.state.raw)!, client); } catch { /* The node; next look. */ }
    for (const id of this.hand) {
      const payment = readPayment(this.state.raw, id);
      if (payment?.status !== "under_way") continue;
      this.manualNow = true;
      try { await sendPayment(this.state.raw, payment, this.account, client); } catch { /* Refused repeat or the node. */ } finally { this.manualNow = false; }
    }
    this.handState();
  }
  /** The service: killed at every boundary of a release in turn (the next release that reaches it), or between ticks;
   * now and then the kill falls between a protected commit and its witness write; then down for minutes or hours. */
  serviceTrouble(): void {
    if (!this.store) return;
    if (this.killAt === undefined && this.chance(0.25)) this.killAt = BOUNDARIES[this.killCycle++ % BOUNDARIES.length];
    if (this.chance(0.01)) { this.count("kills-between-ticks"); this.kill(); this.afterKill(); this.downUntil = this.clock + this.downtime(); }
  }
  /** The node: finality 15 minutes to 2 hours behind, slow mining, payments dropped before mining, the node gone for
   * minutes or for more than half an hour. Lost requests and replies, refused repeats and failing reads are in the fault. */
  nodeTrouble(): void {
    if (this.outage && this.clock >= this.outage.end) { this.outage = undefined; this.log("node back"); }
    if (this.chance(this.tickMs / (3 * HOUR))) this.lagBlocks = this.between(15, 120) * MINUTE / BLOCK_MS;
    if (this.chance(0.03)) { const before = this.node.life.counts.dropped; this.node.life.dropPending(); this.count("drops", this.node.life.counts.dropped - before); }
    if (this.balanceOff && this.clock >= this.balanceUntil) { this.balanceOff = false; this.log("balance explained again"); }
    if (!this.balanceOff && this.chance(this.tickMs / (14 * HOUR))) {
      this.balanceOff = true; this.balanceUntil = this.clock + (this.chance(0.5) ? this.between(35, 80) : this.between(5, 20)) * MINUTE;
      this.count("balance-troubles"); this.log("the node reports a balance the transfers do not explain");
    }
    if (!this.outage && this.chance(this.tickMs / (10 * HOUR))) {
      const length = this.chance(0.35) ? this.between(35, 90) * MINUTE : this.between(2, 20) * MINUTE;
      this.outage = { start: this.clock, end: this.clock + length, ticks: [] };
      this.outages.push(this.outage); this.count(length > STALL_MS ? "long-outages" : "short-outages");
      this.log(`node gone for ${length / MINUTE} minutes`);
    }
  }

  /** Checks at every tick. */
  check(): void {
    if (this.store) this.checkCauses(this.store);
    const finalNonce = this.node.mined.filter(each => each.block <= this.node.final).length;
    if (new Set(this.node.mined.map(each => each.nonce)).size !== this.node.mined.length) this.violation("the pretend node mined one nonce twice");
    // The service's own payments: one set of bytes per nonce, at most one in flight. A payment by hand that races the
    // service for a nonce (the documented window right after a restore) is the owner's act: only one of them can be mined.
    const byNonce = new Map<number, Set<Hex>>();
    for (const send of this.sends.values()) if (!send.manual) byNonce.set(send.nonce, (byNonce.get(send.nonce) ?? new Set()).add(send.raw));
    for (const [nonce, raws] of byNonce) if (raws.size > 1) this.violation(`${raws.size} different payments for nonce ${nonce}`);
    const inFlight = [...byNonce.keys()].filter(nonce => nonce >= finalNonce);
    if (inFlight.length > 1) this.violation(`${inFlight.length} payments in flight at once`);
    const perBill = new Map<Bill, number>();
    for (const transfer of this.transfers()) {
      if (!transfer.bill) continue;
      perBill.set(transfer.bill, (perBill.get(transfer.bill) ?? 0) + 1);
    }
    for (const [bill, times] of perBill) {
      if (times > (bill.approved.has("possible-duplicate") ? 2 : 1)) this.violation(`bill ${bill.ref} paid ${times} times`);
    }
  }
  /** Check 7: nothing waits for the owner unless this world gave it a cause that does. */
  checkCauses(store: AutomaticStore): void {
    for (const shown of store.bills()) {
      if (!shown.waitsForOwner) continue;
      const bill = this.byPayee.get(shown.to);
      const cause = shown.hold === "above-payment-limit" ? shown.amountCents > AUTOMATIC_LIMITS.paymentCents
        : shown.hold === "possible-duplicate" ? bill?.causes.has("hand") : shown.hold === "records-closed" ? bill?.causes.has("closed")
          : bill?.causes.has("conflict") || this.forged.has(store.releaseFor(shown.id)?.id ?? -1) || this.handSigned > 0;
      if (!cause) {
        const release = store.releaseFor(shown.id);
        if (release && !this.reported.has(`diag ${release.id}`)) {
          this.reported.add(`diag ${release.id}`);
          const rows = this.state.raw.prepare("SELECT id, outcome, signed_ms IS NOT NULL AS signed, reason FROM wallet_payments WHERE reason LIKE ? OR id = ?")
            .all(`%:${release.id}%`, release.paymentId ?? -1);
          this.log(`diagnosis release ${release.id} state ${release.state} paymentId ${release.paymentId} projection ${store.projectionOf(release.id)} agent rows ${JSON.stringify(rows)}`);
          this.log(`  protected paymentIds ${store.releases().map(each => `${each.id}:${each.paymentId}:${each.state}`).join(" ")}`);
          this.log(`  agent rows ${JSON.stringify(this.state.raw.prepare("SELECT id, outcome, signed_ms IS NOT NULL AS s, substr(reason, 1, 12) || substr(reason, -6) AS r FROM wallet_payments").all())}`);
        }
        this.violation(`bill ${bill?.ref ?? shown.id} waits for the owner (${shown.hold}) without a cause`);
      }
    }
    for (const code of store.pauses()) {
      const failed = /^failed:(\d+)$/.exec(code);
      if (failed && this.lostToHand(Number(failed[1]))) continue;
      if (/^(failed|conflict):|^clock-backward$/.test(code) && !(/^conflict:/.test(code) && this.handSigned > 0)) {
        this.violation(`paused for the owner (${code}) without a cause`);
      }
    }
  }
  /** Mined transfers out of the wallet, each traced to what reached the node. */
  transfers(): Send[] {
    const out: Send[] = [];
    this.node.payments.forEach((payment, index) => {
      if (payment.from !== this.account.address) return;
      const send = this.sends.get(this.node.hash(index));
      if (!send) { this.violation(`a transfer nothing sent: ${payment.to}`); return; }
      out.push(send);
    });
    return out;
  }
  /** The calm end: troubles off, the owner answers what waits for her, then every bill must end as it should. */
  async calm(): Promise<void> {
    this.node.life.faults = false; this.lagBlocks = 4_500; this.mineChance = 1; this.outage = undefined; this.balanceOff = false;
    if (!this.trusted) this.trustBackAt = this.clock; // Given back at her next look.
    const end = this.clock + 4 * DAY; // Long enough to drain a backlog the day's total holds.
    for (let i = 0; this.clock < end; i++) {
      if (this.sleeping) {
        if (this.wakeAt - this.tickMs > this.clock) this.advance(Math.min(end, this.wakeAt) - this.tickMs - this.clock);
        this.sleeping = false;
      }
      await this.step(false);
      if (i > 30 && this.settledAll()) break;
    }
    this.rests = false; this.sleeping = false;
    // A kill armed before the calm may still fall in it and keep the service down for up to six hours: wait for its restart.
    for (let i = 0; i < 5 || (i * this.tickMs < 8 * HOUR && (!this.store || this.ownerStopped)); i++) await this.step(false);
    this.finalCheck();
  }
  settledAll(): boolean {
    if (this.hand.length) return false;
    const finalNonce = this.node.mined.filter(each => each.block <= this.node.final).length;
    if ([...this.sends.values()].some(each => each.nonce >= finalNonce) || this.queued.length || this.answering.size) return false;
    const paid = new Set(this.transfers().map(each => each.bill));
    return [...this.bills.values()].every(bill => paid.has(bill) || bill.cancelledMs !== undefined);
  }
  /** The noted race: the chain took her payment by hand at the nonce of automatic payment `id`, so that payment can never be
   * mined. It fails safely, the service pauses and tells her, and that bill is hers. Any other failed payment is a violation. */
  lostToHand(id: number): boolean {
    const release = this.store?.release(id), nonce = release?.signed?.nonce;
    const hers = release?.state === "failed" ? this.transfers().find(each => each.manual && each.nonce === nonce) : undefined;
    if (!release || !hers) return false;
    if (!this.reported.has(`lost ${id}`)) {
      this.reported.add(`lost ${id}`); this.count("lost-to-hand");
      this.log(`automatic payment ${id} (${this.byPayee.get(release.obligation.to)?.ref}) lost nonce ${hers.nonce} to her payment by hand for ${hers.bill?.ref}`);
    }
    return true;
  }
  finalCheck(): void {
    const transfers = this.transfers();
    const shown = new Map((this.store?.bills() ?? []).map(each => [each.to, each]));
    for (const bill of this.bills.values()) {
      const times = transfers.filter(each => each.bill === bill).length, automatic = transfers.filter(each => each.bill === bill && !each.manual).length;
      const byHand = times - automatic, cancelled = bill.cancelledMs !== undefined;
      // Paid once: automatically, or by hand (then the automatic bill was cancelled by her), or both after her approval
      // of exactly that possible duplicate. A cancelled bill is never paid automatically.
      const view = shown.get(bill.facts.to), mine = view && this.store?.releaseFor(view.id);
      // Her payment by hand took this bill's nonce: never paid automatically, and she may pay it herself.
      const lost = !!mine && this.lostToHand(mine.id);
      const right = cancelled || lost ? automatic === 0 && byHand <= 1 : times === (bill.approved.has("possible-duplicate") ? 2 : 1) && byHand <= 1;
      if (!right) {
        this.violation(`at the end bill ${bill.ref} (${bill.facts.amountCents} cents) was paid ${automatic} times automatically and ${byHand} by hand` +
          `${cancelled ? " although cancelled" : ""} (the service shows ${view ? `${view.state}${view.hold ? `, ${view.hold}` : ""}` : "no such bill"})`);
      }
    }
    // The core promise: a signing interrupted by a kill, with nobody touching anything, is settled on restart and the
    // bill is paid once by the service itself (unless above a limit or cancelled by the owner).
    for (const bill of this.plainInterrupted) {
      const automatic = transfers.filter(each => each.bill === bill && !each.manual).length;
      if (bill.cancelledMs === undefined && bill.facts.amountCents <= AUTOMATIC_LIMITS.paymentCents && automatic !== 1) {
        this.violation(`bill ${bill.ref}, interrupted while signing and left alone, was paid ${automatic} times by the service`);
      }
    }
    if (this.violations.length) {
      for (const each of this.store?.releases() ?? []) {
        this.log(`release ${each.id} bill ${this.byPayee.get(each.obligation.to)?.ref} ${each.state} charged ${each.chargedMs === null ? "-" : new Date(each.chargedMs).toISOString().slice(5, 16)} ${each.obligation.amountCents} trusted ${each.trusted}`);
      }
    }
    const finalNonce = this.node.mined.filter(each => each.block <= this.node.final).length;
    if ([...this.sends.values()].some(each => each.nonce >= finalNonce)) this.violation("at the end a payment is still in flight");
    if (!this.store) { this.violation("at the end the service is not running"); return; }
    const policy = this.store.policy();
    if (!policy.enabled || policy.pauses.length) this.violation(`at the end automatic payments are not on: ${JSON.stringify(policy.pauses)}`);
    const stalls = (this.store as Partial<{ stalls(): { code: string }[] }>).stalls?.call(this.store) ?? [];
    if (stalls.length) this.violation(`at the end stalled: ${stalls.map(each => each.code).join(",")}`);
    // Books equal to the chain: one expense per payment that left the wallet, for its amount, never two.
    const expenses = this.state.raw.prepare<[], { tx: string | null; cents: number }>(`SELECT lower(p.tx_hash) AS tx, e.amount_cents AS cents
      FROM ledger_entries e LEFT JOIN wallet_payments p ON e.reference = 'payment:' || p.id
      WHERE e.entity_id = 'parent' AND e.reference LIKE 'payment:%'`).all();
    const expected = transfers.map(each => `${each.hash.toLowerCase()}:${each.cents}`).sort();
    const booked = expenses.map(each => `${each.tx}:${each.cents}`).sort();
    // Every payment that left the wallet is booked once (F10, F12); nothing forged in the agent's records changes that here.
    const left = [...expected];
    for (const each of booked) { const at = left.indexOf(each); if (at < 0) this.violation(`an expense the chain does not show: ${each}`); else left.splice(at, 1); }
    if (left.length) {
      const missing = left.map(each => transfers.find(t => `${t.hash.toLowerCase()}:${t.cents}` === each)).map(t => `${t?.bill?.ref} ${t?.manual ? "by hand" : "automatic"} nonce ${t?.nonce}`);
      this.violation(`books differ from the chain: ${booked.length} expenses for ${expected.length} payments (unbooked: ${missing.join(", ")})`);
    }
    this.count("unbooked", left.length);
    // One notice per event.
    const service = this.store.serviceNotices().map(each => each.state);
    for (const [start, end] of [["paused:", "resumed:"], ["stalled:", "recovered:"]]) {
      const codes = new Set(service.filter(each => each.startsWith(start)).map(each => each.slice(start.length)));
      for (const code of codes) {
        const began = service.filter(each => each === start + code).length, ended = service.filter(each => each === end + code).length;
        const cleared = start === "paused:" ? this.clearedByOwner.get(code) ?? 0 : 0;
        if (began !== ended + cleared) {
          this.violation(`notices: ${began} ${start}${code}, ${ended} ${end}${code} and ${cleared} cleared by the owner's enable`);
        }
      }
    }
    // The node failing for half an hour of service ticks gives one notice, a shorter stretch none. A stretch runs over
    // ticks where the node was gone or one read failed, up to the next clean tick; time with the service down counts.
    const { fewest: must, most: may } = noticeBounds(this.nodeTicks.map(each => ({ at: each.at,
      kind: each.gone ? "bad" : each.maybe ? "bad-or-clean" : "clean" })));
    const stalled = service.filter(each => each === "stalled:node").length;
    this.count("stall-notices", stalled);
    if (stalled < must || stalled > may) this.violation(`${stalled} stalled:node notices for ${must} to ${may} long node stretches`);
    // The same for a balance the known transfers do not explain: ticks that failed at the node do not end a stretch.
    const { fewest: mustBalance, most: mayBalance } = noticeBounds(this.nodeTicks.map(each => ({ at: each.at,
      kind: each.balance ? each.gone || each.maybe ? "bad-or-nothing" : "bad" : each.gone ? "nothing" : each.maybe ? "nothing-or-clean" : "clean" })), 2 * this.tickMs);
    const balanceNotices = service.filter(each => each === "stalled:balance").length;
    this.count("balance-notices", balanceNotices);
    if (balanceNotices < mustBalance || balanceNotices > mayBalance) {
      this.violation(`${balanceNotices} stalled:balance notices for ${mustBalance} to ${mayBalance} long stretches of an unexplained balance`);
    }
    const refused = service.filter(each => each === "owner-answer-refused").length;
    if (refused !== this.refusedAnswers) this.violation(`${refused} owner-answer-refused notices for ${this.refusedAnswers} refused answers`);
    for (const state of ["intake-refused", "mirror-trouble"]) {
      const n = service.filter(each => each === state).length + this.store.notices().filter(each => each.state === state).length;
      if (n) this.violation(`${n} ${state} notices without a cause`);
    }
    this.count("paid", new Set(transfers.map(each => each.bill)).size);
    this.count("cancelled", [...this.bills.values()].filter(each => each.cancelledMs !== undefined).length);
  }
}
