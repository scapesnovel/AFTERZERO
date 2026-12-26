/** AC1: the trusted service's sealed credential vault. One private file per opaque handle, sealed with
 * AES-256-GCM under a separate 32-byte key file; the handle and kind are bound in as associated data.
 * Values never reach the registry, events, errors, logs, status, backups or the model. Root or whoever
 * administers the host can still read a running service's secrets: software cannot prevent that. */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readCheckpointKey } from "../state/checkpoint-archive.js";
import { absolute, external, privateHome } from "../state/private-paths.js";
import { protectedFiles } from "../state/protected-files.js";
import { accountRefusal } from "./policy.js";

const files = protectedFiles(accountRefusal);
const HANDLE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAGIC = Buffer.from("AZV1");
const MAX_SECRET = 4_096;
export type SecretKind = "password" | "token";

/** A generated password: random only, never derived from anyone's details. */
export function newPassword(): Buffer {
  return Buffer.from(randomBytes(24).toString("base64url"));
}
export class AccountVault {
  readonly #dir: string;
  readonly #key: Buffer;
  readonly #readOnly: boolean;
  #closed = false;
  /** `create` makes the vault directory on first installation only; opening never creates it otherwise. */
  constructor(dir: string, keyFile: string, options: { readonly create?: boolean; readonly readOnly?: boolean } = {}) {
    if (!absolute(dir) || !absolute(keyFile) || keyFile.startsWith(dir + path.sep) || (options.create && options.readOnly)) accountRefusal();
    let key: Buffer;
    try {
      external(dir, privateHome()); external(keyFile, privateHome());
      files.directory(path.dirname(dir));
      if (options.create && !fs.existsSync(dir)) { fs.mkdirSync(dir, { mode: 0o700 }); files.syncDir(path.dirname(dir)); }
      files.directory(dir);
      key = readCheckpointKey(keyFile);
      if (!options.readOnly) {
        // Only a trusted writer opening the vault sweeps unpublished leftovers. Owner status is
        // read-only and must never delete a currently active writer's temporary file.
        for (const name of fs.readdirSync(dir).filter(each => /^\.replace-[0-9a-f-]{36}$/.test(each))) {
          const temporary = path.join(dir, name); files.regular(temporary); fs.unlinkSync(temporary);
        }
        files.syncDir(dir);
      }
    } catch { accountRefusal(); }
    this.#key = key;
    this.#dir = dir;
    this.#readOnly = !!options.readOnly;
  }
  #file(handle: string): string {
    if (this.#closed || !HANDLE.test(handle)) accountRefusal();
    return path.join(this.#dir, `${handle}.sealed`);
  }
  has(handle: string): boolean { return fs.existsSync(this.#file(handle)); }
  /** Exclusive: a handle is written once, never replaced. */
  put(handle: string, kind: SecretKind, value: Buffer): void {
    if (this.#readOnly) accountRefusal();
    const file = this.#file(handle);
    if (!value.length || value.length > MAX_SECRET) accountRefusal();
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(`${handle}:${kind}`));
    const sealed = Buffer.concat([cipher.update(value), cipher.final()]);
    try { files.privateWrite(file, Buffer.concat([MAGIC, iv, cipher.getAuthTag(), sealed])); } catch { accountRefusal(); }
  }
  get(handle: string, kind: SecretKind): Buffer {
    const file = this.#file(handle);
    try {
      const data = files.readPrivate(file, MAX_SECRET + 64);
      if (data.length < 33 || !data.subarray(0, 4).equals(MAGIC)) accountRefusal();
      const decipher = createDecipheriv("aes-256-gcm", this.#key, data.subarray(4, 16));
      decipher.setAAD(Buffer.from(`${handle}:${kind}`));
      decipher.setAuthTag(data.subarray(16, 32));
      return Buffer.concat([decipher.update(data.subarray(32)), decipher.final()]);
    } catch { return accountRefusal(); }
  }
  /** Overwrites and deletes; a handle that is already gone is fine. Not proof against copies made earlier. */
  shred(handle: string): void {
    if (this.#readOnly) accountRefusal();
    const file = this.#file(handle);
    if (!fs.existsSync(file)) return;
    files.regular(file);
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
    try { fs.writeSync(fd, randomBytes(size), 0, size, 0); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.unlinkSync(file);
    files.syncDir(this.#dir);
  }
  handles(): string[] {
    if (this.#closed) accountRefusal();
    return fs.readdirSync(this.#dir).filter(name => name.endsWith(".sealed") && HANDLE.test(name.slice(0, -7))).map(name => name.slice(0, -7)).sort();
  }
  close(): void { this.#key.fill(0); this.#closed = true; }
}
