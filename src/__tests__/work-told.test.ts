/** What the model is told about its work tools must be true: "not implemented" in the description and in the instructions exactly for the
 * tools that answer so. E4d built run_work, and both texts went on saying the opposite (HANDOFF.md, 37.6). */
import http from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalCycle } from "../agent/local-cycle.js";
import { createLocalTools } from "../agent/local-tools.js";
import { saveNewLocalConfig } from "../config.js";
import { WORK_NAMES } from "../economy/work/views.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import type { LocalConfig } from "../types.js";

let db: ReturnType<typeof createDatabase>, home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "work-told-")); vi.stubEnv("HOME", home); db = createDatabase(":memory:"); });
afterEach(() => { db.close(); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

/** The work tools that answer that they are not built. */
async function unbuilt(tools: ReturnType<typeof createLocalTools>): Promise<string[]> {
  const args = (name: string) => name === "find_work" ? { source: "o0001" } : name === "assess_work" ? { ref: "r000001" } : {};
  const results = await tools.run(WORK_NAMES.map(name => ({ id: name, type: "function" as const, function: { name, arguments: JSON.stringify(args(name)) } })));
  return WORK_NAMES.filter((_, i) => JSON.parse(results[i].result).status === "not_implemented");
}

it("describes exactly the tools that are not built as not implemented", async () => {
  const tools = createLocalTools(db, getOrCreateLocalIdentity(db));
  const said = tools.definitions.map(each => each.function).filter(each => /not implemented/i.test(each.description ?? "")).map(each => each.name);
  expect(said).toEqual(await unbuilt(tools));
});

it("names exactly those in the instructions of a real local turn", async () => {
  let asked = "";
  const server = http.createServer((request, response) => {
    let body = ""; request.on("data", chunk => { body += String(chunk); });
    request.on("end", () => {
      asked = body;
      response.end(JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }, choices: [{ message: { role: "assistant", content: "Read." } }] }));
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    const { port } = server.address() as { port: number };
    const config: LocalConfig = { ...saveNewLocalConfig(), inferenceModel: "work-fixture", ollamaBaseUrl: `http://127.0.0.1:${port}` };
    expect((await createLocalCycle(config, db).runOnce()).status).toBe("recorded");
    const { messages } = JSON.parse(asked) as { messages: { role: string; content: string }[] };
    const clauses = (messages.find(each => each.role === "system")!.content.match(/[^.;]*not implemented/g) ?? []).join(" ");
    expect(WORK_NAMES.filter(name => clauses.includes(name))).toEqual(await unbuilt(createLocalTools(db, getOrCreateLocalIdentity(db))));
  } finally { server.closeAllConnections(); server.close(); }
});
