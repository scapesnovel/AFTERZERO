/** A protected-files caller promises a fixed refusal, never private filesystem error text. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountError } from "../accounts/policy.js";
import { protectedFiles } from "../state/protected-files.js";
const files = protectedFiles(() => { throw new AccountError("fixed refusal"); });
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "private-refusal-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
function fixed(operation: () => unknown) {
  let failure: unknown;
  try { operation(); } catch (error) { failure = error; }
  expect(failure).toBeInstanceOf(AccountError);
  expect(String((failure as Error).message)).toBe("fixed refusal");
  expect(String(failure)).not.toContain(root);
}
it("normalizes a missing directory", () => { fixed(() => files.directory(path.join(root, "missing"))); });
it("normalizes a missing regular file", () => { fixed(() => files.regular(path.join(root, "missing"))); });
it("normalizes a file lost between stat and open", () => {
  const file = path.join(root, "witness"); fs.writeFileSync(file, "witness", { mode: 0o600 });
  vi.spyOn(fs, "openSync").mockImplementation(() => { throw Object.assign(new Error(`ENOENT ${file}`), { code: "ENOENT" }); });
  fixed(() => files.readPrivate(file));
});
