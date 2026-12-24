/** One wallet key and its creation time, sealed with the operator's 32-byte key file. Every sealed file
 * has the same exact size and is never replaced or removed here. Only the format is public. */
import { createCipheriv, createDecipheriv, randomBytes, randomFillSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PrivateKeyAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { syncPath } from "../state/checkpoint-archive.js";

const MAGIC = Buffer.from("AFTERZERO-WALLET\x01", "latin1");
const NONCE = 12;
const KEY = 32;
const TIME = 8;
const TAG = 16;
export const SEALED_BYTES = MAGIC.length + NONCE + KEY + TIME + TAG;

/** Whoever holds this can sign. It never leaves the operator's command. */
export interface OpenedWallet {
  readonly account: PrivateKeyAccount;
  readonly createdMs: number;
  readonly sealed: Buffer;
}

function open(plain: Buffer, sealed: Buffer): OpenedWallet {
  const createdMs = Number(plain.readBigUInt64BE(KEY));
  return { account: privateKeyToAccount(`0x${plain.toString("hex", 0, KEY)}`), createdMs, sealed };
}

export function newSealedWallet(operator: Buffer, createdMs: number): OpenedWallet {
  const plain = Buffer.alloc(KEY + TIME);
  try {
    randomFillSync(plain, 0, KEY);
    plain.writeBigUInt64BE(BigInt(createdMs), KEY);
    const nonce = randomBytes(NONCE);
    const cipher = createCipheriv("aes-256-gcm", operator, nonce, { authTagLength: TAG });
    cipher.setAAD(MAGIC);
    return open(plain, Buffer.concat([MAGIC, nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
  } finally { plain.fill(0); }
}

export function openSealed(sealed: Buffer, operator: Buffer): OpenedWallet {
  const decipher = createDecipheriv("aes-256-gcm", operator, sealed.subarray(MAGIC.length, MAGIC.length + NONCE),
    { authTagLength: TAG });
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(sealed.subarray(-TAG));
  const plain = decipher.update(sealed.subarray(MAGIC.length + NONCE, -TAG));
  try {
    decipher.final(); // Throws on a wrong key or a changed byte, before anything is used.
    return open(plain, sealed);
  } finally { plain.fill(0); }
}

/** Shape only. The content counts after it has been opened. */
export function readSealed(file: string): Buffer {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    const sealed = stat.isFile() && stat.size === SEALED_BYTES ? fs.readFileSync(fd) : undefined;
    if (sealed?.length !== SEALED_BYTES || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error("Not a sealed wallet");
    }
    return sealed;
  } finally { fs.closeSync(fd); }
}

/** Exclusive, durable and read back. After a failure the file stays: a key file is never deleted. */
export function writeSealed(file: string, sealed: Buffer): void {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, sealed);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  syncPath(path.dirname(file));
  if (!readSealed(file).equals(sealed)) throw new Error("The sealed wallet was not written correctly");
}
