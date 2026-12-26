/** Trusted AC1 coordinator. No model tool, arbitrary URL, live adapter or report sender.
 * Registry intent precedes the vault and network; recovery always asks status with that same key.
 * Provider idempotency/status are part of the reviewed protocol, not inferred from HTTP success. */
import { setTimeout as pause } from "node:timers/promises";
import { AccountError } from "./policy.js";
import { HttpAccountAdapter, type AccountAdapter, type CreateOutcome, type StatusOutcome } from "./http.js";
import { AccountVault, newPassword } from "./secrets.js";
import { AccountStore, type CreationIntent } from "./store.js";

export type CreationBoundary = "before-intent" | "after-intent" | "after-vault" | "before-send" | "after-send" | "after-token";
export interface AccountCoordinatorOptions {
  /** Trusted adapters only. The default can reach literal loopback pretend services, never real services. */
  readonly adapter?: (intent: CreationIntent, authorize: (operation: "create" | "status") => boolean) => AccountAdapter | null;
  /** Internal crash-test seam, called outside failure handling so a simulated process loss really stops. */
  readonly boundary?: (point: CreationBoundary, id: number) => void | Promise<void>;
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
    const authorize = (operation: "create" | "status") => this.#store.authorizeDispatch(intent.id, operation);
    let adapter: AccountAdapter | null;
    if (this.#options.adapter) adapter = this.#options.adapter(intent, authorize);
    else {
      const url = new URL(intent.request.origin);
      let spacing = this.#spacing.get(intent.request.origin);
      if (!spacing) { spacing = { lastMs: 0 }; this.#spacing.set(intent.request.origin, spacing); }
      adapter = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)
        ? new HttpAccountAdapter(intent.request.origin, { authorize, spacing }) : null;
    }
    this.#adapters.set(intent.id, adapter);
    return adapter;
  }
  #uncertain(intent: CreationIntent, reason: string): void { this.#store.uncertain(intent.id, reason); }
  async #confirm(intent: CreationIntent, outcome: Extract<CreateOutcome, { kind: "created" }>): Promise<void> {
    let tokenHandle = this.#store.handles(intent.id).token;
    try {
      if (outcome.token) {
        tokenHandle = this.#store.reserveToken(intent.id);
        if (!this.#vault.has(tokenHandle)) this.#vault.put(tokenHandle, "token", outcome.token);
        else { const saved = this.#vault.get(tokenHandle, "token"); saved.fill(0); }
      }
    } catch {
      this.#uncertain(intent, "credential-unavailable");
      return;
    } finally { outcome.token?.fill(0); }
    await this.#boundary("after-token", intent);
    // Do not swallow protected-store/event failures: a rollback leaves the intent in doubt and
    // an integrity/witness failure must stop this service, rather than permit a later dispatch.
    this.#store.created(intent.id, outcome.accountRef, tokenHandle);
    if (this.#store.accounts().find(each => each.id === intent.id)?.state === "duplicate") {
      for (const handle of [intent.secretHandle, tokenHandle]) if (handle) this.#vault.shred(handle);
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
        this.#vault.shred(intent.secretHandle);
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
  async #reconcile(intent: CreationIntent): Promise<void> {
    if (!this.#store.authorizeDispatch(intent.id, "status")) return;
    const adapter = this.#adapter(intent);
    if (!adapter) { this.#uncertain(intent, "adapter-unavailable"); return; }
    let outcome: StatusOutcome;
    try { outcome = await adapter.status(intent.idempotencyKey); }
    catch { outcome = { kind: "uncertain", reason: "adapter-failure" }; }
    if (outcome.kind === "created") await this.#confirm(intent, outcome);
    else if (outcome.kind === "absent") await this.#send(intent, adapter);
    else this.#uncertain(intent, outcome.kind === "not-sent" ? "status-unavailable" : outcome.reason);
  }
  /** One serial tick; no per-account ask. Disabled/stopped means no network, even status calls.
   * Per-account transient failures are durable and do not starve unrelated requests. */
  async runOnce(signal?: AbortSignal): Promise<void> {
    if (this.#running) throw new AccountError("Account service tick is already running.");
    this.#running = true;
    try {
      if (signal?.aborted || !this.#store.policy().enabled) return;
      this.#store.clockCheck();
      if (!this.#store.policy().enabled) return;
      for (const handle of this.#store.revokedHandles()) { try { this.#vault.shred(handle); } catch { /* Retried next tick; status shows pending cleanup. */ } }
      this.#store.ingest();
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
