/** A local identity has no signing capability. It can coexist with a wallet identity. */
import { randomUUID } from "node:crypto";
import type { AutomatonDatabase } from "../types.js";

export interface LocalIdentity {
  readonly id: string;
  readonly createdAt: string;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Read both keys in one snapshot. Status must not create or repair an identity. */
export function readLocalIdentity(db: Pick<AutomatonDatabase, "raw">): LocalIdentity | undefined {
  const rows = db.raw.prepare<[], { key: string; value: string }>(
    "SELECT key, value FROM identity WHERE key IN ('localId', 'localCreatedAt')",
  ).all();
  if (rows.length === 0) return undefined;

  const id = rows.find((row) => row.key === "localId")?.value;
  const createdAt = rows.find((row) => row.key === "localCreatedAt")?.value;
  if (
    typeof id !== "string" || !UUID_V4.test(id) ||
    typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt)) ||
    new Date(createdAt).toISOString() !== createdAt
  ) {
    throw new Error("Incomplete or invalid local identity. Inspect the state database before continuing.");
  }
  return { id, createdAt };
}

/** Serialize first use across connections; never replace an existing identity key. */
export function getOrCreateLocalIdentity(db: AutomatonDatabase): LocalIdentity {
  return db.raw.transaction(() => {
    const stored = readLocalIdentity(db);
    if (stored) return stored;

    const id = randomUUID();
    const createdAt = new Date().toISOString();
    db.raw.prepare(
      "INSERT INTO identity (key, value) VALUES ('localId', ?), ('localCreatedAt', ?)",
    ).run(id, createdAt);
    return { id, createdAt };
  }).immediate();
}
