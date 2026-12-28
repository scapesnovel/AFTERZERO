import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalTools } from "../agent/local-tools.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { WorkingMemoryManager } from "../memory/working.js";
import { createDatabase, getPolicyDecisions } from "../state/database.js";
import type { AutomatonDatabase, InferenceToolCall } from "../types.js";

let db: AutomatonDatabase;
let tools: ReturnType<typeof createLocalTools>;
const save = "save_local_note";
const list = "list_local_notes";

function call(name: string, args: unknown = {}): InferenceToolCall {
  return { type: "function", id: "fixture", function: { name, arguments: JSON.stringify(args) } };
}

beforeEach(() => {
  db = createDatabase(":memory:");
  tools = createLocalTools(db, getOrCreateLocalIdentity(db));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
});

afterEach(() => {
  const count = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  db.close();
  expect(count).toBe(0);
});

it("advertises twelve bounded tools and records policy decisions before note access", async () => {
  expect(tools.definitions.map((item) => item.function.name)).toEqual([save, list, "read_books", "read_wallet", "propose_entry", "propose_payment", "read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery"]);
  const [saved, read] = await tools.run([call(save, { content: "first note" }), call(list)]);
  expect(saved.error).toBeUndefined();
  expect(JSON.parse(read.result)).toEqual(["first note"]);
  expect(getPolicyDecisions(db.raw, { decision: "allow" })).toHaveLength(2);
});

it("cannot see other working memory or choose a different session", async () => {
  const memory = new WorkingMemoryManager(db.raw);
  memory.add({ sessionId: "default", contentType: "note", content: "unrelated" });
  const [first, denied] = await tools.run([call(list), call(list, { sessionId: "default" })]);
  expect(first.result).toBe("[]");
  expect(denied.error).toContain("Policy denied: LOCAL_NOTE_ARGUMENTS");
  expect(memory.getBySession("default")).toHaveLength(1);
});

it.each([
  {}, { content: "  " }, { content: 3 }, { content: "a".repeat(1001) }, { content: "x", path: "wallet.json" },
])("denies malformed write %# and does not store it", async (args) => {
  const [denied, read] = await tools.run([call(save, args), call(list)]);
  expect(denied.error).toContain("Policy denied: LOCAL_NOTE_ARGUMENTS");
  expect(denied.arguments).toEqual({});
  expect(read.result).toBe("[]");
  expect(getPolicyDecisions(db.raw, { decision: "deny" })).toHaveLength(1);
});

it("does not load other tools or let a model choose a worker or fallback", async () => {
  const names = ["exec", "read_file", "write_file", "transfer_credits", "spawn_child", "create_goal", "chat", "user_installed"];
  const results = await tools.run(names.map((name) => call(name, { value: "private fixture" })));
  expect(results).toHaveLength(names.length);
  for (const result of results) {
    expect(result.error).toMatch(/^Unknown tool/);
    expect(result.arguments).toEqual({});
  }
});

it("stops before any mutation for too many calls", async () => {
  await expect(tools.run(Array.from({ length: 11 }, () => call(save, { content: "a" })))).rejects.toThrow(/Too many/);
  expect((await tools.run([call(list)]))[0].result).toBe("[]");
});

it.each(["malformed", "null", "[]", "0", "x".repeat(8193)])("refuses invalid encoded arguments #%# before writing", async (args) => {
  const bad = call(list);
  bad.function.arguments = args;
  await expect(tools.run([call(save, { content: "would be stored" }), bad])).rejects.toThrow(/Invalid local tool/);
  expect((await tools.run([call(list)]))[0].result).toBe("[]");
});

it("limits note count and output length for the local identity only", async () => {
  for (let i = 0; i < 22; i++) await tools.run([call(save, { content: `note ${i}` })]);
  const [read] = await tools.run([call(list)]);
  expect(JSON.parse(read.result)).toEqual(Array.from({ length: 8 }, (_, i) => `note ${21-i}`));
  const sessionId = `local:${getOrCreateLocalIdentity(db).id}`;
  expect(new WorkingMemoryManager(db.raw).getBySession(sessionId)).toHaveLength(20);
});

it("does not report a successful write when working memory did not store it", async () => {
  db.raw.exec("CREATE TRIGGER discard BEFORE INSERT ON working_memory BEGIN SELECT RAISE(IGNORE); END;");
  const [write] = await tools.run([call(save, { content: "discard" })]);
  expect(write.error).toMatch(/could not be stored/);
  expect(write.result).toBe("");
});
