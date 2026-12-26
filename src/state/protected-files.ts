/** Private files of a protected service store: one owner, no group/other access, one link, fsynced.
 * Every check fails through the caller's own fixed refusal, so no path or system error escapes.
 * Used by the account registry (AC1). The closed AP1 store keeps its own copies of the same rules. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { absolute } from "./private-paths.js";
import { takeWriterLock } from "./writer-lock.js";

export const STOP_REQUEST = /^owner-stop\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const INBOX_FILE = /^[0-9]{15}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;

export function protectedFiles(fail: () => never) {
  const uid = () => process.getuid?.();
  function directory(dir: string): void {
    let real: string, stat: fs.Stats;
    try { real = fs.realpathSync(dir); stat = fs.lstatSync(dir); } catch { return fail(); }
    if (!absolute(dir) || real !== dir) fail();
    if (!stat.isDirectory() || stat.uid !== uid() || (stat.mode & 0o077)) fail();
  }
  function regular(file: string): void {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(file); } catch { return fail(); }
    if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o077) || stat.nlink !== 1) fail();
  }
  function syncDir(dir: string): void {
    const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  /** Creates `file` exclusively, or replaces it atomically through a fresh temporary name. */
  function privateWrite(file: string, content: string | Buffer, replace = false): void {
    const temporary = path.join(path.dirname(file), `.replace-${randomUUID()}`);
    const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      // These names are random or held under the service writer lock in an owner-only directory.
      // A rename publishes one complete single-link inode; link/unlink would leave a crash window.
      if (!replace && fs.lstatSync(file, { throwIfNoEntry: false })) fail();
      fs.renameSync(temporary, file);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
    syncDir(path.dirname(file));
  }
  function readPrivate(file: string, max = 4_096): Buffer {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
      // A name lookup itself can land on the replaced inode as rename unlinks it.
      let named: fs.Stats;
      try { named = fs.lstatSync(file); } catch { return fail(); }
      if (!named.isFile() || named.uid !== uid() || (named.mode & 0o077) ||
          (named.nlink !== 0 && named.nlink !== 1) || named.size > max) fail();
      if (named.nlink === 0) continue;
      let fd: number;
      try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return fail(); }
      try {
        const stat = fs.fstatSync(fd);
        // A fully written replacement may unlink this opened witness between open and fstat.
        // Never relax checks on it: reopen the current name and repeat every check, boundedly.
        if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o077) ||
            (stat.nlink !== 0 && stat.nlink !== 1) || stat.size > max) fail();
        if (stat.nlink === 0) continue;
        return fs.readFileSync(fd);
      } finally { fs.closeSync(fd); }
    }
    return fail();
  }
  const readText = (file: string, max = 4_096) => readPrivate(file, max).toString("utf8");
  function privateDirectory(dir: string): void {
    if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { mode: 0o700 }); syncDir(path.dirname(dir)); }
    directory(dir);
  }
  /** One live writer, also across processes (AP1f.2): the kernel-dropped lock on `<file>.db` is the
   * authority, so a reused process number after a kill never blocks a restart and a live holder is never
   * displaced. `<file>` itself only tells the owner which process holds it. Returns the lock to close. */
  function claim(file: string): Database.Database {
    const lock = takeWriterLock(`${file}.db`, fail);
    try {
      if (fs.existsSync(file)) { regular(file); fs.unlinkSync(file); }
      privateWrite(file, JSON.stringify({ pid: process.pid, host: os.hostname() }));
    } catch { lock.close(); fail(); }
    return lock;
  }
  /** Each stop request is its own file, so clearing the ones seen never clears one made at the same moment. */
  function requestStop(root: string): void {
    directory(root);
    privateWrite(path.join(root, `owner-stop.${randomUUID()}`), "stop\n");
  }
  function stopRequests(root: string): string[] {
    const found = fs.readdirSync(root).filter(name => STOP_REQUEST.test(name)).map(name => path.join(root, name));
    for (const file of found) if (readText(file) !== "stop\n") fail();
    return found;
  }
  /** Queues one JSON document for the service; needs no writer lock. */
  function queue(inbox: string, text: string): string {
    if (Buffer.byteLength(text) > 4_096) fail();
    privateDirectory(inbox);
    // In the order queued, also within one millisecond: a stamp after every waiting one.
    const last = fs.readdirSync(inbox).filter(each => INBOX_FILE.test(each)).reduce((most, each) => Math.max(most, Number(each.slice(0, 15))), 0);
    const name = `${String(Math.max(Date.now(), last + 1)).padStart(15, "0")}-${randomUUID()}.json`;
    const temporary = path.join(inbox, `.incoming-${randomUUID()}`);
    const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, path.join(inbox, name));
    syncDir(inbox);
    return name;
  }
  return { directory, regular, syncDir, privateWrite, readPrivate, readText, privateDirectory, claim, requestStop, stopRequests, queue };
}
