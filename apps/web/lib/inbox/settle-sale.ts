import { and, eq } from "drizzle-orm";
import {
  DOCUMENT_FLAG_KIND,
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_STATUS,
  inboxItems,
  organisations,
  type InboxItem,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import { candidatesOf, createFlag } from "./create-flag";
import { reviewValues, saleAgrees } from "./decide";
import { identityOfRow } from "./identity";
import { identityOfSale, type SaleFields } from "./identity-sale";
import {
  hasIgnoredSibling,
  ignoreStillUnmatched,
  SAME_UID_AS_IGNORED,
} from "./ignore-row";
import { isStatedEuro, type IngestOptions } from "./ingest";
import { linkRowToSaleDocument } from "./link";
import { methodOfVia } from "./link-method";
import { documentTaxIdKey } from "./tax-id-key";
import { withOrgLock } from "./lock";
import { writeSourceSale } from "./source-sale";
import { reconcileDocument } from "./reconcile";
import type { Decision, DocumentIdentity } from "./reconcile-types";
import { type IngestOutcome } from "./types";
import { isCredit } from "./document-kind";

type Link = Extract<Decision, { kind: "link" }>;
type Review = Extract<Decision, { kind: "review" }>;

/** A missing number holds the record as a possible duplicate; any other review is a number conflict. */
function saleFlagKind(decision: Review) {
  return decision.reason === "number_missing"
    ? DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE
    : DOCUMENT_FLAG_KIND.NUMBER_CONFLICT;
}

/**
 * The card of a review. It names the first invoice or credit note the
 * decision found.
 */
async function raiseSaleFlag(
  db: Db,
  orgId: string,
  row: InboxItem,
  decision: Review,
): Promise<IngestOutcome> {
  const found = decision.candidates.find(
    (t) => t.type === "invoice" || t.type === "credit_note",
  );
  const identity = identityOfRow(row);
  const flagId = await createFlag(
    db,
    orgId,
    saleFlagKind(decision),
    found?.type === "invoice" || found?.type === "credit_note"
      ? { type: found.type, id: found.id }
      : null,
    {
      id: row.id,
      amount: identity.amount ?? "0",
      bookedVat: identity.bookedVat,
      differences: decision.differences,
      reason: decision.reason,
      candidates: candidatesOf(decision),
    },
  );
  return { kind: "flagged", inboxItemId: row.id, flagIds: [flagId] };
}

async function countryOf(db: Db, orgId: string): Promise<string> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  return org.countryCode;
}

/**
 * Links the row to the invoice or credit note the decision named, re-reading
 * it under its lock: one edited or cancelled since takes no record and gets a
 * card with what differs now. Null when the document is gone or the row was
 * settled meanwhile.
 */
async function linkSaleRow(
  db: Db,
  orgId: string,
  row: InboxItem,
  identity: DocumentIdentity,
  decision: Link,
): Promise<IngestOutcome | null> {
  const { target } = decision;
  const docType = target.type;
  if (docType !== "invoice" && docType !== "credit_note") return null;
  const country = await countryOf(db, orgId);
  // Tax IDs are compared the way `reconcileDocument` compared them.
  const arriving = {
    ...identity,
    partyTaxId: documentTaxIdKey(identity.partyTaxId, null, country),
  };
  const seen: { ours?: DocumentIdentity } = {};
  const agrees = (sale: SaleFields) => {
    seen.ours = identityOfSale(docType, sale, country);
    // A UID or MARK link was decided on the sibling record's values, which the
    // document's own totals need not equal; only a cancellation stops it.
    return decision.via === "number_amount"
      ? saleAgrees(seen.ours, arriving)
      : !seen.ours.cancelled;
  };
  const method = methodOfVia(decision.via);
  const linked = await db.transaction((tx) =>
    linkRowToSaleDocument(tx, orgId, {
      kind: docType,
      rowId: row.id,
      documentId: target.id,
      method,
      agrees,
    }),
  );
  if (linked === "lost") return null;
  if (linked === "differs") {
    // A UID or MARK link is refused only for a cancellation.
    const refused: Review =
      decision.via === "number_amount"
        ? reviewValues([{ target, identity: seen.ours! }], arriving)
        : {
            kind: "review",
            reason: "cancelled",
            candidates: [target],
            differences: [],
          };
    return raiseSaleFlag(db, orgId, row, refused);
  }
  return docType === "invoice"
    ? { kind: "linked", inboxItemId: row.id, invoiceId: target.id }
    : { kind: "linked", inboxItemId: row.id, creditNoteId: target.id };
}

/** No document is the record: ignore it, leave it for a person, or write the external invoice (euro only) or credit note. */
async function buildSale(
  orgId: string,
  row: InboxItem,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const unmatched = { kind: "unmatched", inboxItemId: row.id } as const;
  if (options.ignoreIfUnmatched) {
    const reason = options.ignoreIfUnmatched;
    await inOrg({ orgId }, (db) =>
      ignoreStillUnmatched(db, orgId, row.id, reason),
    );
    return { kind: "ignored", inboxItemId: row.id };
  }
  if (options.manualOnly) return unmatched;
  const credit = isCredit(row.kind);
  if (!options.readSale || (!credit && !isStatedEuro(row.currency))) {
    return unmatched;
  }
  const sale = options.readSale(row);
  const { documentId } = await inOrg({ orgId }, (db) =>
    writeSourceSale(db, orgId, row, sale),
  );
  return credit
    ? {
        kind: "created_credit_note",
        inboxItemId: row.id,
        creditNoteId: documentId,
      }
    : { kind: "created_invoice", inboxItemId: row.id, invoiceId: documentId };
}

/** Ignores, flags or links the row; a row that none of these settles is returned to be built. */
async function screenSale(db: Db, orgId: string, given: InboxItem) {
  const done = (outcome: IngestOutcome) => ({ outcome });
  // The row is read again in the turn: one settled meanwhile is not settled twice.
  const [row] = await db
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.id, given.id),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      ),
    );
  if (!row) return done({ kind: "duplicate", inboxItemId: given.id });
  if (row.direction !== INBOX_ITEM_DIRECTION.SALE) {
    throw new Error("Only a sale becomes an invoice or credit note");
  }
  if (await hasIgnoredSibling(db, orgId, row)) {
    await ignoreStillUnmatched(db, orgId, row.id, SAME_UID_AS_IGNORED);
    return done({ kind: "ignored", inboxItemId: row.id });
  }
  const identity = identityOfRow(row);
  const decision = await reconcileDocument(db, orgId, identity);
  if (decision.kind === "review") {
    return done(await raiseSaleFlag(db, orgId, row, decision));
  }
  const linked =
    decision.kind === "link"
      ? await linkSaleRow(db, orgId, row, identity, decision)
      : null;
  return linked ? done(linked) : { row };
}

async function settleLocked(
  orgId: string,
  given: InboxItem,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const read = await inOrg({ orgId }, (db) => screenSale(db, orgId, given));
  // The sale is read outside the scope and written in its own.
  return "outcome" in read ? read.outcome : buildSale(orgId, read.row, options);
}

/**
 * Settles an UNMATCHED sale row with no review reason: ignored with its UID
 * sibling, flagged for review, linked to its invoice or credit note, or built
 * as an external invoice or credit note. Caller holds the org turn; this
 * re-takes it (re-entrant). Nothing numbers, sends, or submits.
 */
export function settleSale(
  orgId: string,
  row: InboxItem,
  options: IngestOptions,
): Promise<IngestOutcome> {
  return withOrgLock(orgId, () => settleLocked(orgId, row, options));
}
