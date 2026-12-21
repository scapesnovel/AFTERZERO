/** Direct local operator actions. No stdin, destination path, workflow, or model surface. */
import fs from "node:fs";
import path from "node:path";
import { commandHint } from "../branding.js";
import { homeDir } from "../state-dir.js";
import { openEconomy } from "./command.js";
import { readTrial, runTrial, trialHistory } from "./trial.js";

export type TrialCommand = { action: "--trial" } & (
  | { operation: "history" }
  | { operation: "run"; revision: string }
  | { operation: "export"; attempt: number }
);

export function parseTrialCommand(options: readonly string[]): TrialCommand {
  const [operation = "history", value, revision] = options;
  const action = "--trial";
  if (operation === "history" && options.length <= 1) return { action, operation };
  if (operation === "run" && options.length === 3 && value === "retail:cleanup" && /^[a-f0-9]{64}$/.test(revision)) {
    return { action, operation, revision };
  }
  if (operation === "export" && options.length === 2 && /^[1-9]\d{0,2}$/.test(value) && Number(value) <= 256) {
    return { action, operation, attempt: Number(value) };
  }
  throw new Error(`Invalid trial command. See ${commandHint("--help")} and DOCUMENTATION.md.`);
}

/** Stage on the same filesystem, then publish the complete inode without replacing any name. */
function publish(attempt: number, bytes: Buffer): string {
  const home = homeDir();
  if (!path.isAbsolute(home) || !fs.lstatSync(home).isDirectory()) throw new Error();
  const file = `afterzero-trial-${attempt}.zip`;
  const dir = fs.mkdtempSync(path.join(home, ".afterzero-review-"));
  const staged = path.join(dir, "review.zip");
  try {
    const fd = fs.openSync(staged, "wx", 0o600);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (!fs.readFileSync(staged).equals(bytes)) throw new Error();
    fs.linkSync(staged, path.join(home, file));
    return file;
  } finally {
    fs.rmSync(staged, { force: true });
    fs.rmdirSync(dir);
  }
}

/** Only receipts and fixed diagnostics cross this boundary. A failed attempt is not success. */
export function runTrialCommand(command: TrialCommand) {
  try {
    const db = openEconomy(command.operation !== "run");
    try {
      switch (command.operation) {
        case "history": return { ok: true, output: trialHistory(db) };
        case "run": {
          const output = runTrial(db, command.revision);
          return { ok: output.receipt.outcome === "verified_for_review", output };
        }
        case "export": {
          const { receipt, archive } = readTrial(db, command.attempt);
          const file = publish(receipt.attempt, archive);
          return { ok: true, output: { file, sha256: receipt.archiveSha256, bytes: archive.length } };
        }
      }
    } finally { db.close(); }
  } catch {
    if (command.operation === "export") {
      throw new Error("Trial export refused. Check verified history, package integrity and unused HOME destination.");
    }
    if (command.operation === "history") throw new Error("Trial history requires a current local installation.");
    throw new Error("Trial refused. Check local state and history, then list opportunities and review the latest revision.");
  }
}
