/** Independent review of AC1a at 24b263d: each test fails there and names one fault. Disposable directories only; nothing is sent. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLLING_DAY_MS, type AccountRequest, type AccountScope } from "../accounts/policy.js";
import { AccountStore, requestAccountStop } from "../accounts/store.js";

const TERMS = "c".repeat(64), LATER_TERMS = "d".repeat(64);
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, accountsRoot: string, witness: string, store: AccountStore;
const request = (key: string, change: Partial<AccountRequest> = {}): AccountRequest => ({
  version: 1, key, service: "pretend-host", origin: "https://host.example", purpose: "hosting", job: "job-1",
  category: "ordinary", automation: "permitted", termsSha256: TERMS, costCents: 0, verification: [], ...change,
});
const scope = (change: Partial<AccountScope> = {}): AccountScope => ({
  version: 1, maxPerDay: 3,
  services: [{ service: "pretend-host", origin: "https://host.example", terms: [TERMS], purposes: ["hosting"], maxAccounts: 1 }], ...change,
});
const kinds = () => store.events().map(each => [each.kind, each.reason]);
// AC1c's existing final-dispatch gate is the resend gate; keep the review assertions unchanged.
const beginResend = (id: number) => store.authorizeDispatch(id, "create")
  ? store.inDoubt().find(each => each.id === id) ?? null : null;
/** A write that stops halfway, as on a full disk: half the bytes reach the file, then the call fails. */
const failWriteHalfway = () => vi.spyOn(fs, "writeFileSync").mockImplementationOnce(((target: number, data: string | Buffer) => {
  const bytes = Buffer.from(data);
  fs.writeSync(target, bytes, 0, Math.ceil(bytes.length / 2));
  throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
}) as unknown as typeof fs.writeFileSync);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-review-"));
  const home = path.join(root, "service-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  accountsRoot = path.join(root, "accounts"); witness = path.join(root, "independent-witness");
  store = new AccountStore(accountsRoot, witness, { modelUid, initialize: true });
  store.setScope(scope()); store.enable();
});
afterEach(() => {
  try { store?.close(); } catch { /* a test may have broken it on purpose */ }
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("review: a resend of a request in doubt", () => {
  it("passes the same owner gates as a first send (stop, switch, scope) and keeps its key and handle", () => {
    const id = store.register(request("a"));
    store.classify();
    const first = store.beginCreate(id)!;
    store.uncertain(id, "timeout");
    // The owner stops while the outcome is in doubt; a status call later says `absent`.
    requestAccountStop(accountsRoot);
    expect(beginResend(id)).toBeNull();
    store.enable();
    // The owner takes the service out of her scope: nothing may be sent there any more.
    store.setScope(scope({ services: [] }));
    expect(beginResend(id)).toBeNull();
    expect(store.accounts()[0].state).toBe("uncertain");
    store.setScope(scope());
    const again = beginResend(id)!;
    expect([again.idempotencyKey, again.secretHandle]).toEqual([first.idempotencyKey, first.secretHandle]);
    // Only a request in doubt is ever resent this way.
    const other = store.register(request("b", { service: "pretend-mail", origin: "https://mail.example" }));
    expect(beginResend(other)).toBeNull();
  });
});

describe("review: one account per origin", () => {
  it("counts a revoked account, which still exists at the provider, against maxAccounts", () => {
    const a = store.register(request("a"));
    store.classify(); store.beginCreate(a); store.created(a, "acct-1", null); store.revoke(a);
    const b = store.register(request("b"));
    store.classify();
    expect(store.beginCreate(b)).toBeNull();
    expect(store.accounts()[1].state).not.toBe("eligible");
  });
  it("lets a duplicate go ahead once the account it waited for was definitely refused, and never shows that refusal as its own", () => {
    const a = store.register(request("a")), b = store.register(request("b"));
    store.classify(); store.beginCreate(a);
    expect(store.beginCreate(b)).toBeNull();
    store.refused(a, "name-taken");
    expect(store.classify()).toEqual([b]);
    expect(store.reference("b")).toMatchObject({ state: "eligible", reason: null });
  });
  it("treats the same request with its fields in another order as the same request", () => {
    const id = store.register(request("a"));
    const reordered = Object.fromEntries(Object.entries(request("a")).reverse()) as unknown as AccountRequest;
    expect(store.register(reordered)).toBe(id);
  });
});

describe("review: what the owner is told and can do", () => {
  it("records each new reason a request waits for the owner, not only the first", () => {
    store.register(request("a", { termsSha256: LATER_TERMS, costCents: 500 }));
    store.classify();
    store.setScope(scope({ services: [{ ...scope().services[0], terms: [TERMS, LATER_TERMS] }] }));
    store.classify();
    expect(store.accounts()[0]).toMatchObject({ state: "held", reason: "paid-plan", waitsForOwner: true });
    expect(kinds()).toEqual([["held", "terms-unreviewed"], ["held", "paid-plan"]]);
  });
  it("lets the owner's enable resume after the clock came back from a jump forward", () => {
    const id = store.register(request("a"));
    store.classify();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 365 * ROLLING_DAY_MS);
    store.clockCheck();
    vi.restoreAllMocks();
    expect(store.classify()).toEqual([]);
    expect(store.policy().pauses).toEqual(["clock-backward"]);
    store.enable();
    expect(store.classify()).toEqual([id]);
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
  });
  it("never leaves a half-written stop request that locks the owner out of her own switch", () => {
    failWriteHalfway();
    expect(() => requestAccountStop(accountsRoot)).toThrow();
    expect(() => store.policy()).not.toThrow();
    store.enable();
    requestAccountStop(accountsRoot);
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: true });
  });
});
