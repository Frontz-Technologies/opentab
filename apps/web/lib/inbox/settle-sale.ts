import { eq } from "drizzle-orm";
import {
  DOCUMENT_FLAG_KIND,
  organisations,
  type InboxItem,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { candidatesOf, createFlag } from "./create-flag";
import { wasReplaced } from "./cancel-source";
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
 * Re-reads under its lock: a document edited or cancelled since takes no record
 * and gets a card. Null: it is gone, or the row was settled meanwhile.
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
    ? { kind: "linked", inboxItemId: row.id, documentId: target.id }
    : { kind: "linked", inboxItemId: row.id, documentId: target.id };
}

/**
 * Ignores, flags, links, or writes the external sale (invoices in euro only).
 * Nothing numbers, sends or submits.
 */
export async function settleSaleIn(
  db: Db,
  orgId: string,
  row: InboxItem,
  options: IngestOptions,
): Promise<IngestOutcome> {
  if (await hasIgnoredSibling(db, orgId, row)) {
    await ignoreStillUnmatched(db, orgId, row.id, SAME_UID_AS_IGNORED);
    return { kind: "ignored", inboxItemId: row.id };
  }
  const identity = identityOfRow(row);
  const decision = await reconcileDocument(db, orgId, identity);
  if (decision.kind === "review") {
    const { ignoreIfUnmatched } = options;
    if (ignoreIfUnmatched && (await wasReplaced(db, orgId, row.id, decision))) {
      await ignoreStillUnmatched(db, orgId, row.id, ignoreIfUnmatched);
      return { kind: "ignored", inboxItemId: row.id };
    }
    return raiseSaleFlag(db, orgId, row, decision);
  }
  const linked =
    decision.kind === "link"
      ? await linkSaleRow(db, orgId, row, identity, decision)
      : null;
  if (linked) return linked;

  const unmatched = { kind: "unmatched", inboxItemId: row.id } as const;
  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(db, orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboxItemId: row.id };
  }
  if (row.manualOnly) return unmatched;
  const credit = isCredit(row.kind);
  if (!options.readSale || (!credit && !isStatedEuro(row.currency))) {
    return unmatched;
  }
  const { documentId } = await writeSourceSale(
    db,
    orgId,
    row,
    options.readSale(row),
  );
  return credit
    ? {
        kind: "created_credit_note",
        inboxItemId: row.id,
        documentId: documentId,
      }
    : { kind: "created_invoice", inboxItemId: row.id, documentId: documentId };
}
