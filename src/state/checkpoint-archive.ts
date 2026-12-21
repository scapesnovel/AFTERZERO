/** Version 1, for Linux hosts. Only the format, random nonce and total size are
 * public. Decrypt into an unlinked private file; do not interpret a single
 * path, length or metadata field until authentication has succeeded. */
import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const MAGIC = Buffer.from("AFTERZERO\x01", "ascii");
const NONCE = 12;
const TAG = 16;
const MAX_BYTES = 1024 ** 3;
const MAX_INDEX = 4 * 1024 ** 2;
export const MAX_FILES = 16_384;

export interface SourceFile { name: string; file: string }
interface Entry { name: string; size: number; executable: boolean }

export function checkRelative(name: string): void {
  if (typeof name !== "string" || !name || Buffer.byteLength(name) > 1024 ||
      /[\\:\x00-\x1f\x7f\ufffd]/.test(name) || Buffer.from(name).toString() !== name) {
    throw new Error("Invalid checkpoint path");
  }
  const parts = name.split("/");
  if (parts.length > 48 || parts.some(p => !p || p === "." || p === ".." ||
      p.toLowerCase() === ".git" || Buffer.byteLength(p) > 255)) throw new Error("Unsafe checkpoint path");
}

function entriesOf(files: Entry[]): number {
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw new Error("Invalid checkpoint inventory");
  const names = new Set<string>();
  let size = 0;
  for (const entry of files) {
    checkRelative(entry.name);
    if (names.has(entry.name) || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
        typeof entry.executable !== "boolean") throw new Error("Inconsistent checkpoint inventory");
    names.add(entry.name);
    size += entry.size;
    if (size > MAX_BYTES) throw new Error("Checkpoint exceeds size limit");
  }
  return size;
}

export function regularFile(file: string): fs.Stats {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Expected a single regular file");
  return stat;
}

export function readCheckpointKey(file: string): Buffer {
  regularFile(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size !== 32 || (info.mode & 0o077) !== 0 ||
        info.uid !== process.getuid?.()) {
      throw new Error("Expected a private 32-byte checkpoint key owned by the operator");
    }
    return read(fd, 0, 32);
  } finally { fs.closeSync(fd); }
}

function read(fd: number, offset: number, size: number): Buffer {
  const bytes = Buffer.allocUnsafe(size);
  let used = 0;
  while (used < size) {
    const n = fs.readSync(fd, bytes, used, size - used, offset + used);
    if (!n) throw new Error("Incomplete checkpoint");
    used += n;
  }
  return bytes;
}

function copy(fd: number, offset: number, size: number, write: (chunk: Buffer) => void): void {
  while (size > 0) {
    const chunk = read(fd, offset, Math.min(size, 128 * 1024));
    write(chunk);
    offset += chunk.length;
    size -= chunk.length;
  }
}

export function syncPath(file: string): void {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** target must be outside state. Atomic link publication never replaces a
 * previous checkpoint, even if another invocation won the race. */
export function sealArchive(target: string, key: Buffer, meta: unknown, sources: SourceFile[]): void {
  const files = sources.map(({ name, file }) => {
    const info = regularFile(file);
    return { name, size: info.size, executable: !!(info.mode & 0o111) };
  });
  entriesOf(files);
  const index = Buffer.from(JSON.stringify({ meta, files }));
  if (index.length > MAX_INDEX) throw new Error("Checkpoint index too large");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(index.length);
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG });
  cipher.setAAD(MAGIC);
  const parent = path.dirname(target);
  const temp = fs.mkdtempSync(path.join(parent, ".afterzero-publish-"));
  const tmp = path.join(temp, "sealed");
  try {
    const out = fs.openSync(tmp, "wx", 0o600);
    try {
      const write = (chunk: Buffer) => fs.writeFileSync(out, chunk);
      write(MAGIC);
      write(nonce);
      write(cipher.update(size));
      write(cipher.update(index));
      for (const [i, source] of sources.entries()) {
        const fd = fs.openSync(source.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try {
          const before = fs.fstatSync(fd);
          if (!before.isFile() || before.nlink !== 1 || before.size !== files[i].size) throw new Error("State changed");
          copy(fd, 0, before.size, chunk => write(cipher.update(chunk)));
          if (fs.fstatSync(fd).ctimeMs !== before.ctimeMs) throw new Error("State changed");
        } finally { fs.closeSync(fd); }
      }
      write(cipher.final());
      write(cipher.getAuthTag());
      fs.fsyncSync(out);
    } finally { fs.closeSync(out); }
    fs.linkSync(tmp, target);
    syncPath(parent);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

function authenticate(file: string, key: Buffer, scratch: number): number {
  const first = MAGIC.length + NONCE;
  const length = regularFile(file).size;
  const dataBytes = length - first - TAG;
  if (dataBytes < 4 || dataBytes > MAX_BYTES + MAX_INDEX + 4) throw new Error("Invalid checkpoint size");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (!read(fd, 0, MAGIC.length).equals(MAGIC)) throw new Error("Unsupported checkpoint");
    const decipher = createDecipheriv("aes-256-gcm", key, read(fd, MAGIC.length, NONCE), { authTagLength: TAG });
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(read(fd, length - TAG, TAG));
    copy(fd, first, dataBytes, chunk => fs.writeFileSync(scratch, decipher.update(chunk)));
    fs.writeFileSync(scratch, decipher.final());
    return dataBytes;
  } finally { fs.closeSync(fd); }
}

/** Caller owns a new private stage and removes it on every exit. */
export function unpackArchive(file: string, key: Buffer, stage: string) {
  const scratch = path.join(stage, "plaintext");
  const fd = fs.openSync(scratch, "wx+", 0o600);
  try {
    fs.unlinkSync(scratch);
    const total = authenticate(file, key, fd);
    const size = read(fd, 0, 4).readUInt32BE();
    if (size > MAX_INDEX || size > total - 4) throw new Error("Invalid checkpoint index");
    const { meta, files }: { meta: unknown; files: Entry[] } = JSON.parse(read(fd, 4, size).toString());
    let offset = 4 + size;
    if (entriesOf(files) + offset !== total) throw new Error("Incomplete checkpoint inventory");
    const dir = path.join(stage, "payload");
    fs.mkdirSync(dir, { mode: 0o700 });
    for (const entry of files) {
      const target = path.join(dir, entry.name);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      const out = fs.openSync(target, "wx", entry.executable ? 0o700 : 0o600);
      try {
        copy(fd, offset, entry.size, chunk => fs.writeFileSync(out, chunk));
      } finally { fs.closeSync(out); }
      offset += entry.size;
    }
    return { dir, meta, names: files.map(f => f.name) };
  } finally { fs.closeSync(fd); }
}
