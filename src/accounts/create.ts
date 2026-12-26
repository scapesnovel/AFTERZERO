/** Trusted AC1 coordinator. No model tool, arbitrary URL, live adapter or report sender.
 * Registry intent precedes the vault and network; recovery always asks status with that same key.
 * Provider idempotency/status are part of the reviewed protocol, not inferred from HTTP success. */
import { setTimeout as pause } from "node:timers/promises";
import { AccountError, reference } from "./policy.js";
import { ACCOUNT_REF, HttpAccountAdapter, type AccountAdapter, type CreateOutcome, type StatusOutcome } from "./http.js";
import { AccountVault, newPassword } from "./secrets.js";
import { AccountStore, type CreationIntent } from "./store.js";

export type CreationBoundary = "before-intent" | "after-intent" | "after-vault" | "before-send" | "after-send" | "after-token";
export interface AccountCoordinatorOptions {
  /** Trusted adapters only. The default can reach literal loopback pretend services, never real services. */
  readonly adapter?: (intent: CreationIntent, authorize: (operation: "create" | "status") => boolean) => AccountAdapter | null;
  /** Internal crash-test seam, called outside failure handling so a simulated process loss really stops. */
  readonly boundary?: (point: CreationBoundary, id: number) => void | Promise<void>;
}
/** Every adapter answer passes here once. A faulty trusted adapter is one account's failure: an answer that
 * is missing, unknown, unsafe or meant for the other call proves nothing and becomes uncertain, so it can
 * neither end the tick for unrelated requests nor reach the store's strict methods. Store failures still stop. */
function checked<T extends CreateOutcome | StatusOutcome>(call: "create" | "status", answer: T): T | { readonly kind: "uncertain"; readonly reason: string } {
  const { kind, accountRef, token, code, reason, retryAfterMs } = (answer ?? {}) as unknown as Record<string, unknown>;
  const sound = kind === "created" ? typeof accountRef === "string" && ACCOUNT_REF.test(accountRef) && (token == null || Buffer.isBuffer(token))
    : kind === "refused" ? call === "create" && reference(code)
    : kind === "rate-limited" ? call === "create" && Number.isSafeInteger(retryAfterMs)
    : kind === "uncertain" || kind === "not-sent" ? reference(reason)
    : kind === "absent" && call === "status";
  if (token instanceof Uint8Array && !(sound && kind === "created")) token.fill(0);
  return sound ? answer : { kind: "uncertain", reason: "broken-answer" };
}
export class AccountCoordinator {
  readonly #store: AccountStore;
  readonly #vault: AccountVault;
  readonly #options: AccountCoordinatorOptions;
  readonly #adapters = new Map<number, AccountAdapter | null>();
  readonly #spacing = new Map<string, { lastMs: number }>();
  #running = false;
  constructor(store: AccountStore, vault: AccountVault, options: AccountCoordinatorOptions = {}) {
    this.#store = store; this.#vault = vault; this.#options = options;
  }
  #boundary(point: CreationBoundary, intent: CreationIntent | number): void | Promise<void> {
    return this.#options.boundary?.(point, typeof intent === "number" ? intent : intent.id);
  }
  #adapter(intent: CreationIntent): AccountAdapter | null {
    if (this.#adapters.has(intent.id)) return this.#adapters.get(intent.id)!;
    const authorize = (operation: "create" | "status") => this.#store.authorizeDispatch(intent.id,
      this.#store.accounts().find(each => each.id === intent.id)?.state === "created" ? "recover" : operation);
    let adapter: AccountAdapter | null;
    if (this.#options.adapter) adapter = this.#options.adapter(intent, authorize);
    else {
      const url = new URL(intent.request.origin);
      let spacing = this.#spacing.get(intent.request.origin);
      if (!spacing) { spacing = { lastMs: 0 }; this.#spacing.set(intent.request.origin, spacing); }
      adapter = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)
        ? new HttpAccountAdapter(intent.request.origin, { authorize, spacing }) : null;
    }
    const raw = adapter;
    if (raw) adapter = { create: async call => checked("create", await raw.create(call)), status: async key => checked("status", await raw.status(key)) };
    this.#adapters.set(intent.id, adapter);
    return adapter;
  }
  #uncertain(intent: CreationIntent, reason: string): void {
    if (this.#store.accounts().find(each => each.id === intent.id)?.state !== "revoked") this.#store.uncertain(intent.id, reason);
  }
  async #confirm(intent: CreationIntent, outcome: Extract<CreateOutcome, { kind: "created" }>): Promise<void> {
    let tokenHandle = this.#store.handles(intent.id).token;
    let credentialsMissing = false;
    try {
      if (outcome.token) {
        tokenHandle = this.#store.reserveToken(intent.id);
        if (!this.#vault.has(tokenHandle)) this.#vault.put(tokenHandle, "token", outcome.token);
        else { const saved = this.#vault.get(tokenHandle, "token"); saved.fill(0); }
      }
    } catch { credentialsMissing = true; } finally { outcome.token?.fill(0); }
    await this.#boundary("after-token", intent);
    // Do not swallow protected-store/event failures: a rollback leaves the intent in doubt and
    // an integrity/witness failure must stop this service, rather than permit a later dispatch.
    this.#store.created(intent.id, outcome.accountRef, tokenHandle, credentialsMissing);
    if (this.#store.accounts().find(each => each.id === intent.id)?.state === "duplicate") {
      for (const handle of [intent.secretHandle, tokenHandle]) if (handle) {
        try { this.#vault.shred(handle); } catch { /* A later tick retires terminal handles again. */ }
      }
    }
  }
  async #send(intent: CreationIntent, adapter: AccountAdapter): Promise<void> {
    if (!this.#store.authorizeDispatch(intent.id, "create")) return;
    let password: Buffer;
    try {
      if (!this.#vault.has(intent.secretHandle)) {
        const fresh = newPassword();
        try { this.#vault.put(intent.secretHandle, "password", fresh); } finally { fresh.fill(0); }
      }
      password = this.#vault.get(intent.secretHandle, "password");
    } catch { this.#uncertain(intent, "credential-unavailable"); return; }
    let outcome: CreateOutcome;
    try {
      await this.#boundary("after-vault", intent);
      await this.#boundary("before-send", intent);
      if (!this.#store.authorizeDispatch(intent.id, "create")) return;
      // A trusted adapter may fail with arbitrary text. Never persist or expose it.
      try {
        outcome = await adapter.create({ service: intent.request.service, purpose: intent.request.purpose,
          idempotencyKey: intent.idempotencyKey, password });
      } catch { outcome = { kind: "uncertain", reason: "adapter-failure" }; }
    } finally { password.fill(0); }
    try { await this.#boundary("after-send", intent); } catch (error) {
      if (outcome.kind === "created") outcome.token?.fill(0);
      throw error;
    }
    switch (outcome.kind) {
      case "created": await this.#confirm(intent, outcome); break;
      case "refused":
        this.#store.refused(intent.id, outcome.code);
        try { this.#vault.shred(intent.secretHandle); } catch { /* Durable terminal state; retried next tick. */ }
        break;
      case "rate-limited":
        this.#store.retryLater(intent.id, Date.now() + Math.max(1_000, Math.min(outcome.retryAfterMs, 3_600_000)));
        break;
      case "not-sent":
        // Even a never-connected attempt keeps its durable key. Reconcile before any later POST.
        this.#uncertain(intent, "not-sent"); break;
      case "uncertain": this.#uncertain(intent, outcome.reason); break;
    }
  }
  async #recoverToken(intent: CreationIntent): Promise<void> {
    const handle = this.#store.handles(intent.id).token;
    if (!handle) return;
    let password: Buffer | undefined;
    try {
      if (this.#vault.has(handle)) {
        const token = this.#vault.get(handle, "token"); token.fill(0);
        return;
      }
      // Missing password after registry-only restore is never replaced with a new password.
      password = this.#vault.get(intent.secretHandle, "password");
    } catch { password?.fill(0); return; }
    try {
      const adapter = this.#adapter(intent);
      if (!adapter || !this.#store.beginTokenRecovery(intent.id)) return;
      let status: StatusOutcome;
      try { status = await adapter.status(intent.idempotencyKey); }
      catch { status = { kind: "uncertain", reason: "adapter-failure" }; }
      if (status.kind !== "created") {
        this.#store.finishTokenRecovery(intent.id, "unavailable");
        return;
      }
      status.token?.fill(0);
      const reference = this.#store.accounts().find(each => each.id === intent.id)?.accountRef;
      if (status.accountRef !== reference) {
        this.#store.tokenRecoveryMismatch(intent.id, status.accountRef);
        return;
      }
      // The status await (and HTTP adapter spacing) cannot carry old stop/scope authority.
      if (!this.#store.authorizeDispatch(intent.id, "recover")) return;
      let outcome: CreateOutcome;
      try {
        outcome = await adapter.create({ service: intent.request.service, purpose: intent.request.purpose,
          idempotencyKey: intent.idempotencyKey, password });
      } catch { outcome = { kind: "uncertain", reason: "adapter-failure" }; }
      if (outcome.kind !== "created") {
        this.#store.finishTokenRecovery(intent.id, "unavailable");
        return;
      }
      try {
        const reference = this.#store.accounts().find(each => each.id === intent.id)?.accountRef;
        if (outcome.accountRef !== reference) {
          this.#store.tokenRecoveryMismatch(intent.id, outcome.accountRef);
          return;
        }
        if (!outcome.token) { this.#store.finishTokenRecovery(intent.id, "not-needed"); return; }
        try {
          this.#vault.put(handle, "token", outcome.token);
          this.#store.finishTokenRecovery(intent.id, "stored");
        } catch { this.#store.finishTokenRecovery(intent.id, "unavailable"); }
      } finally { outcome.token?.fill(0); }
    } finally { password.fill(0); }
  }
  async #reconcile(intent: CreationIntent): Promise<void> {
    if (!this.#store.authorizeDispatch(intent.id, "status")) return;
    const adapter = this.#adapter(intent);
    if (!adapter) { this.#uncertain(intent, "adapter-unavailable"); return; }
    let outcome: StatusOutcome;
    try { outcome = await adapter.status(intent.idempotencyKey); }
    catch { outcome = { kind: "uncertain", reason: "adapter-failure" }; }
    if (outcome.kind === "created") {
      // Status is existence-only. Even a faulty trusted adapter must not turn the plain key into
      // a credential lookup. Wipe/ignore its token; fetch by password-authenticated replay later.
      outcome.token?.fill(0);
      const row = this.#store.accounts().find(each => each.id === intent.id)!;
      if (row.state === "revoked") { this.#store.created(intent.id, outcome.accountRef, null); return; }
      const handle = this.#store.handles(intent.id).token ?? this.#store.reserveToken(intent.id);
      let missing = true;
      try { const saved = this.#vault.get(handle, "token"); saved.fill(0); missing = false; } catch { /* Later authenticated recovery. */ }
      this.#store.created(intent.id, outcome.accountRef, handle, missing);
    }
    else if (outcome.kind === "absent") {
      if (this.#store.accounts().find(each => each.id === intent.id)?.state !== "revoked") await this.#send(intent, adapter);
    }
    else this.#uncertain(intent, outcome.kind === "not-sent" ? "status-unavailable" : outcome.reason);
  }
  /** One serial tick; no per-account ask. Disabled/stopped means no network, even status calls.
   * Per-account transient failures are durable and do not starve unrelated requests. */
  async runOnce(signal?: AbortSignal): Promise<void> {
    if (this.#running) throw new AccountError("Account service tick is already running.");
    this.#running = true;
    try {
      if (signal?.aborted) return;
      for (const handle of this.#store.retiredHandles()) {
        try { this.#vault.shred(handle); } catch { /* Retry local cleanup next tick, never block unrelated work. */ }
      }
      if (!this.#store.policy().enabled) return;
      this.#store.clockCheck();
      if (!this.#store.policy().enabled) return;
      this.#store.ingest();
      for (const intent of this.#store.pendingTokens()) {
        if (signal?.aborted || !this.#store.policy().enabled) return;
        await this.#recoverToken(intent);
      }
      for (const intent of this.#store.inDoubt()) {
        if (signal?.aborted || !this.#store.policy().enabled) return;
        await this.#reconcile(intent);
      }
      for (const id of this.#store.classify()) {
        if (signal?.aborted || !this.#store.policy().enabled) return;
        await this.#boundary("before-intent", id);
        if (signal?.aborted) return;
        const intent = this.#store.beginCreate(id);
        if (!intent) continue;
        await this.#boundary("after-intent", intent);
        const adapter = this.#adapter(intent);
        if (!adapter) { this.#uncertain(intent, "adapter-unavailable"); continue; }
        await this.#send(intent, adapter);
      }
    } finally { this.#running = false; }
  }
  /** Lifecycle abort drains the current durable request, never latches owner stop or aborts HTTP. */
  async run(signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted && !this.#store.policy().ownerStop) {
      await this.runOnce(signal);
      if (signal?.aborted || this.#store.policy().ownerStop) return;
      try {
        for (let second = 0; second < 60 && !this.#store.policy().ownerStop; second++) {
          await pause(1_000, undefined, { signal });
        }
      } catch (error) {
        if (!signal?.aborted || !(error instanceof Error) || error.name !== "AbortError") throw error;
      }
    }
  }
}
