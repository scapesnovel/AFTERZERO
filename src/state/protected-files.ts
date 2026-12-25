/** Private files of a protected service store: one owner, no group/other access, one link, fsynced.
 * Every check fails through the caller's own fixed refusal, so no path or system error escapes.
 * Used by the account registry (AC1). The closed AP1 store keeps its own copies of the same rules. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { absolute } from "./private-paths.js";

export const STOP_REQUEST = /^owner-stop\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const INBOX_FILE = /^[0-9]{15}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;

export function protectedFiles(fail: () => never) {
  const uid = () => process.getuid?.();
  function directory(dir: string): void {
    if (!absolute(dir) || fs.realpathSync(dir) !== dir) fail();
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== uid() || (stat.mode & 0o077)) fail();
  }
  function regular(file: string): void {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o077) || stat.nlink !== 1) fail();
  }
  function syncDir(dir: string): void {
    const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  /** Creates `file` exclusively, or replaces it atomically through a fresh temporary name. */
  function privateWrite(file: string, content: string | Buffer, replace = false): void {
    const temporary = replace ? path.join(path.dirname(file), `.replace-${randomUUID()}`) : file;
    const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (replace) fs.renameSync(temporary, file);
    syncDir(path.dirname(file));
  }
  function readPrivate(file: string, max = 4_096): Buffer {
    regular(file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > max) fail();
      return fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
  }
  const readText = (file: string, max = 4_096) => readPrivate(file, max).toString("utf8");
  function privateDirectory(dir: string): void {
    if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { mode: 0o700 }); syncDir(path.dirname(dir)); }
    directory(dir);
  }
  /** One live writer, also across processes. A stale lock may be reclaimed only on the same host. */
  function claim(file: string): void {
    if (fs.existsSync(file)) {
      let lock: { pid?: unknown; host?: unknown };
      try { lock = JSON.parse(readText(file)) as typeof lock; } catch { return fail(); }
      if (typeof lock.pid !== "number" || !Number.isSafeInteger(lock.pid) || lock.pid <= 0 || lock.host !== os.hostname()) fail();
      try { process.kill(lock.pid as number, 0); fail(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") fail(); }
      fs.unlinkSync(file);
    }
    privateWrite(file, JSON.stringify({ pid: process.pid, host: os.hostname() }));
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
    const name = `${String(Date.now()).padStart(15, "0")}-${randomUUID()}.json`;
    const temporary = path.join(inbox, `.incoming-${randomUUID()}`);
    const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, path.join(inbox, name));
    syncDir(inbox);
    return name;
  }
  return { directory, regular, syncDir, privateWrite, readPrivate, readText, privateDirectory, claim, requestStop, stopRequests, queue };
}
