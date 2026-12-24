/** The operator's decision, and the only way from a proposal into the books. Never import this for the agent. */
import type Database from "better-sqlite3";
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, postEntry, recordHold, type Receipt } from "../ledger/ledger.js";
import { readProposal, refuse, requireCommitment, usableCents, type Proposal } from "./store.js";

export type Decision = "accepted" | "rejected";

function book(db: Database.Database, { id, kind, category, amountCents, settles }: Proposal): Receipt {
  const fact = { entityId: "parent", reference: `proposal:${id}`, amountCents };
  if (kind === "commitment") return recordHold(db, { ...fact, kind });
  if (kind === "income") {
    const known = INCOME_CATEGORIES.find(each => each === category);
    if (known) return postEntry(db, { ...fact, kind, category: known });
  } else {
    const known = EXPENSE_CATEGORIES.find(each => each === category);
    if (known) return postEntry(db, { ...fact, kind, category: known, ...(settles === null ? {} : { commitmentRef: settles }) });
  }
  throw new Error("Invalid proposal.");
}

/** Everything that was true when it was proposed has to be true now. */
function recheck(db: Database.Database, proposal: Proposal): void {
  const { id, amountCents, transferId, settles, createdMs } = proposal;
  if (Date.now() < createdMs) refuse("The clock of this machine is earlier than the proposal. Correct it first.");
  if (transferId !== null && usableCents(db, transferId) !== amountCents) throw new Error("The payment has changed.");
  if (settles !== null) requireCommitment(db, settles, amountCents);
  const reference = `proposal:${id}`;
  if (db.prepare(`SELECT 1 FROM ledger_entries WHERE entity_id = 'parent' AND reference = @reference
      UNION ALL SELECT 1 FROM ledger_holds WHERE entity_id = 'parent' AND reference = @reference`).get({ reference })) {
    refuse(`The books already use the reference ${reference}. Nothing was changed.`);
  }
}

/** The entry and the decision are one write. The same decision again changes nothing. */
export function decideProposal(db: Database.Database, id: number, decision: Decision): { changed: boolean; proposal: Proposal } {
  return db.transaction(() => {
    const proposal = readProposal(db, id);
    if (!proposal) return refuse(`There is no proposal ${id}.`);
    if (proposal.decision === decision) return { changed: false, proposal };
    if (proposal.decision === "void") refuse(`Proposal ${id} is void: it was open when a checkpoint was restored.`);
    if (proposal.decision) refuse(`Proposal ${id} is already ${proposal.decision}. A decision is final.`);
    if (decision === "accepted") {
      recheck(db, proposal);
      if (!book(db, proposal).created) throw new Error("The entry was not new.");
    }
    db.prepare("UPDATE entry_proposals SET decision = ?, decided_ms = max(?, created_ms) WHERE id = ?").run(decision, Date.now(), id);
    const decided = readProposal(db, id);
    if (decided?.decision !== decision) throw new Error("The decision was not stored.");
    return { changed: true, proposal: decided };
  }).immediate();
}
