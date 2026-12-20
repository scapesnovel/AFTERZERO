import { expect, it } from "vitest";
import { authorize, requiresApproval } from "../approvals/policy-rule.js";
import { createDatabase } from "../state/database.js";
import { decide, pending } from "../approvals/queue.js";

it.each(["transfer_credits", "check_usdc_balance", "hire", "sign_contract", "form_entity",
  "regulated_activity", "read_credentials", "read_personal_data", "exec", "manage_dns",
  "fund_child", "x402_fetch", "create_business", "unknown"])("gates %s", name => {
  expect(requiresApproval(name, false)).toBe(true);
});

it("binds worker grants and fails closed on missing storage", () => {
  const db = createDatabase(":memory:");
  const request = (task: string) => authorize(db.raw, "exec", ["worker", task], { n: 1 });
  expect(request("a").error).toContain("pending");
  decide(db.raw, pending(db.raw)[0].id, "approve");
  expect(request("b").error).toContain("pending");
  expect(request("a").args).toEqual({ n: 1 });
  db.close();
  expect(request("a").error).toContain("unavailable");
});
