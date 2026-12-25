/** A writer lock the kernel drops when its holder dies (AP1f.2): an SQLite exclusive lock on a private
 * `<name>.db` file. A live holder is never displaced, also from another PID namespace on the same host,
 * and a second opening inside the same process is refused too. Unlike a recorded process number, it
 * survives reused process numbers (containers, reboots). The lock file is never deleted, so two
 * processes can never lock two different files of the same name. Local file systems only: a network
 * file system may not honour it. */
import fs from "node:fs";
import Database from "better-sqlite3";

/** Whether a live process holds this lock now (an owner command then queues its answer instead). */
export function lockHeld(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  try { takeWriterLock(file, () => { throw new Error(); }).close(); return false; } catch { return true; }
}
export function takeWriterLock(file: string, fail: () => never): Database.Database {
  const mask = process.umask(0o077);
  let db: Database.Database | undefined;
  try {
    const prior = fs.lstatSync(file, { throwIfNoEntry: false });
    if (prior && (!prior.isFile() || prior.nlink !== 1 || prior.uid !== process.getuid?.() || (prior.mode & 0o077))) fail();
    db = new Database(file, { timeout: 0 });
    db.pragma("locking_mode = EXCLUSIVE");
    db.pragma("journal_mode = OFF");
    db.exec("BEGIN EXCLUSIVE");
    db.exec("CREATE TABLE IF NOT EXISTS holder(id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER NOT NULL, sinceMs INTEGER NOT NULL)");
    db.prepare("INSERT OR REPLACE INTO holder VALUES (1, ?, ?)").run(process.pid, Date.now());
    db.exec("COMMIT");
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) fail();
    return db;
  } catch {
    try { db?.close(); } catch { /* Refused below. */ }
    return fail();
  } finally { process.umask(mask); }
}
