/** The protected registry of the owner's limits (E4c.2): numbered limits that never change, the owner's switch, the jobs AFTERZERO
 * took under them, and what became of their results. It runs as the service's own user, never the model's, outside the model's home, with AC1's rules: private
 * single-link files, one live writer, FULL sync and a witness kept elsewhere. Missing, damaged or rolled-back history stops
 * everything and is never replaced. The limits are checked here once more at the moment a job is taken, so that no mistake outside
 * goes past them. Nothing here reads a source, does work, sends or pays, and no tool or command reaches it. */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { absolute, external, privateHome } from "../../state/private-paths.js";
import { protectedFiles } from "../../state/protected-files.js";
import {
  isDecided, nextHours, openHours, parseWorkPolicy, pastLimit, policySha256, policyText, type Decided, type PastLimit, type WorkPolicy,
} from "./policy.js";
import type { Judgment, Memory } from "./judge.js";
import { deliveriesOf, deliveryDigest, DELIVERY_FIELDS, KEEP_MS, type Delivery, type WithdrawReason } from "./delivery-records.js";
import { MAX_LEFT, MAX_TRIES, SENDING_FIELDS, sendingDigest, sendingsOf, type DeliveryEvent, type Outcome, type Sending } from "./sending-records.js";
import { digest, executionDigest, executionsOf, EXECUTION_FIELDS, REMOVED, restDigest, type Execution, type ExecutionBinding, type ExecutionReason } from "./execution-records.js";
import { sha256 } from "./store.js";

export class WorkRegistryError extends Error {}
export function workRefusal(): never {
  throw new WorkRegistryError("Paid work is withheld. Check the protected owner status before going on: it names every package that may be on its way. Nothing was paid.");
}
const files = protectedFiles(workRefusal);

/** Where the registry and its witness lie, and the user the model runs as. */
export interface Place { readonly root: string; readonly witness: string; readonly modelUid: number }
/** Why it is off. Only the owner's `enable` turns it on. */
const OFF = ["new", "stopped", "new_limits", "restored"] as const, ENDED = ["expired", "cancelled", "new_limits", "restored"] as const;
export type Off = typeof OFF[number];
export type Ended = typeof ENDED[number];
export interface Taken {
  readonly id: number;
  /** The numbered limits it was taken under. */
  readonly policy: number;
  readonly ref: string; readonly revision: number; readonly source: string; readonly minutes: number; readonly netCents: number;
  readonly dueMs: number | null; readonly basisSha256: string;
  /** The hours it belongs to. It ends with them. */
  readonly startMs: number; readonly endMs: number;
  readonly takenMs: number;
  readonly state: "active" | Ended | "completed" | "failed"; readonly endedMs: number | null;
}
/** A package that arrived, with what came of it since. `answer`: the customer's first one. `paid`: the one transfer that paid for it. */
export type Arrived = Sending & { readonly netCents: number; readonly answer: "accepted" | "rejected" | null; readonly paid: string | null };
/** A finished job whose result is still here: its request by the source's own number, how it was packed last, and what is known of its sending. */
export interface Waiting { readonly execution: number; readonly doneMs: number; readonly job: Taken; readonly request: string | null; readonly packed: Delivery | null; readonly sending: Sending | null }
/** A job that AFTERZERO itself found in order at a source: what that rests on, and its request by the source's own number. */
export interface Seen { readonly basis: string; readonly request: string }
export type Answer = { readonly taken: readonly Taken[] } | { readonly withheld: Off | "clock" | "log_full" | "no_limits" | "closed" | "places" | "time" | "cancelled" | "active" | PastLimit; readonly ref: string | null };

const FILE = "work.db", LOCK = "writer.lock", MINUTE = 60_000;
const UNPUBLISHED = /^\.replace-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIXED = ["id", "policy", "ref", "revision", "source", "minutes", "netCents", "dueMs", "basisSha256", "startMs", "endMs", "takenMs"] as const;
const SAME = `(${[...FIXED, "sha256"].map(name => `NEW.${name}`).join(", ")}) IS (${[...FIXED, "sha256"].map(name => `OLD.${name}`).join(", ")})`;
/** For the guards of version 6: the last step of this result's sending, and whether no other may follow, because three may have left this machine or
 * there were twenty tries. Never edited, like the versions. */
const LAST = "(SELECT state FROM sendings WHERE execution = NEW.execution ORDER BY sequence DESC LIMIT 1)";
const SPENT = `(SELECT count(*) FILTER (WHERE state = 'sending') > 19 OR count(*) FILTER (WHERE state = 'sending') - count(*) FILTER (WHERE reason IS 'not_sent') > 2 FROM sendings WHERE execution = NEW.execution)`;
/** Each version adds to the one before it and is never edited once it is on `main`. What a later one may widen (reasons and states) stands in
 * the triggers, not in the tables. */
export const REGISTRY_VERSIONS: readonly string[] = [`
  CREATE TABLE meta(id INTEGER PRIMARY KEY CHECK (id = 1), store TEXT NOT NULL, modelUid INTEGER NOT NULL, generation INTEGER NOT NULL,
    off TEXT, lastMs INTEGER NOT NULL) STRICT;
  CREATE TABLE policies(number INTEGER PRIMARY KEY, policy TEXT NOT NULL, sha256 TEXT NOT NULL, setMs INTEGER NOT NULL) STRICT;
  CREATE TABLE taken(id INTEGER PRIMARY KEY, policy INTEGER NOT NULL REFERENCES policies(number), ref TEXT NOT NULL, revision INTEGER NOT NULL,
    source TEXT NOT NULL, minutes INTEGER NOT NULL CHECK (minutes > 0), netCents INTEGER NOT NULL, dueMs INTEGER, basisSha256 TEXT NOT NULL,
    startMs INTEGER NOT NULL, endMs INTEGER NOT NULL, takenMs INTEGER NOT NULL, sha256 TEXT NOT NULL,
    state TEXT NOT NULL, endedMs INTEGER, CHECK ((state = 'active') = (endedMs IS NULL))) STRICT;
  CREATE UNIQUE INDEX taken_active ON taken(ref) WHERE state = 'active';
  CREATE TRIGGER policies_next BEFORE INSERT ON policies WHEN NEW.number IS NOT (SELECT coalesce(max(number), 0) + 1 FROM policies)
    BEGIN SELECT RAISE(ABORT, 'limits are numbered in order'); END;
  CREATE TRIGGER policies_fixed BEFORE UPDATE ON policies BEGIN SELECT RAISE(ABORT, 'limits never change'); END;
  CREATE TRIGGER policies_kept BEFORE DELETE ON policies BEGIN SELECT RAISE(ABORT, 'limits are kept'); END;
  CREATE TRIGGER taken_next BEFORE INSERT ON taken WHEN NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM taken) OR NEW.state IS NOT 'active'
      OR NEW.policy IS NOT (SELECT max(number) FROM policies) OR EXISTS (SELECT 1 FROM taken WHERE ref = NEW.ref AND state IN ('active', 'cancelled'))
    BEGIN SELECT RAISE(ABORT, 'job cannot be taken'); END;
  CREATE TRIGGER taken_ends BEFORE UPDATE ON taken WHEN OLD.state IS NOT 'active' OR NEW.state NOT IN ('expired', 'cancelled', 'new_limits', 'restored')
      OR (${[...FIXED, "sha256"].map(name => `NEW.${name}`).join(", ")}) IS NOT (${[...FIXED, "sha256"].map(name => `OLD.${name}`).join(", ")})
    BEGIN SELECT RAISE(ABORT, 'a job ends once'); END;
  CREATE TRIGGER taken_kept BEFORE DELETE ON taken BEGIN SELECT RAISE(ABORT, 'jobs are kept'); END;
  PRAGMA user_version = 1;`, `
  CREATE TABLE judged(id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, judgment TEXT NOT NULL, atMs INTEGER NOT NULL, sha256 TEXT NOT NULL) STRICT;
  CREATE TRIGGER judged_next BEFORE INSERT ON judged WHEN NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM judged)
      OR EXISTS (SELECT 1 FROM judged WHERE key = NEW.key) BEGIN SELECT RAISE(ABORT, 'words are judged once'); END;
  CREATE TRIGGER judged_fixed BEFORE UPDATE ON judged BEGIN SELECT RAISE(ABORT, 'judgments never change'); END;
  CREATE TRIGGER judged_kept BEFORE DELETE ON judged BEGIN SELECT RAISE(ABORT, 'judgments are kept'); END;
  DROP TRIGGER taken_ends;
  CREATE TRIGGER taken_ends BEFORE UPDATE ON taken WHEN OLD.state IS 'cancelled' OR NEW.state NOT IN ('expired', 'cancelled', 'new_limits', 'restored')
      OR (OLD.state IS NOT 'active' AND NEW.state IS NOT 'cancelled') OR NOT ${SAME}
    BEGIN SELECT RAISE(ABORT, 'a job ends once'); END;
  PRAGMA user_version = 2;`, `
  CREATE TABLE seen(id INTEGER PRIMARY KEY, basis TEXT NOT NULL UNIQUE, request TEXT NOT NULL, atMs INTEGER NOT NULL, sha256 TEXT NOT NULL) STRICT;
  CREATE TRIGGER seen_next BEFORE INSERT ON seen WHEN NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM seen)
      OR EXISTS (SELECT 1 FROM seen WHERE basis = NEW.basis) BEGIN SELECT RAISE(ABORT, 'a job is seen once'); END;
  CREATE TRIGGER seen_fixed BEFORE UPDATE ON seen BEGIN SELECT RAISE(ABORT, 'what was seen never changes'); END;
  CREATE TRIGGER seen_kept BEFORE DELETE ON seen BEGIN SELECT RAISE(ABORT, 'what was seen is kept'); END;
  CREATE TABLE unanswered(id INTEGER PRIMARY KEY, key TEXT NOT NULL, atMs INTEGER NOT NULL, sha256 TEXT NOT NULL) STRICT;
  CREATE INDEX unanswered_key ON unanswered(key);
  CREATE TRIGGER unanswered_next BEFORE INSERT ON unanswered WHEN NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM unanswered)
    BEGIN SELECT RAISE(ABORT, 'questions are numbered in order'); END;
  CREATE TRIGGER unanswered_fixed BEFORE UPDATE ON unanswered BEGIN SELECT RAISE(ABORT, 'questions never change'); END;
  CREATE TRIGGER unanswered_kept BEFORE DELETE ON unanswered BEGIN SELECT RAISE(ABORT, 'questions are kept'); END;
  CREATE VIEW jobs AS SELECT taken.id, taken.ref, taken.state, taken.startMs, taken.endMs, seen.request FROM taken LEFT JOIN seen ON seen.basis = taken.basisSha256;
  DROP TRIGGER taken_next;
  CREATE TRIGGER taken_next BEFORE INSERT ON taken WHEN NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM taken) OR NEW.state IS NOT 'active'
      OR NEW.policy IS NOT (SELECT max(number) FROM policies) OR EXISTS (SELECT 1 FROM taken WHERE ref = NEW.ref AND state = 'active')
      OR EXISTS (SELECT 1 FROM jobs LEFT JOIN seen AS mine ON mine.basis = NEW.basisSha256 WHERE jobs.state = 'cancelled' AND
        iif(jobs.request IS NULL OR mine.request IS NULL, jobs.ref = NEW.ref, jobs.request = mine.request))
    BEGIN SELECT RAISE(ABORT, 'job cannot be taken'); END;
  PRAGMA user_version = 3;`, `
  CREATE TABLE executions(
    sequence INTEGER PRIMARY KEY CHECK(sequence BETWEEN 1 AND 100000), taken_id INTEGER NOT NULL REFERENCES taken(id),
    attempt INTEGER NOT NULL CHECK(attempt > 0), owner TEXT NOT NULL CHECK(length(owner) BETWEEN 1 AND 100),
    epoch TEXT NOT NULL CHECK(length(epoch) = 64 AND epoch NOT GLOB '*[^0-9a-f]*'),
    revision INTEGER NOT NULL CHECK(revision > 0), last_step INTEGER NOT NULL CHECK(last_step > 0),
    basis_sha256 TEXT NOT NULL CHECK(length(basis_sha256) = 64 AND basis_sha256 NOT GLOB '*[^0-9a-f]*'),
    capability_sha256 TEXT NOT NULL CHECK(length(capability_sha256) = 64 AND capability_sha256 NOT GLOB '*[^0-9a-f]*'),
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256) = 64 AND input_sha256 NOT GLOB '*[^0-9a-f]*'),
    state TEXT NOT NULL, reason TEXT, result_sha256 TEXT, payload TEXT,
    at_ms INTEGER NOT NULL CHECK(at_ms >= 0), previous_sha256 TEXT,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    CHECK((state = 'running' AND reason IS NULL AND result_sha256 IS NULL AND payload IS NULL) OR
      (state = 'verified' AND reason IS NULL AND result_sha256 IS NOT NULL AND length(result_sha256) = 64 AND result_sha256 NOT GLOB '*[^0-9a-f]*' AND
        payload IS NOT NULL AND length(CAST(payload AS BLOB)) <= 1048576 AND json_valid(payload)) OR
      (state = 'failed' AND reason IS NOT NULL AND reason IN ('producer_failed','verification_failed') AND result_sha256 IS NULL AND payload IS NULL) OR
      (state = 'interrupted' AND reason IS NOT NULL AND reason IN ('stage_away','stopped','binding_changed','hours_closed','deadline','restored','process_lost')
        AND result_sha256 IS NULL AND payload IS NULL))
  ) STRICT;
  CREATE TRIGGER execution_next BEFORE INSERT ON executions WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM executions) OR
    NEW.previous_sha256 IS NOT (SELECT sha256 FROM executions ORDER BY sequence DESC LIMIT 1) OR
    NEW.basis_sha256 IS NOT (SELECT basisSha256 FROM taken WHERE id = NEW.taken_id) OR
    (NEW.state = 'running' AND (
      (SELECT state FROM taken WHERE id = NEW.taken_id) IS NOT 'active' OR
      NEW.attempt IS NOT (SELECT coalesce(max(attempt),0)+1 FROM executions WHERE taken_id = NEW.taken_id) OR
      EXISTS (SELECT 1 FROM executions WHERE taken_id = NEW.taken_id AND state IN ('verified','failed')) OR
      (SELECT state FROM executions WHERE taken_id = NEW.taken_id ORDER BY sequence DESC LIMIT 1) = 'running')) OR
    (NEW.state != 'running' AND NOT EXISTS (
      SELECT 1 FROM executions e WHERE e.sequence = (SELECT max(sequence) FROM executions WHERE taken_id = NEW.taken_id)
        AND e.state = 'running' AND e.attempt = NEW.attempt AND e.owner = NEW.owner AND e.epoch = NEW.epoch
        AND e.revision = NEW.revision AND e.last_step = NEW.last_step AND e.basis_sha256 = NEW.basis_sha256
        AND e.capability_sha256 = NEW.capability_sha256 AND e.input_sha256 = NEW.input_sha256))
    BEGIN SELECT RAISE(ABORT, 'invalid execution transition'); END;
  CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions BEGIN SELECT RAISE(ABORT, 'executions never change'); END;
  CREATE TRIGGER execution_kept BEFORE DELETE ON executions BEGIN SELECT RAISE(ABORT, 'executions are kept'); END;
  DROP TRIGGER taken_ends;
  CREATE TRIGGER taken_ends BEFORE UPDATE ON taken WHEN NOT ${SAME} OR
    NEW.state NOT IN ('expired','cancelled','new_limits','restored','completed','failed') OR
    (NEW.state IN ('completed','failed') AND (OLD.state IS NOT 'active' OR NOT EXISTS (
      SELECT 1 FROM executions WHERE sequence = (SELECT max(sequence) FROM executions WHERE taken_id = OLD.id)
        AND state = iif(NEW.state = 'completed','verified','failed')))) OR
    (NEW.state NOT IN ('completed','failed') AND (OLD.state IS 'cancelled' OR (OLD.state IS NOT 'active' AND NEW.state IS NOT 'cancelled')))
    BEGIN SELECT RAISE(ABORT, 'a job ends once'); END;
  DROP TRIGGER taken_next;
  CREATE TRIGGER taken_next BEFORE INSERT ON taken WHEN NEW.id IS NOT (SELECT coalesce(max(id),0)+1 FROM taken) OR NEW.state IS NOT 'active'
    OR NEW.policy IS NOT (SELECT max(number) FROM policies) OR EXISTS (SELECT 1 FROM taken WHERE ref = NEW.ref AND state = 'active')
    OR EXISTS (SELECT 1 FROM taken WHERE basisSha256 = NEW.basisSha256 AND state IN ('completed','failed'))
    OR EXISTS (SELECT 1 FROM jobs LEFT JOIN seen AS mine ON mine.basis = NEW.basisSha256 WHERE jobs.state = 'cancelled' AND
      iif(jobs.request IS NULL OR mine.request IS NULL, jobs.ref = NEW.ref, jobs.request = mine.request))
    BEGIN SELECT RAISE(ABORT, 'job cannot be taken'); END;
  PRAGMA user_version = 4;`, `
  CREATE TABLE deliveries(
    sequence INTEGER PRIMARY KEY CHECK(sequence BETWEEN 1 AND 100000), taken_id INTEGER NOT NULL REFERENCES taken(id),
    execution INTEGER NOT NULL REFERENCES executions(sequence), state TEXT NOT NULL, reason TEXT, recipient TEXT CHECK(recipient IS NULL OR length(recipient) = 70),
    ad_sha256 TEXT CHECK(ad_sha256 IS NULL OR (length(ad_sha256) = 64 AND ad_sha256 NOT GLOB '*[^0-9a-f]*')),
    package_sha256 TEXT CHECK(package_sha256 IS NULL OR (length(package_sha256) = 64 AND package_sha256 NOT GLOB '*[^0-9a-f]*')),
    package_bytes INTEGER CHECK(package_bytes IS NULL OR package_bytes BETWEEN 1 AND 1048576),
    rest_sha256 TEXT CHECK(rest_sha256 IS NULL OR (length(rest_sha256) = 64 AND rest_sha256 NOT GLOB '*[^0-9a-f]*')),
    at_ms INTEGER NOT NULL CHECK(at_ms >= 0), previous_sha256 TEXT, sha256 TEXT NOT NULL CHECK(length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*')
  ) STRICT;
  CREATE INDEX deliveries_execution ON deliveries(execution);
  CREATE TRIGGER delivery_next BEFORE INSERT ON deliveries WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM deliveries) OR
    NEW.previous_sha256 IS NOT (SELECT sha256 FROM deliveries ORDER BY sequence DESC LIMIT 1) OR
    NOT EXISTS (SELECT 1 FROM executions WHERE sequence = NEW.execution AND taken_id = NEW.taken_id AND state = 'verified') OR
    EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND state = 'withdrawn') OR
    NOT ((NEW.state = 'packed' AND NEW.reason IS NULL AND NEW.rest_sha256 IS NULL AND NEW.ad_sha256 IS NOT NULL AND
        NEW.package_sha256 IS NOT NULL AND NEW.package_bytes IS NOT NULL AND NEW.recipient IS NOT NULL AND
        (SELECT state FROM taken WHERE id = NEW.taken_id) IS 'completed' AND
        NEW.recipient IS (SELECT request FROM seen WHERE basis = (SELECT basisSha256 FROM taken WHERE id = NEW.taken_id)) AND
        NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND ad_sha256 IS NOT NEW.ad_sha256)) OR
      (NEW.state = 'withdrawn' AND NEW.reason IS NOT NULL AND NEW.reason IN ('cancelled','too_late','kept_too_long','room') AND NEW.rest_sha256 IS NOT NULL AND
        coalesce(NEW.recipient, NEW.ad_sha256, NEW.package_sha256, NEW.package_bytes) IS NULL AND
        (NEW.reason != 'cancelled' OR (SELECT state FROM taken WHERE id = NEW.taken_id) IS 'cancelled')))
    BEGIN SELECT RAISE(ABORT, 'invalid delivery step'); END;
  CREATE TRIGGER delivery_fixed BEFORE UPDATE ON deliveries BEGIN SELECT RAISE(ABORT, 'deliveries never change'); END;
  CREATE TRIGGER delivery_kept BEFORE DELETE ON deliveries BEGIN SELECT RAISE(ABORT, 'deliveries are kept'); END;
  DROP TRIGGER execution_fixed;
  CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions WHEN NOT (OLD.state = 'verified' AND NEW.payload IS '{"removed":true}' AND
    OLD.payload IS NOT NEW.payload AND EXISTS (SELECT 1 FROM deliveries WHERE execution = OLD.sequence AND rest_sha256 IS NOT NULL) AND
    NEW.sequence IS OLD.sequence AND NEW.taken_id IS OLD.taken_id AND NEW.attempt IS OLD.attempt AND NEW.owner IS OLD.owner AND
    NEW.epoch IS OLD.epoch AND NEW.revision IS OLD.revision AND NEW.last_step IS OLD.last_step AND
    NEW.basis_sha256 IS OLD.basis_sha256 AND NEW.capability_sha256 IS OLD.capability_sha256 AND NEW.input_sha256 IS OLD.input_sha256 AND
    NEW.state IS OLD.state AND NEW.reason IS OLD.reason AND NEW.result_sha256 IS OLD.result_sha256 AND NEW.at_ms IS OLD.at_ms AND
    NEW.previous_sha256 IS OLD.previous_sha256 AND NEW.sha256 IS OLD.sha256)
    BEGIN SELECT RAISE(ABORT, 'executions never change'); END;
  PRAGMA user_version = 5;`, `
  CREATE INDEX deliveries_recipient ON deliveries(recipient);
  CREATE TABLE sendings(
    sequence INTEGER PRIMARY KEY CHECK(sequence BETWEEN 1 AND 100000), taken_id INTEGER NOT NULL REFERENCES taken(id),
    execution INTEGER NOT NULL REFERENCES executions(sequence), state TEXT NOT NULL, reason TEXT, recipient TEXT NOT NULL CHECK(length(recipient) = 70),
    package_sha256 TEXT NOT NULL CHECK(length(package_sha256) = 64 AND package_sha256 NOT GLOB '*[^0-9a-f]*'), package_bytes INTEGER NOT NULL CHECK(package_bytes BETWEEN 1 AND 1048576),
    receipt_sha256 TEXT CHECK(receipt_sha256 IS NULL OR (length(receipt_sha256) = 64 AND receipt_sha256 NOT GLOB '*[^0-9a-f]*')),
    payer TEXT CHECK(payer IS NULL OR (length(payer) = 42 AND substr(payer, 1, 2) = '0x' AND substr(payer, 3) NOT GLOB '*[^0-9a-f]*')),
    cents INTEGER CHECK(cents IS NULL OR cents BETWEEN 1 AND 999999999),
    payment TEXT UNIQUE CHECK(payment IS NULL OR (length(payment) BETWEEN 68 AND 76 AND substr(payment, 1, 2) = '0x' AND substr(payment, 3, 64) NOT GLOB '*[^0-9a-f]*' AND
      substr(payment, 67, 1) = ':' AND substr(payment, 68) NOT GLOB '*[^0-9]*' AND (length(payment) = 68 OR substr(payment, 68, 1) != '0'))),
    at_ms INTEGER NOT NULL CHECK(at_ms >= 0), previous_sha256 TEXT, sha256 TEXT NOT NULL CHECK(length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*')
  ) STRICT;
  CREATE INDEX sendings_execution ON sendings(execution);
  CREATE INDEX sendings_recipient ON sendings(recipient);
  CREATE TRIGGER sending_next BEFORE INSERT ON sendings WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM sendings) OR
    NEW.previous_sha256 IS NOT (SELECT sha256 FROM sendings ORDER BY sequence DESC LIMIT 1) OR
    EXISTS (SELECT 1 FROM sendings WHERE recipient = NEW.recipient AND execution IS NOT NEW.execution) OR
    NOT EXISTS (SELECT 1 FROM deliveries WHERE sequence = (SELECT max(sequence) FROM deliveries WHERE execution = NEW.execution AND state = 'packed') AND
      taken_id = NEW.taken_id AND recipient = NEW.recipient AND package_sha256 = NEW.package_sha256 AND package_bytes = NEW.package_bytes) OR
    (NEW.receipt_sha256 IS NULL) = (NEW.state IN ('delivered','refused','accepted','rejected')) OR (NEW.payment IS NULL) = (NEW.state = 'paid') OR
    (NEW.payer IS NULL) != (NEW.cents IS NULL) OR (NEW.payer IS NOT NULL AND NEW.state NOT IN ('delivered','paid')) OR
    NOT coalesce(CASE NEW.state
      WHEN 'sending' THEN NEW.reason IS NULL AND coalesce(${LAST}, 'absent') = 'absent' AND NOT ${SPENT} AND
        (SELECT state FROM taken WHERE id = NEW.taken_id) = 'completed' AND coalesce(NEW.at_ms < (SELECT dueMs FROM taken WHERE id = NEW.taken_id), 1) AND
        NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND state = 'withdrawn')
      WHEN 'absent' THEN NEW.reason IN ('not_sent','not_there') AND ${LAST} = 'sending'
      WHEN 'delivered' THEN (NEW.reason IS NULL OR NEW.reason = 'other_package') AND ${LAST} IN ('sending','absent')
      WHEN 'refused' THEN NEW.reason IS NULL AND ${LAST} IN ('sending','absent')
      WHEN 'paid' THEN NEW.reason IS NULL AND NEW.cents = (SELECT netCents FROM taken WHERE id = NEW.taken_id) AND
        NEW.payer = (SELECT payer FROM sendings WHERE execution = NEW.execution AND state = 'delivered') AND
        NOT EXISTS (SELECT 1 FROM sendings WHERE execution = NEW.execution AND state = 'paid')
      ELSE NEW.state IN ('accepted','rejected') AND NEW.reason IS NULL AND EXISTS (SELECT 1 FROM sendings WHERE execution = NEW.execution AND state = 'delivered') AND
        NOT EXISTS (SELECT 1 FROM sendings WHERE execution = NEW.execution AND state IN ('accepted','rejected')) END, 0)
    BEGIN SELECT RAISE(ABORT, 'invalid sending step'); END;
  CREATE TRIGGER sending_fixed BEFORE UPDATE ON sendings BEGIN SELECT RAISE(ABORT, 'sendings never change'); END;
  CREATE TRIGGER sending_kept BEFORE DELETE ON sendings BEGIN SELECT RAISE(ABORT, 'sendings are kept'); END;
  DROP TRIGGER delivery_next;
  CREATE TRIGGER delivery_next BEFORE INSERT ON deliveries WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM deliveries) OR
    NEW.previous_sha256 IS NOT (SELECT sha256 FROM deliveries ORDER BY sequence DESC LIMIT 1) OR
    NOT EXISTS (SELECT 1 FROM executions WHERE sequence = NEW.execution AND taken_id = NEW.taken_id AND state = 'verified') OR
    EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND state = 'withdrawn') OR
    NOT ((NEW.state = 'packed' AND NEW.reason IS NULL AND NEW.rest_sha256 IS NULL AND NEW.ad_sha256 IS NOT NULL AND
        NEW.package_sha256 IS NOT NULL AND NEW.package_bytes IS NOT NULL AND NEW.recipient IS NOT NULL AND
        (SELECT state FROM taken WHERE id = NEW.taken_id) IS 'completed' AND
        NEW.recipient IS (SELECT request FROM seen WHERE basis = (SELECT basisSha256 FROM taken WHERE id = NEW.taken_id)) AND
        NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND ad_sha256 IS NOT NEW.ad_sha256) AND
        NOT EXISTS (SELECT 1 FROM sendings WHERE recipient = NEW.recipient)) OR
      (NEW.state = 'withdrawn' AND NEW.rest_sha256 IS NOT NULL AND coalesce(NEW.recipient, NEW.ad_sha256, NEW.package_sha256, NEW.package_bytes) IS NULL AND
        coalesce(CASE NEW.reason
          WHEN 'cancelled' THEN (SELECT state FROM taken WHERE id = NEW.taken_id) = 'cancelled'
          WHEN 'kept_too_long' THEN 1
          WHEN 'too_late' THEN coalesce(${LAST}, 'absent') = 'absent'
          WHEN 'room' THEN coalesce(${LAST}, 'absent') = 'absent'
          WHEN 'delivered' THEN ${LAST} = 'delivered'
          WHEN 'refused' THEN ${LAST} = 'refused'
          WHEN 'not_received' THEN ${LAST} = 'absent' AND ${SPENT}
          WHEN 'duplicate' THEN EXISTS (SELECT 1 FROM sendings WHERE execution IS NOT NEW.execution AND
            recipient = (SELECT request FROM seen WHERE basis = (SELECT basisSha256 FROM taken WHERE id = NEW.taken_id))) END, 0)))
    BEGIN SELECT RAISE(ABORT, 'invalid delivery step'); END;
  DROP TRIGGER taken_next;
  CREATE TRIGGER taken_next BEFORE INSERT ON taken WHEN NEW.id IS NOT (SELECT coalesce(max(id),0)+1 FROM taken) OR NEW.state IS NOT 'active'
    OR NEW.policy IS NOT (SELECT max(number) FROM policies) OR EXISTS (SELECT 1 FROM taken WHERE ref = NEW.ref AND state = 'active')
    OR EXISTS (SELECT 1 FROM taken WHERE basisSha256 = NEW.basisSha256 AND (state = 'failed' OR (state = 'completed' AND
      NOT EXISTS (SELECT 1 FROM deliveries WHERE taken_id = taken.id AND reason = 'room'))))
    OR (SELECT count(*) FROM taken WHERE basisSha256 = NEW.basisSha256 AND state = 'completed') > 1
    OR EXISTS (SELECT 1 FROM sendings WHERE recipient = (SELECT request FROM seen WHERE basis = NEW.basisSha256))
    OR EXISTS (SELECT 1 FROM jobs LEFT JOIN seen AS mine ON mine.basis = NEW.basisSha256 WHERE jobs.state = 'cancelled' AND
      iif(jobs.request IS NULL OR mine.request IS NULL, jobs.ref = NEW.ref, jobs.request = mine.request))
    BEGIN SELECT RAISE(ABORT, 'job cannot be taken'); END;
  PRAGMA user_version = 6;`];
const VERSION = REGISTRY_VERSIONS.length;

interface Meta { store: string; modelUid: number; generation: number; off: Off | null; lastMs: number }
type Db = Database.Database;
const present = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const metaOf = (db: Db): Meta => db.prepare<[], Meta>("SELECT store, modelUid, generation, off, lastMs FROM meta").get() ?? workRefusal();
const headOf = (db: Db): string => { const { store, generation } = metaOf(db); return JSON.stringify({ store, generation }); };
interface Judged { id: number; key: string; judgment: string; atMs: number; sha256: string }
const judgedSha256 = ({ id, key, judgment, atMs }: Omit<Judged, "sha256">) => sha256(["work-judgment-1", id, key, judgment, atMs]);
const seenSha256 = ({ id, basis, request, atMs }: Seen & { readonly id: number; readonly atMs: number }) => sha256(["work-seen-1", id, basis, request, atMs]);
const unansweredSha256 = (id: number, key: string, atMs: number) => sha256(["work-unanswered-1", id, key, atMs]);
const deliveryKey = (store: string, request: string) => sha256(["work-delivery-key-1", store, request]);
const takenSha256 = (row: Omit<Taken, "state" | "endedMs">) => sha256(["work-taken-1", ...FIXED.map(name => row[name])]);

function blank(version = VERSION): Db {
  const db = new Database(":memory:");
  for (const sql of REGISTRY_VERSIONS.slice(0, version)) db.exec(sql);
  return db;
}
const shape = (db: Db) => JSON.stringify(db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all());
const versionOf = (db: Db) => db.pragma("user_version", { simple: true }) as number;
const expected = new Map<number, string>();
function expectedShape(version: number): string {
  let known = expected.get(version);
  if (known === undefined) { const db = blank(version); known = shape(db); db.close(); expected.set(version, known); }
  return known;
}
/** The text of numbered limits as it was written. Old ones need not fit today's rules, so that a stricter version locks nobody out. */
function limitsText(db: Db, number: number): string {
  const row = db.prepare<[number], { policy: string; sha256: string }>("SELECT policy, sha256 FROM policies WHERE number = ?").get(number);
  return row && row.sha256 === policySha256(row.policy) ? row.policy : workRefusal();
}
const limitsOf = (db: Db, number: number): WorkPolicy => parseWorkPolicy(JSON.parse(limitsText(db, number)));
const newest = (db: Db): number => db.prepare<[], number>("SELECT coalesce(max(number), 0) FROM policies").pluck().get()!;
function takenOf(db: Db, where = "", ...values: unknown[]): Taken[] {
  return db.prepare<unknown[], Taken & { sha256: string }>(`SELECT * FROM taken ${where} ORDER BY id`).all(...values).map(({ sha256: digest, ...row }) =>
    digest === takenSha256(row) && ["active", ...ENDED, "completed", "failed"].includes(row.state) ? row : workRefusal());
}
function seenOf(db: Db, where = "", ...values: unknown[]): Seen[] {
  return db.prepare<unknown[], Seen & { id: number; atMs: number; sha256: string }>(`SELECT * FROM seen ${where}`).all(...values).map(row => row.sha256 === seenSha256(row) ? row : workRefusal());
}
/** What all results together may take here, and the most that one may. */
const STORE_BYTES = 16_777_216, RESULT_BYTES = 1_048_576;
const resultBytes = (db: Db): number => db.prepare<[], number>("SELECT coalesce(sum(length(CAST(payload AS BLOB))), 0) FROM executions").pluck().get()!;
/** Each of the three histories of finished work holds so many rows, as its table says. No new job is taken when fewer than so many are left in one of
 * them, so that everything that was begun still ends properly. */
const LOG_ROWS = 100_000, LOG_LEFT = 1_000;
const logFull = (db: Db): boolean => ["executions", "deliveries", "sendings"].some(table =>
  LOG_ROWS - db.prepare<[], number>(`SELECT coalesce(max(sequence), 0) FROM ${table}`).pluck().get()! < LOG_LEFT);
/** Everything the registry says must still be what was written. This finds damage, not a rewrite by the service's own user. */
function checkHistory(db: Db, modelUid: number): void {
  const version = versionOf(db);
  if (version < 1 || version > VERSION || shape(db) !== expectedShape(version) ||
      db.pragma("integrity_check", { simple: true }) !== "ok" || (db.pragma("foreign_key_check") as unknown[]).length) workRefusal();
  const { modelUid: written, off } = metaOf(db);
  if (written !== modelUid || (off !== null && !OFF.includes(off))) workRefusal();
  for (let number = newest(db); number > 0; number--) limitsText(db, number);
  takenOf(db);
  if (version > 2) seenOf(db);
  if (version > 3) {
    const rows = executionsOf(db), jobs = takenOf(db), latest = new Map(rows.map(row => [row.taken_id, row]));
    for (const row of rows) if (!jobs.some(job => job.id === row.taken_id && job.basisSha256 === row.basis_sha256)) workRefusal();
    for (const job of jobs) {
      const last = latest.get(job.id);
      if ((job.state === "completed" && last?.state !== "verified") || (job.state === "failed" && last?.state !== "failed") ||
          (last?.state === "verified" && !["completed", "cancelled"].includes(job.state)) ||
          (last?.state === "failed" && !["failed", "cancelled"].includes(job.state))) workRefusal();
    }
  }
  if (version > 4) {
    const requests = new Map(seenOf(db).map(({ basis, request }) => [basis, request])), jobs = new Map(takenOf(db).map(job => [job.id, job]));
    for (const { taken_id, recipient } of deliveriesOf(db)) if (recipient !== null && requests.get(jobs.get(taken_id)!.basisSha256) !== recipient) workRefusal();
  }
  if (version > 5) sendingsOf(db);
}

function checkPlace({ root, witness, modelUid }: Place): void {
  const uid = process.getuid?.(), home = privateHome();
  if (uid === undefined || !Number.isSafeInteger(modelUid) || modelUid < 0 || modelUid === uid || !absolute(root) || !absolute(witness) ||
      root === witness || witness.startsWith(root + path.sep)) workRefusal();
  for (const file of [root, witness]) { external(file, home); files.directory(path.dirname(file)); }
}
/** Beside the witness: the place a restore was begun into, and later the one it ended in. From then on no other place fits that
 * witness. The old one may stand at the very step of the restored copy, after a kill or a full disk, and the number alone would then
 * fit two histories. */
const restoring = (witness: string) => witness + ".restoring", restored = (witness: string) => witness + ".place";
function notRetired({ root, witness }: Place): void {
  const note = [restoring(witness), restored(witness)].find(present);
  if (note && files.readText(note) !== root) workRefusal();
}
/** A restore into another place has its copy there, so that place must be opened and no third one takes over. */
function notElsewhere({ root, witness }: Place): void {
  const begun = present(restoring(witness)) ? files.readText(restoring(witness)) : root;
  if (begun !== root && present(path.join(begun, FILE))) workRefusal();
}
/** Every lock of this program until it is given back. Without this, one whose registry nobody looks at any more would go with the next
 * clean-up of memory, and a second writer could come in. */
const locks = new Set<Db>();
/** One live writer for this registry and for this witness, also across processes. Returns how to let go of both. */
function lock({ root, witness }: Place): () => void {
  const notes = [path.join(root, LOCK), witness + ".writer-lock"], held: Db[] = [];
  const release = () => { for (const [i, each] of held.entries()) { fs.rmSync(notes[i], { force: true }); each.close(); locks.delete(each); } };
  try { for (const note of notes) { held.push(files.claim(note)); locks.add(held.at(-1)!); } } catch { release(); workRefusal(); }
  return release;
}
/** A place that holds no history: new, or left by an attempt that was cut off. Anything unknown is refused and stays as it is. */
function vacant(root: string, unfinished: boolean): void {
  files.privateDirectory(root);
  for (const name of fs.readdirSync(root)) {
    if (!(name === FILE && unfinished) && ![LOCK, `${LOCK}.db`, `${LOCK}.db-journal`].includes(name) && !UNPUBLISHED.test(name)) workRefusal();
    files.regular(path.join(root, name));
  }
}
/** What an attempt that was cut off left behind without publishing it. Only under both locks. */
function clear(root: string): void {
  for (const name of fs.readdirSync(root)) if (UNPUBLISHED.test(name)) fs.unlinkSync(path.join(root, name));
}
/** Every failure becomes the one fixed text, so no path, value or system error gets out. */
function guarded<T>(work: () => T): T {
  const mask = process.umask(0o077);
  try { return work(); } catch { return workRefusal(); } finally { process.umask(mask); }
}

export class WorkRegistry {
  readonly #db: Db;
  readonly #place: Place;
  /** Null for a view, which has no lock and is opened for reading only. */
  readonly #release: (() => void) | null;
  #closed = false;
  /** Something was deleted and may still stand in the log. */
  #uncut = false;

  /** What a job of this source is. Every job is a pretend one, until the owner's setting for a real source is built (O4, piece 4). The source is never asked. */
  kindOf(_source: string): "synthetic" | "real" { return "synthetic"; }

  private constructor(place: Place, release: (() => void) | null) {
    const file = path.join(place.root, FILE);
    this.#place = place; this.#release = release;
    notRetired(place); // Before anything is written, also the witness.
    files.directory(place.root); files.regular(file); files.readText(place.witness);
    // The locks keep a second writer out. This waits only for somebody who is looking.
    this.#db = new Database(file, { fileMustExist: true, readonly: release === null, timeout: 1_000 });
    try {
      if (release) {
        this.#db.pragma("journal_mode = WAL"); this.#db.pragma("synchronous = FULL"); this.#db.pragma("foreign_keys = ON");
        this.#db.pragma("secure_delete = ON"); // Without it a deleted result stays readable in the file and in every later backup.
      }
      checkHistory(this.#db, place.modelUid);
      // A witness exactly one step behind is a write that was cut off after its commit. Anything else is another history.
      if (release && this.#behind() === 1) files.privateWrite(place.witness, headOf(this.#db), true);
      this.#fresh();
      if (release && present(restoring(place.witness))) fs.renameSync(restoring(place.witness), restored(place.witness));
      if (release && versionOf(this.#db) < VERSION) this.#write(() => {
        for (const sql of REGISTRY_VERSIONS.slice(versionOf(this.#db))) this.#db.exec(sql);
        this.#db.prepare("UPDATE meta SET lastMs = lastMs").run(); // A new version is a step of its own.
      });
      if (release) this.#cut(); // A kill may have come between a deletion and this.
    } catch (error) { this.#db.close(); throw error; }
  }
  static #open(place: Place): WorkRegistry {
    const release = lock(place);
    try { return new WorkRegistry(place, release); } catch (error) { release(); throw error; }
  }
  /** The one writer. It never creates or replaces history. */
  static open(place: Place): WorkRegistry {
    return guarded(() => { checkPlace(place); files.directory(place.root); files.regular(path.join(place.root, FILE)); return WorkRegistry.#open(place); });
  }
  /** The owner's status, also while a writer runs. */
  static view(place: Place): WorkRegistry {
    return guarded(() => { checkPlace(place); return new WorkRegistry(place, null); });
  }
  /** The first installation, switched off. Again only when an earlier attempt was cut off before anything was used. */
  static init(place: Place): WorkRegistry {
    return guarded(() => {
      checkPlace(place); notRetired(place);
      if (present(place.witness)) workRefusal();
      vacant(place.root, true);
      const release = lock(place), file = path.join(place.root, FILE);
      try {
        if (present(place.witness)) workRefusal();
        clear(place.root);
        // One rename puts the whole registry there, so a kill leaves none or all of it.
        if (!present(file)) {
          const db = blank();
          db.prepare("INSERT INTO meta VALUES (1, ?, ?, 1, 'new', ?)").run(randomUUID(), place.modelUid, Date.now());
          files.privateWrite(file, db.serialize()); db.close();
        }
        // Without a witness only a registry that was never used counts as new.
        const db = new Database(fs.readFileSync(file));
        try {
          checkHistory(db, place.modelUid);
          const { generation, off } = metaOf(db);
          if (generation !== 1 || off !== "new" || newest(db)) workRefusal();
          files.privateWrite(place.witness, headOf(db));
        } finally { db.close(); }
      } finally { release(); }
      return WorkRegistry.#open(place);
    });
  }
  /** Into a new place, with the witness that was kept elsewhere: only the latest backup fits it. It starts off, and nothing that was
   * taken before counts any more. The old place is retired as soon as this begins. After a kill the same command, or opening the new
   * place once its copy is there, ends it. A new place that was lost before it had its copy gives way to another. */
  static restore(place: Place, backup: string): WorkRegistry {
    return guarded(() => {
      checkPlace(place); outside(place, backup); notElsewhere(place);
      const bytes = files.readPrivate(backup, Infinity), head = files.readText(place.witness);
      if (files.readText(backup + ".manifest") !== manifest(head, bytes)) workRefusal();
      const db = new Database(bytes);
      let image: Buffer;
      try {
        checkHistory(db, place.modelUid);
        if (headOf(db) !== head) workRefusal();
        if (versionOf(db) >= 4) {
          const rows = executionsOf(db), latest = new Map(rows.map(row => [row.taken_id, row]));
          let before = rows.at(-1);
          for (const claim of latest.values()) if (claim.state === "running") {
            const row = { ...claim, sequence: (before?.sequence ?? 0) + 1, state: "interrupted" as const, reason: "restored" as const,
              at_ms: Date.now(), previous_sha256: before?.sha256 ?? null };
            before = { ...row, sha256: executionDigest(row) };
            db.prepare(`INSERT INTO executions (${[...EXECUTION_FIELDS, "sha256"].join(",")})
              VALUES (${[...EXECUTION_FIELDS, "sha256"].map(key => "@" + key).join(",")})`).run(before);
          }
        }
        db.prepare("UPDATE taken SET state = 'restored\', endedMs = ? WHERE state = 'active'").run(Date.now());
        db.prepare("UPDATE meta SET off = 'restored', generation = generation + 1").run();
        image = db.serialize();
      } finally { db.close(); }
      vacant(place.root, false);
      const release = lock(place);
      try {
        vacant(place.root, false);
        if (files.readText(place.witness) !== head) workRefusal();
        notElsewhere(place);
        clear(place.root);
        files.privateWrite(restoring(place.witness), place.root, true);
        try { files.privateWrite(path.join(place.root, FILE), image); } finally {
          if (!present(path.join(place.root, FILE))) fs.rmSync(restoring(place.witness), { force: true });
        }
      } finally { release(); }
      return WorkRegistry.#open(place);
    });
  }

  /** How many steps the witness is behind, or null when it belongs to another history. */
  #behind(): number | null {
    let kept: unknown;
    try { kept = JSON.parse(files.readText(this.#place.witness)); } catch { return null; }
    const { store, generation } = metaOf(this.#db), given = kept as Partial<Meta> | null;
    if (!given || Object.keys(given).sort().join() !== "generation,store" || given.store !== store || !Number.isSafeInteger(given.generation)) return null;
    return generation - given.generation!;
  }
  /** Before every use: the files are still private and the history is still the one the witness names. */
  #fresh(): void {
    notRetired(this.#place);
    files.directory(this.#place.root); files.regular(path.join(this.#place.root, FILE));
    for (let attempt = 1; ; attempt++) {
      // The witness is read first, so a writer at work can only make it look older. A view then looks again.
      const behind = this.#behind();
      if (behind === 0 || (behind === 1 && !this.#release)) return;
      if (behind === null || behind < 0 || this.#release || attempt === 4) workRefusal();
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
  }
  #write<T>(change: (now: number) => T): T {
    return guarded(() => {
      this.#fresh();
      const changes = this.#db.prepare<[], number>("SELECT total_changes()").pluck(), before = headOf(this.#db);
      const result = this.#db.transaction(() => {
        const start = changes.get(), value = change(Date.now());
        // An answer that changed nothing is no step, so it does not make the latest backup too old.
        if (changes.get() !== start) this.#db.prepare("UPDATE meta SET generation = generation + 1").run();
        return value;
      }).immediate();
      // A crash before this line leaves the witness one step behind, which the next opening repairs.
      if (headOf(this.#db) !== before) files.privateWrite(this.#place.witness, headOf(this.#db), true);
      return result;
    });
  }
  /** The write-ahead log still holds what was deleted until it is cut. Somebody who is looking can delay that; then the next round tries again. */
  #cut(): void { this.#uncut = (this.#db.pragma("wal_checkpoint(TRUNCATE)") as { busy: number }[])[0]?.busy !== 0; }
  #off(): Off | null { return files.stopRequests(this.#place.root).length ? "stopped" : metaOf(this.#db).off; }

  /** New limits under the next number. They switch off and end everything taken before. */
  setLimits(input: unknown): number {
    const text = policyText(parseWorkPolicy(input));
    return this.#write(now => {
      const number = newest(this.#db) + 1;
      this.#db.prepare("INSERT INTO policies VALUES (?, ?, ?, ?)").run(number, text, policySha256(text), now);
      this.#db.prepare("UPDATE taken SET state = 'new_limits', endedMs = ? WHERE state = 'active'").run(now);
      this.#db.prepare("UPDATE meta SET off = 'new_limits'").run();
      return number;
    });
  }
  /** Takes back exactly the stops that were seen, and accepts the clock as it is now, also after it had jumped far ahead. */
  enable(): void {
    guarded(() => {
      const seen = files.stopRequests(this.#place.root);
      this.#write(now => {
        limitsOf(this.#db, newest(this.#db)); // There are limits, and they can still be read.
        this.#db.prepare("UPDATE meta SET off = NULL, lastMs = ?").run(now);
        this.#expire(now);
      });
      for (const file of seen) fs.unlinkSync(file);
      files.syncDir(this.#place.root);
    });
  }
  /** Ends what belongs to other hours than those open now. */
  #expire(now: number): void {
    this.#db.prepare("UPDATE taken SET state = 'expired', endedMs = ? WHERE state = 'active' AND NOT (startMs <= ? AND ? < endMs)").run(now, now, now);
  }
  /** Takes all of these jobs or none. AFTERZERO has decided on them; this only holds the owner's limits, in the order given, because
   * jobs are done one after the other. */
  take(jobs: readonly Decided[]): Answer {
    if (!Array.isArray(jobs) || !jobs.length || !jobs.every(isDecided)) workRefusal();
    return this.#write((now): Answer => {
      const withheld = (why: Extract<Answer, { withheld: unknown }>["withheld"], ref: string | null = null) => ({ withheld: why, ref });
      const off = this.#off();
      if (off) return withheld(off);
      // A clock set back could open hours twice. Nobody has to act: it goes on once the clock has caught up.
      if (now < metaOf(this.#db).lastMs) return withheld("clock");
      this.#db.prepare("UPDATE meta SET lastMs = ?").run(now);
      this.#expire(now);
      if (logFull(this.#db)) return withheld("log_full");
      const number = newest(this.#db);
      if (!number) return withheld("no_limits");
      const limits = limitsOf(this.#db, number), hours = openHours(limits, now), before = takenOf(this.#db, "WHERE state = 'active'");
      if (!hours) return withheld("closed");
      if (before.length + jobs.length > limits.maxOutstanding) return withheld("places");
      let doneMs = now + before.reduce((sum, each) => sum + each.minutes, 0) * MINUTE, id = this.#db.prepare<[], number>("SELECT count(*) FROM taken").pluck().get()!;
      // The same request goes by the source's own number where both are known, otherwise by ours.
      const cancelled = this.#db.prepare(`SELECT 1 FROM jobs LEFT JOIN seen AS mine ON mine.basis = ? WHERE jobs.state = 'cancelled' AND
        iif(jobs.request IS NULL OR mine.request IS NULL, jobs.ref = ?, jobs.request = mine.request)`);
      const rows: Taken[] = [], over = this.over();
      for (const job of jobs) {
        doneMs += job.minutes * MINUTE;
        const past = pastLimit(limits, job, now, doneMs);
        if (past) return withheld(past, job.ref);
        if (doneMs > hours.endMs) return withheld("time", job.ref);
        if (rows.some(each => each.ref === job.ref) || before.some(each => each.ref === job.ref)) return withheld("active", job.ref);
        if (over.has(job.basisSha256)) return withheld("active", job.ref);
        if (cancelled.get(job.basisSha256, job.ref)) return withheld("cancelled", job.ref);
        const { ref, revision, source, minutes, netCents, dueMs, basisSha256 } = job;
        rows.push({ id: ++id, policy: number, ref, revision, source, minutes, netCents, dueMs, basisSha256, ...hours, takenMs: now, state: "active", endedMs: null });
      }
      const insert = this.#db.prepare(`INSERT INTO taken VALUES (${[...FIXED, "sha256", "state", "endedMs"].map(name => "@" + name).join(", ")})`);
      for (const row of rows) insert.run({ ...row, sha256: takenSha256(row) });
      return { taken: rows };
    });
  }
  /** The owner's last word on one job, also when it has ended: its request is never taken again. What is taken of it now under a later number
   * ends too, and every finished result of it is deleted at once. */
  cancel(id: number): void {
    this.#write(now => {
      const { changes } = this.#db.prepare(`UPDATE taken SET state = 'cancelled', endedMs = ? WHERE id = ? OR id IN (
        SELECT jobs.id FROM jobs JOIN jobs AS named ON named.id = ? WHERE jobs.state IN ('active', 'completed') AND
          iif(jobs.request IS NULL OR named.request IS NULL, jobs.ref = named.ref, jobs.request = named.request))`).run(now, id, id);
      if (!changes) workRefusal();
      for (const { execution, job } of this.waiting()) if (job.state === "cancelled") this.#end(now, execution, "cancelled");
    });
    guarded(() => this.#cut());
  }
  /** What AFTERZERO made of words it has read, under their digest. The words themselves are nowhere. `missed` and `misses`: that the model gave
   * no answer for them, how often and when last. */
  readonly memory: Memory & { missed(key: string): void; misses(key: string): { readonly times: number; readonly lastMs: number } } = {
    get: key => guarded(() => {
      this.#fresh();
      const row = this.#db.prepare<[string], Judged>("SELECT * FROM judged WHERE key = ?").get(key);
      return row ? row.sha256 === judgedSha256(row) ? JSON.parse(row.judgment) as Judgment : workRefusal() : null;
    }),
    put: (key, judgment) => { this.#write(now => {
      const id = this.#db.prepare<[], number>("SELECT count(*) FROM judged").pluck().get()! + 1, row = { id, key, judgment: JSON.stringify(judgment), atMs: now };
      this.#db.prepare("INSERT INTO judged VALUES (@id, @key, @judgment, @atMs, @sha256)").run({ ...row, sha256: judgedSha256(row) });
    }); },
    missed: key => { this.#write(now => {
      const id = this.#db.prepare<[], number>("SELECT count(*) FROM unanswered").pluck().get()! + 1;
      this.#db.prepare("INSERT INTO unanswered VALUES (?, ?, ?, ?)").run(id, key, now, unansweredSha256(id, key, now));
    }); },
    misses: key => guarded(() => {
      this.#fresh();
      const rows = this.#db.prepare<[string], Omit<Judged, "judgment">>("SELECT * FROM unanswered WHERE key = ? ORDER BY id").all(key);
      if (rows.some(row => row.sha256 !== unansweredSha256(row.id, row.key, row.atMs))) workRefusal();
      return { times: rows.length, lastMs: rows.at(-1)?.atMs ?? 0 };
    }),
  };

  /** Keeps what AFTERZERO itself found in order. What it knew already is no step. */
  see(found: readonly Seen[]): void {
    this.#write(now => {
      const known = this.#db.prepare("SELECT 1 FROM seen WHERE basis = ?"), insert = this.#db.prepare("INSERT INTO seen VALUES (@id, @basis, @request, @atMs, @sha256)");
      let id = this.#db.prepare<[], number>("SELECT count(*) FROM seen").pluck().get()!;
      for (const { basis, request } of found) if (!known.get(basis)) {
        const row = { id: ++id, basis, request, atMs: now };
        insert.run({ ...row, sha256: seenSha256(row) });
      }
    });
  }
  /** Which of these it has itself found in order. What only the agent's own database says is not among them. */
  saw(bases: readonly string[]): ReadonlySet<string> {
    return guarded(() => { this.#fresh(); return new Set(seenOf(this.#db, "WHERE basis IN (SELECT value FROM json_each(?))", JSON.stringify(bases)).map(each => each.basis)); });
  }

  /** Gives back the minutes and places of jobs whose request is no longer the one that was taken. They may be decided again. A job that
   * expired before the end of its hours ended this way. */
  release(ids: readonly number[]): void {
    if (ids.length) this.#write(now => {
      const end = this.#db.prepare("UPDATE taken SET state = 'expired', endedMs = ? WHERE id = ? AND state = 'active'");
      for (const id of ids) if (end.run(now, id).changes !== 1) workRefusal();
    });
  }
  /** The numbered limits a job was taken under, or null when they do not fit today's form any more. */
  limitsAt(number: number): WorkPolicy | null {
    return guarded(() => { this.#fresh(); const text = limitsText(this.#db, number); try { return parseWorkPolicy(JSON.parse(text)); } catch { return null; } });
  }
  /** Whether the owner cancelled this request. */
  cancelled(request: string): boolean {
    return guarded(() => { this.#fresh(); return this.#db.prepare("SELECT 1 FROM jobs WHERE state = 'cancelled' AND request = ?").get(request) !== undefined; });
  }
  /** Requests that have their place in the hours open now and those the owner cancelled. They go by the source's own number where it is known,
   * because ours starts again when the agent's database is replaced. */
  gone(): ReadonlySet<string> {
    return guarded(() => {
      this.#fresh();
      const now = Date.now();
      return new Set(this.#db.prepare<[number, number], string>(`SELECT coalesce(request, ref) FROM jobs
        WHERE state = 'cancelled' OR (state = 'active' AND startMs <= ? AND ? < endMs)`).pluck().all(now, now));
    });
  }

  /** Private result history. Never exposed to a model tool. */
  executions(): readonly Execution[] {
    return guarded(() => { this.#fresh(); return executionsOf(this.#db); });
  }
  executionRef(id: number): string {
    return guarded(() => { this.#fresh(); return takenOf(this.#db, "WHERE id = ?", id)[0]?.ref ?? workRefusal(); });
  }
  /** How many more jobs may be taken so that each one's result still finds room: every job that counts has a full slot. */
  room(): number {
    return guarded(() => {
      const held = this.status().taken.filter(job => job.counts).length;
      return Math.floor((STORE_BYTES - resultBytes(this.#db)) / RESULT_BYTES) - held;
    });
  }
  executionHead(): { store: string; generation: number } {
    return guarded(() => { this.#fresh(); const { store, generation } = metaOf(this.#db); return { store: sha256(["work-store-1", store]), generation }; });
  }
  /** Exact sequence CAS under the protected writer, after the caller locked its expected agent snapshot. */
  claimExecution(binding: ExecutionBinding, expected: number): Execution {
    return this.#write(now => {
      const rows = executionsOf(this.#db), before = rows.at(-1), job = takenOf(this.#db, "WHERE id = ?", binding.taken_id)[0];
      const status = this.status();
      if ((before?.sequence ?? 0) !== expected || !status.on || !status.open || !job || job.state !== "active" ||
          job.policy !== status.limits?.number || job.basisSha256 !== binding.basis_sha256 || job.revision !== binding.revision ||
          now < job.startMs || now >= job.endMs || (job.dueMs !== null && now >= job.dueMs) ||
          rows.filter(row => row.state === "running" && row.basis_sha256 === binding.basis_sha256 && row.at_ms >= job.startMs).length >= 2 ||
          resultBytes(this.#db) + RESULT_BYTES > STORE_BYTES) workRefusal();
      const attempt = Math.max(0, ...rows.filter(row => row.taken_id === job.id).map(row => row.attempt)) + 1;
      return this.#appendExecution({ ...binding, sequence: expected + 1, attempt, state: "running", reason: null,
        result_sha256: null, payload: null, at_ms: now, previous_sha256: before?.sha256 ?? null });
    });
  }
  #appendExecution(row: Omit<Execution, "sha256">): Execution {
    const stored = { ...row, sha256: executionDigest(row) };
    this.#db.prepare(`INSERT INTO executions (${[...EXECUTION_FIELDS, "sha256"].join(",")})
      VALUES (${[...EXECUTION_FIELDS, "sha256"].map(key => "@" + key).join(",")})`).run(stored);
    executionsOf(this.#db);
    return stored;
  }
  /** Finish and release booked capacity in the same transaction; no result can be overwritten. */
  finishExecution(claim: Execution, expected: number, state: "verified" | "failed" | "interrupted",
    reason: ExecutionReason, payload: string | null = null, result: string | null = null): Execution {
    return this.#write(now => {
      const rows = executionsOf(this.#db), before = rows.at(-1), latest = rows.filter(row => row.taken_id === claim.taken_id).at(-1);
      if ((before?.sequence ?? 0) !== expected || latest?.sha256 !== claim.sha256 || latest.state !== "running") workRefusal();
      const job = takenOf(this.#db, "WHERE id = ?", claim.taken_id)[0];
      if (state !== "interrupted") {
        const status = this.status();
        if (!status.on || !status.open || job?.state !== "active" || job.policy !== status.limits?.number ||
            now >= job.endMs || (job.dueMs !== null && now >= job.dueMs)) workRefusal();
      }
      const row = this.#appendExecution({ ...claim, sequence: expected + 1, state, reason,
        result_sha256: result, payload, at_ms: now, previous_sha256: before?.sha256 ?? null });
      if (state !== "interrupted") this.#db.prepare("UPDATE taken SET state = ?, endedMs = ? WHERE id = ? AND state = 'active'")
        .run(state === "verified" ? "completed" : "failed", now, claim.taken_id);
      return row;
    });
  }

  /** Every step of finished work towards its customer. Never exposed to a model tool. */
  deliveries(): readonly Delivery[] {
    return guarded(() => { this.#fresh(); return this.#db.transaction(() => deliveriesOf(this.#db))(); });
  }
  /** The finished jobs whose results are still here, oldest first, each with the way it was packed last. */
  waiting(): readonly Waiting[] {
    return guarded(() => { this.#fresh(); if (this.#uncut && !this.#db.inTransaction) this.#cut(); return this.#db.transaction(() => {
      const last = this.#db.prepare<[number], Delivery>("SELECT * FROM deliveries WHERE execution = ? ORDER BY sequence DESC LIMIT 1");
      const sent = this.#db.prepare<[number], Sending>("SELECT * FROM sendings WHERE execution = ? ORDER BY sequence DESC LIMIT 1");
      return this.#db.prepare<[], { sequence: number; taken_id: number; at_ms: number }>(`SELECT sequence, taken_id, at_ms FROM executions WHERE state = 'verified'
          AND NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = executions.sequence AND state = 'withdrawn') ORDER BY sequence`).all().map(({ sequence, taken_id, at_ms }) => {
        const job = takenOf(this.#db, "WHERE id = ?", taken_id)[0] ?? workRefusal();
        return { execution: sequence, doneMs: at_ms, job, request: seenOf(this.#db, "WHERE basis = ?", job.basisSha256)[0]?.request ?? null, packed: last.get(sequence) ?? null, sending: sent.get(sequence) ?? null };
      });
    })(); });
  }
  /** The checked result of a finished job, read with the whole history. */
  result(execution: number): string {
    return guarded(() => { this.#fresh(); const row = executionsOf(this.#db).find(each => each.sequence === execution);
      return row?.state === "verified" && row.payload !== null && row.payload !== REMOVED ? row.payload : workRefusal(); });
  }
  /** Notes how a result was packed and for which ad. The way back comes from what this registry saw, never from the caller. The same
   * package again is no step. A later version of the package is one, for the same ad only. */
  pack(execution: number, ad: string, { sha256: made, bytes }: { readonly sha256: string; readonly bytes: number }): Delivery {
    return this.#write(now => {
      const { job, request: recipient, packed } = this.waiting().find(each => each.execution === execution) ?? workRefusal();
      if (packed && packed.ad_sha256 === ad && packed.package_sha256 === made && packed.package_bytes === bytes) return packed;
      return this.#appendDelivery({ taken_id: job.id, execution, state: "packed", reason: null, recipient, ad_sha256: ad, package_sha256: made, package_bytes: bytes, rest_sha256: null }, now);
    });
  }
  /** Whether this very ad of this request was done before, whatever has changed on our side since: the model, its questions or the rules. A result
   * that was given up for room does not count the first time. Once a package of a request was on its way, every ad of it is done. */
  done(request: string, ad: string): boolean {
    return guarded(() => { this.#fresh(); return this.#db.prepare(`SELECT 1 WHERE EXISTS (SELECT 1 FROM sendings WHERE recipient = @request) OR
      (SELECT count(DISTINCT execution) > 1 OR count(*) FILTER (WHERE execution NOT IN (SELECT execution FROM deliveries WHERE reason = 'room')) > 0
        FROM deliveries WHERE recipient = @request AND ad_sha256 = @ad)`).get({ request, ad }) !== undefined; });
  }
  /** What is never taken again, by what each job rests on: it failed, or it was done and its result not given up for room, or done twice, or a package of
   * its request was on its way. */
  over(): ReadonlySet<string> {
    return guarded(() => { this.#fresh(); return new Set(this.#db.prepare<[], string>(`SELECT basisSha256 FROM taken WHERE state IN ('completed','failed') GROUP BY basisSha256
      HAVING count(*) > 1 OR max(state = 'failed' OR id NOT IN (SELECT taken_id FROM deliveries WHERE reason = 'room'))
      UNION SELECT basis FROM seen WHERE request IN (SELECT recipient FROM sendings)`).pluck().all()); });
  }
  /** Ends a finished job whose result cannot go out any more, and deletes the result in the same step. The record stays. Each reason is
   * checked here once more. For `room` that means a full store and the ad as it stands now, which must not be the one that was done. */
  withdraw(execution: number, reason: WithdrawReason, adNow?: string): Delivery {
    const step = this.#write(now => this.#end(now, execution, reason, adNow));
    guarded(() => this.#cut());
    return step;
  }
  #end(now: number, execution: number, reason: WithdrawReason, adNow?: string): Delivery {
    const { job, doneMs, packed, sending } = this.waiting().find(each => each.execution === execution) ?? workRefusal(), settled = sending?.state !== "sending";
    const holds = { cancelled: job.state === "cancelled", too_late: job.dueMs !== null && now >= job.dueMs && settled, kept_too_long: now >= doneMs + KEEP_MS,
      room: packed !== null && digest(adNow) && adNow !== packed.ad_sha256 && this.room() < 1 && settled,
      delivered: true, refused: true, not_received: true, duplicate: true }[reason]; // The last four follow from the sendings, and the guard of the table looks there.
    const row = executionsOf(this.#db).find(each => each.sequence === execution);
    if (!holds || !row) return workRefusal();
    const made = this.#appendDelivery({ taken_id: job.id, execution, state: "withdrawn", reason, recipient: null, ad_sha256: null, package_sha256: null, package_bytes: null, rest_sha256: restDigest(row) }, now);
    this.#db.prepare("UPDATE executions SET payload = ? WHERE sequence = ?").run(REMOVED, execution);
    executionsOf(this.#db);
    return made;
  }
  #appendDelivery(change: Omit<Delivery, "sequence" | "at_ms" | "previous_sha256" | "sha256">, now: number): Delivery {
    const before = deliveriesOf(this.#db).at(-1), row = { ...change, sequence: (before?.sequence ?? 0) + 1, at_ms: now, previous_sha256: before?.sha256 ?? null };
    const stored: Delivery = { ...row, sha256: deliveryDigest(row) };
    this.#db.prepare(`INSERT INTO deliveries (${[...DELIVERY_FIELDS, "sha256"].join(",")}) VALUES (${[...DELIVERY_FIELDS, "sha256"].map(key => "@" + key).join(",")})`).run(stored);
    deliveriesOf(this.#db);
    return stored;
  }

  /** Every step of every package on its way to its customer. Never exposed to a model tool. */
  sendings(): readonly Sending[] {
    return guarded(() => { this.#fresh(); return this.#db.transaction(() => sendingsOf(this.#db))(); });
  }
  /** Both logs at one moment, checked, for the results of one installation. Codes only: this is what the model's view is made from. */
  deliveryHistory(owner: string, epoch: string): readonly DeliveryEvent[] {
    return guarded(() => { this.#fresh(); return this.#db.transaction(() => {
      const jobs = new Map(this.#db.prepare<[string, string], { execution: number; ref: string }>(`SELECT executions.sequence AS execution, taken.ref AS ref FROM executions JOIN taken ON taken.id = taken_id
        WHERE executions.owner = ? AND executions.epoch = ? AND executions.state = 'verified'`).all(owner, epoch).map(job => [job.execution, job.ref]));
      const of = (log: DeliveryEvent["log"], rows: readonly (Delivery | Sending)[]): DeliveryEvent[] => rows.flatMap(({ sequence, execution, taken_id, state, reason, at_ms }) => {
        const ref = jobs.get(execution); return ref ? [{ log, log_sequence: sequence, execution_sequence: execution, taken_id, ref, state, reason, at_ms }] : [];
      });
      return [...of("deliveries", deliveriesOf(this.#db)), ...of("sendings", sendingsOf(this.#db))];
    })(); });
  }
  /** The name under which the package of a request goes out: the same for every try, also after a restore. It rests on the registry's own number, which stands nowhere else, so nobody
   * outside can work it out. */
  key(request: string): string {
    return guarded(() => { this.#fresh(); return deliveryKey(metaOf(this.#db).store, request); });
  }
  /** Where each package stands, the oldest step first, without what the customer says or pays later. `sending` says that nobody knows yet what became of it. A registry that is still of an older version
   * has none; a view does not bring it up to date. */
  ways(): readonly Sending[] {
    return guarded(() => { this.#fresh(); return versionOf(this.#db) < 6 ? [] : this.#db.prepare<[], Sending>(`SELECT * FROM sendings WHERE sequence IN
      (SELECT max(sequence) FROM sendings WHERE state IN ('sending', 'absent', 'delivered', 'refused') GROUP BY execution) ORDER BY sequence`).all(); });
  }
  /** What has arrived, the oldest first, with the first answer of its customer, the transfer that paid for it and the pay that was agreed. */
  arrived(): readonly Arrived[] {
    return guarded(() => { this.#fresh(); return versionOf(this.#db) < 6 ? [] : this.#db.prepare<[], Arrived>(`SELECT sendings.*, netCents,
      (SELECT later.state FROM sendings later WHERE later.execution = sendings.execution AND later.state IN ('accepted', 'rejected')) AS answer,
      (SELECT later.payment FROM sendings later WHERE later.execution = sendings.execution AND later.state = 'paid') AS paid
      FROM sendings JOIN taken ON taken.id = taken_id WHERE sendings.state = 'delivered' ORDER BY sequence`).all(); });
  }
  /** The keys whose file still has a use: the same package may have to go once more, or it arrived less than 30 days ago (R47). Never after the owner's cancel. */
  kept(): ReadonlySet<string> {
    return guarded(() => { this.#fresh(); const { store } = metaOf(this.#db); return new Set(this.#db.prepare<[number], string>(`SELECT DISTINCT recipient FROM sendings JOIN taken ON taken.id = taken_id WHERE taken.state = 'completed' AND
      (NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = sendings.execution AND state = 'withdrawn') OR (sendings.state = 'delivered' AND at_ms > ?))`)
      .pluck().all(Date.now() - KEEP_MS).map(request => deliveryKey(store, request))); });
  }
  /** Notes that this package leaves now, before it does. From then on its request belongs to this one result: another finished one is deleted, what is
   * taken of it ends, and no ad of it is taken again, whatever comes back. */
  startSending(execution: number, { sha256: made, bytes }: { readonly sha256: string; readonly bytes: number }): Sending {
    const step = this.#write(now => {
      const { on, open } = this.status(), all = this.waiting(), { job, request, packed } = all.find(each => each.execution === execution) ?? workRefusal();
      if (!on || !open || job.state !== "completed" || (job.dueMs !== null && now >= job.dueMs) || packed?.package_sha256 !== made || packed.package_bytes !== bytes) return workRefusal();
      const row = this.#appendSending({ state: "sending" }, execution, now);
      for (const other of all) if (other.request === request && other.execution !== execution) this.#end(now, other.execution, "duplicate");
      this.#db.prepare("UPDATE taken SET state = 'expired', endedMs = ? WHERE state = 'active' AND basisSha256 IN (SELECT basis FROM seen WHERE request = ?)").run(now, request);
      sendingsOf(this.#db);
      return row;
    });
    guarded(() => this.#cut());
    return step;
  }
  /** Notes what is known of a sending now, also when AFTERZERO is off or the owner has cancelled the job. With a receipt or a refusal the result is deleted in
   * the same step, and so is one that may not go out once more. */
  settleSending(execution: number, outcome: Outcome): Sending {
    const step = this.#write(now => {
      if ((outcome.state as string) === "sending") workRefusal();
      const row = this.#appendSending(outcome, execution, now), all = this.#db.prepare<[number], Sending>("SELECT * FROM sendings WHERE execution = ?").all(execution);
      const tries = all.filter(each => each.state === "sending").length, spent = tries >= MAX_TRIES || tries - all.filter(each => each.reason === "not_sent").length >= MAX_LEFT;
      const end = row.state === "delivered" || row.state === "refused" ? row.state : row.state === "absent" && spent ? "not_received" : null;
      if (end && this.waiting().some(each => each.execution === execution)) this.#end(now, execution, end);
      sendingsOf(this.#db);
      return row;
    });
    guarded(() => this.#cut());
    return step;
  }
  /** Whose package it is and which one comes from what this registry noted, never from the caller. */
  #appendSending(change: { readonly state: "sending" } | Outcome, execution: number, now: number): Sending {
    const packed = this.#db.prepare<[number], Pick<Sending, "taken_id" | "recipient" | "package_sha256" | "package_bytes">>(`SELECT taken_id, recipient, package_sha256, package_bytes
      FROM deliveries WHERE execution = ? AND state = 'packed' ORDER BY sequence DESC LIMIT 1`).get(execution) ?? workRefusal();
    const before = this.#db.prepare<[], Sending>("SELECT * FROM sendings ORDER BY sequence DESC LIMIT 1").get();
    const row = { reason: null, receipt_sha256: null, payer: null, cents: null, payment: null, ...change, ...packed, execution, sequence: (before?.sequence ?? 0) + 1, at_ms: now, previous_sha256: before?.sha256 ?? null };
    const stored: Sending = { ...row, sha256: sendingDigest(row) };
    this.#db.prepare(`INSERT INTO sendings (${[...SENDING_FIELDS, "sha256"].join(",")}) VALUES (${[...SENDING_FIELDS, "sha256"].map(key => "@" + key).join(",")})`).run(stored);
    return stored;
  }

  /** Cheap service revocation check: private files, witness and switch only, never the policy or job history.
   * A clock behind the history is deliberately not an off switch; the next round waits for it. */
  off(): Off | null { return guarded(() => { this.#fresh(); return this.#off(); }); }

  /** What holds at this moment, whatever was recorded. `counts`: this job may still be done now. */
  status(): {
    /** `clock`: it is behind the last decision, so nothing is taken until it has caught up. */
    readonly on: boolean; readonly off: Off | "clock" | null; readonly limits: { readonly number: number; readonly sha256: string; readonly policy: WorkPolicy } | null;
    readonly open: boolean; readonly hours: { readonly startMs: number; readonly endMs: number } | null;
    /** Everything active and the last fifty. */
    readonly taken: readonly (Taken & { readonly counts: boolean })[]; readonly total: number;
  } {
    return guarded(() => { this.#fresh(); return this.#db.transaction(() => {
      const now = Date.now(), number = newest(this.#db), policy = number ? limitsOf(this.#db, number) : null;
      const off: Off | "clock" | null = this.#off() ?? (now < metaOf(this.#db).lastMs ? "clock" : null), hours = policy && openHours(policy, now);
      return {
        on: off === null, off, limits: policy && { number, sha256: policySha256(policyText(policy)), policy }, open: hours !== null, hours: hours ?? (policy && nextHours(policy, now)),
        taken: takenOf(this.#db, "WHERE state = 'active' OR id > (SELECT max(id) FROM taken) - 50").map(row =>
          ({ ...row, counts: off === null && row.state === "active" && row.startMs <= now && now < row.endMs })),
        total: this.#db.prepare<[], number>("SELECT count(*) FROM taken").pluck().get()!,
      };
    })(); });
  }
  /** The whole registry in one private file with its manifest, only while it is off. Keep the witness elsewhere. */
  backup(file: string): void {
    guarded(() => {
      this.#fresh();
      if (!this.#release || !this.#off()) workRefusal();
      outside(this.#place, file);
      if (present(file) || present(file + ".manifest")) workRefusal();
      const bytes = this.#db.serialize();
      bytes[18] = bytes[19] = 1; // A copy has no write-ahead log. SQLite opens one from memory only with this mark.
      files.privateWrite(file, bytes);
      files.privateWrite(file + ".manifest", manifest(headOf(this.#db), bytes));
    });
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
    this.#release?.();
  }
}
const manifest = (head: string, bytes: Buffer): string => JSON.stringify({ format: 1, head, sha256: createHash("sha256").update(bytes).digest("hex") });
/** A backup lies in a private folder of its own, beside neither the registry nor the witness. */
function outside({ root, witness }: Place, file: string): void {
  if (!absolute(file) || [root, witness].some(each => file === each || file.startsWith(each + path.sep)) ||
      [witness + ".writer-lock", restoring(witness), restored(witness)].some(each => file.startsWith(each))) workRefusal();
  external(file, privateHome()); files.directory(path.dirname(file));
}
/** The owner's stop. It needs no lock, so it also works while a writer runs. It is written first and confirmed only when this is the place
 * in use: a stop for a retired one would change nothing. */
export function requestWorkStop(place: Place): void {
  guarded(() => {
    files.regular(path.join(place.root, FILE)); files.readText(place.witness); files.requestStop(place.root);
    WorkRegistry.view(place).close();
  });
}
