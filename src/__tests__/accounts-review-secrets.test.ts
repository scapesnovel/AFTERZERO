/** Independent review of AC1b at 24b263d: each test fails there and names one fault. Disposable keys and directories; loopback pretend service only. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpAccountAdapter, privateAddress } from "../accounts/http.js";
import { AccountError } from "../accounts/policy.js";
import { AccountVault, newPassword } from "../accounts/secrets.js";

const KEY = "0a0a0a0a-0000-4000-8000-000000000001";
const A = "11111111-1111-4111-8111-111111111111", T = "33333333-3333-4333-8333-333333333333";
const call = () => ({ service: "pretend-host", purpose: "hosting", idempotencyKey: KEY, password: Buffer.from("generated-password") });
let root: string, vault: AccountVault, server: http.Server, origin: string, seen: number[], answer: unknown, status: number;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-review-vault-"));
  const home = path.join(root, "service-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const keyFile = path.join(root, "vault.key"); fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  vault = new AccountVault(path.join(root, "vault"), keyFile, { create: true });
  seen = []; status = 201; answer = { accountRef: "acct-1" };
  server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      seen.push(Date.now());
      response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  vault?.close(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

describe("review: sealed secrets", () => {
  it("leaves no partial sealed file when a write fails, so the same handle can still be written and read", () => {
    const password = newPassword();
    vi.spyOn(fs, "writeFileSync").mockImplementationOnce(((target: number, data: Buffer) => {
      fs.writeSync(target, data, 0, Math.ceil(data.length / 2));
      throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    }) as unknown as typeof fs.writeFileSync);
    expect(() => vault.put(A, "password", password)).toThrow(AccountError);
    vi.restoreAllMocks();
    expect(vault.has(A)).toBe(false);
    vault.put(A, "password", password);
    expect(vault.get(A, "password").equals(password)).toBe(true);
  });
  it("never hands over a created account with a token the vault cannot seal", async () => {
    answer = { accountRef: "acct-1", token: "\u00e9".repeat(4_096) };
    const outcome = await new HttpAccountAdapter(origin).create(call());
    if (outcome.kind === "created" && outcome.token) expect(() => vault.put(T, "token", outcome.token!)).not.toThrow();
  });
});

describe("review: account-http-v1", () => {
  it("does not take a token from a status answer: the key alone, kept in plain in the registry and its backups, must not be a credential", async () => {
    status = 200; answer = { accountRef: "acct-1", token: "provider-token" };
    const outcome = await new HttpAccountAdapter(origin).status(KEY);
    expect(outcome.kind === "created" ? outcome.token : null).toBeNull();
  });
  it("keeps a second between calls to one origin also when three calls start together", async () => {
    const adapter = new HttpAccountAdapter(origin);
    await Promise.all([adapter.create(call()), adapter.create(call()), adapter.create(call())]);
    expect(seen).toHaveLength(3);
    expect(seen[1] - seen[0]).toBeGreaterThanOrEqual(950);
    expect(seen[2] - seen[1]).toBeGreaterThanOrEqual(950);
  });
  it("refuses IPv6 forms that carry an IPv4 address or reach a local translator", () => {
    expect(["::a00:1", "::7f00:1", "64:ff9b:1::a00:1", "2002:a00:1::1", "2001:0:a00:1::1", "100::1"].map(privateAddress))
      .toEqual([true, true, true, true, true, true]);
    expect(["2606:4700::1111", "2001:4860:4860::8888"].map(privateAddress)).toEqual([false, false]);
  });
});
