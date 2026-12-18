import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRuntimeConfig, resolvePath, saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";

let home: string;
let db: AutomatonDatabase;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-identity-"));
  vi.stubEnv("HOME", home);
  const config = saveNewLocalConfig();
  db = createDatabase(resolvePath(config.dbPath));
});

afterEach(() => {
  if (db.raw.open) db.close();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function rows() {
  return db.raw.prepare("SELECT * FROM identity ORDER BY key").all();
}

describe("wallet-free identity", () => {
  it("inspects a fresh database without writing anything", () => {
    expect(readLocalIdentity(db)).toBeUndefined();
    expect(rows()).toEqual([]);
  });

  it("creates exactly a UUID and a UTC timestamp, not a signer", () => {
    const before = Date.now();
    const value = getOrCreateLocalIdentity(db);
    expect(value.id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(Date.parse(value.createdAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(value.createdAt)).toBeLessThanOrEqual(Date.now());
    expect(Object.keys(value).sort()).toEqual(["createdAt", "id"]);
    expect(rows()).toEqual([
      { key: "localCreatedAt", value: value.createdAt },
      { key: "localId", value: value.id },
    ]);
    expect(getOrCreateLocalIdentity(db)).toEqual(value);
  });

  it("reopens the saved local profile with the same ID and creation time and no wallet", () => {
    const first = getOrCreateLocalIdentity(db);
    db.close();
    const config = loadRuntimeConfig();
    if (config?.backend !== "local") throw new Error("local profile missing");
    db = createDatabase(resolvePath(config.dbPath));
    expect(readLocalIdentity(db)).toEqual(first);
    expect(getOrCreateLocalIdentity(db)).toEqual(first);
    const files = fs.readdirSync(path.join(home, ".afterzero"));
    expect(files).toEqual(expect.arrayContaining(["automaton.json", "state.db"]));
    expect(files).not.toContain("wallet.json");
    expect(files).not.toContain("config.json");
  });

  it("does not share an ID between databases", () => {
    const other = createDatabase(":memory:");
    try {
      expect(getOrCreateLocalIdentity(db).id).not.toBe(getOrCreateLocalIdentity(other).id);
    } finally {
      other.close();
    }
  });

  it("observes a committed identity on another open connection without rewriting it", () => {
    const other = createDatabase(db.raw.name);
    try {
      const value = getOrCreateLocalIdentity(other);
      db.raw.pragma("query_only = ON");
      expect(readLocalIdentity(db)).toEqual(value);
      db.raw.pragma("query_only = OFF");
      const n = db.raw.prepare("SELECT total_changes() AS n");
      const before = n.get();
      expect(getOrCreateLocalIdentity(db)).toEqual(value);
      expect(n.get()).toEqual(before);
    } finally {
      other.close();
    }
  });

  it("does not borrow or overwrite legacy identity fields", () => {
    const stored = {
      address: "old-address", creator: "old-creator", chainType: "evm", createdAt: "old-time",
      automatonId: randomUUID(), sandbox: "sandbox", name: "test", conwayRegistrationStatus: "registered",
    };
    for (const [key, value] of Object.entries(stored)) db.setIdentity(key, value);
    expect(readLocalIdentity(db)).toBeUndefined();
    const local = getOrCreateLocalIdentity(db);
    expect(local.id).not.toBe(stored.automatonId);
    expect(local.createdAt).not.toBe(stored.createdAt);
    for (const [key, value] of Object.entries(stored)) expect(db.getIdentity(key)).toBe(value);
  });

  it("rolls back a failed creation so that a retry gets a complete pair", () => {
    db.raw.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON identity
      WHEN NEW.key = 'localCreatedAt' BEGIN SELECT RAISE(ABORT, 'fixture fault'); END;`);
    expect(() => getOrCreateLocalIdentity(db)).toThrow(/fixture fault/);
    expect(rows()).toEqual([]);
    db.raw.exec("DROP TRIGGER fail_second");
    expect(getOrCreateLocalIdentity(db)).toEqual(readLocalIdentity(db));
  });

  it.each([
    [undefined, new Date().toISOString()], [randomUUID(), undefined], ["", ""],
    ["not-an-id", new Date().toISOString()], [randomUUID(), "not-a-date"],
    [randomUUID(), "2026-02-30T00:00:00.000Z"],
  ])("stops on an incomplete or malformed identity #%# without replacing it", (id, time) => {
    if (id !== undefined) db.setIdentity("localId", id);
    if (time !== undefined) db.setIdentity("localCreatedAt", time);
    const snapshot = rows();
    expect(() => readLocalIdentity(db)).toThrow(/invalid local identity/);
    expect(() => getOrCreateLocalIdentity(db)).toThrow(/invalid local identity/);
    expect(rows()).toEqual(snapshot);
  });
});
