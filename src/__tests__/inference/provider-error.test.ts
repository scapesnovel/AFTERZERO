import { expect, it } from "vitest";
import { classifyFailure } from "../../inference/provider-error.js";

it("recognizes structured quota signals, not numbers or error text", () => {
  expect(classifyFailure({ status: 429 }).cooldown).toBe(true);
  expect(classifyFailure({ response: { status: 429 } }).cooldown).toBe(true);
  expect(classifyFailure({ status: 402, error: { code: "quota_exceeded" } }).cooldown).toBe(true);
  expect(classifyFailure({ code: "insufficient_quota" }).cooldown).toBe(true);
  expect(classifyFailure(new Error("429 insufficient_quota")).cooldown).toBe(false);
});

it("does not switch for authentication, billing or client errors", () => {
  for (const status of [400, 401, 403, 404]) {
    const result = classifyFailure({ status, code: "quota_exceeded", message: "private-429" });
    expect(result.cooldown || result.transient).toBe(false);
    expect(result.safe.message).not.toContain("private");
  }
  expect(classifyFailure({ status: 402 }).cooldown).toBe(false);
});

it("honors canonical HTTP dates and ignores malformed or past dates", () => {
  const date = new Date(Date.now() + 175_000).toUTCString();
  const result = classifyFailure({ status: 503, headers: new Headers({ "Retry-After": date }) });
  expect(result.retryAt).toBe(Date.parse(date));
  expect(result.cooldown).toBe(true);
  for (const value of ["0", "-3", "garbage", "4.2", "1e5", "9".repeat(30), new Date(0).toUTCString()]) {
    expect(classifyFailure({ status: 429, headers: { "retry-after": value } }).retryAt).toBeUndefined();
  }
});
