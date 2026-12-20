import { expect, it } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "../state/database.js";
import { claim } from "../approvals/queue.js";
import { approvalCommand as cli } from "../approvals/command.js";

it.each(["approve", "deny"])("%s only changes a pending row", action => {
  const dir = mkdtempSync(join(tmpdir(), "cli-"));
  const file = join(dir, "db");
  try {
    expect(() => cli(["pending", file])).toThrow();
    expect(existsSync(file)).toBe(false);
    const db = createDatabase(file);
    const { id } = claim(db.raw, "hire", "creator", "private");
    db.close();
    expect(cli(["pending", file])).toContain(id);
    expect(cli(["pending", file])).not.toContain("private");
    expect(() => cli([action, file, id, "extra"])).toThrow();
    expect(() => cli([action, file, "unknown"])).toThrow();
    cli([action, file, id]);
    expect(() => cli([action, file, id])).toThrow();
    expect(cli(["pending", file])).toBe("[]");
  } finally { rmSync(dir, { recursive: true }); }
});
