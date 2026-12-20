import Database from "better-sqlite3";
import { isAbsolute } from "node:path";
import { decide, pending } from "./queue.js";

export function approvalCommand(args: string[]): string {
  const [action, file, id] = args;
  if (!file || !isAbsolute(file) || (action === "pending" ? args.length !== 2 :
    (action !== "approve" && action !== "deny") || args.length !== 3 || !id)) {
    throw new Error("Usage: afterzero pending /absolute/db | approve|deny /absolute/db ID");
  }
  const db = new Database(file, { fileMustExist: true, readonly: action === "pending" });
  try {
    if (action === "pending") return JSON.stringify(pending(db), null, 2);
    if ((action !== "approve" && action !== "deny") || !decide(db, id, action)) throw new Error("No matching pending request");
    return action === "approve" ? "Approved for one retry" : "Denied";
  } finally {
    db.close();
  }
}
