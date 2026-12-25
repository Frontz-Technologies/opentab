import { and, eq } from "drizzle-orm";
import {
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_STATUS,
  inboundDocuments,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { candidatesOf, createFlag } from "./create-flag";
import { reviewValues, saleAgrees } from "./decide";
import { identityOfRow } from "./identity";
import { identityOfSale, type SaleFields } from "./identity-sale";
import {
  hasIgnoredSibling,
  ignoreStillUnmatched,
  SAME_UID_AS_IGNORED,
} from "./ignore-row";
import { isEuroOrUnstated, type IngestOptions } from "./ingest";
import { linkDocumentToCreditNote, linkDocumentToInvoice } from "./link";
import { methodOfVia } from "./link-method";
import { documentTaxIdKey } from "./tax-id-key";
import { withOrgLock } from "./lock";
import { reconcileDocument } from "./reconcile";
import type { Decision, DocumentIdentity } from "./reconcile-types";
import { SOURCE_RECORD_KIND, type IngestOutcome } from "./types";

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
  orgId: string,
  row: InboundDocument,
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
      ? {
          type: found.type,
          id: found.id,
          ...("document" in found && { document: true as const }),
        }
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
  return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
}

async function countryOf(orgId: string): Promise<string | null> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.countryCode ?? null;
}

/**
 * Links the row to the invoice or credit note the decision named, re-reading
 * it under its lock: one edited or cancelled since takes no record and gets a
 * card with what differs now. Null when the document is gone or the row was
 * settled meanwhile.
 */
async function linkSaleRow(
  orgId: string,
  row: InboundDocument,
  identity: DocumentIdentity,
  decision: Link,
): Promise<IngestOutcome | null> {
  const { target } = decision;
  const docType = target.type;
  if (docType !== "invoice" && docType !== "credit_note") return null;
  const country = await countryOf(orgId);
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
    docType === "invoice"
      ? linkDocumentToInvoice(tx, orgId, row.id, target.id, method, agrees)
      : linkDocumentToCreditNote(tx, orgId, row.id, target.id, method, agrees),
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
    return raiseSaleFlag(orgId, row, refused);
  }
  return docType === "invoice"
    ? { kind: "linked", inboundDocumentId: row.id, invoiceId: target.id }
    : { kind: "linked", inboundDocumentId: row.id, creditNoteId: target.id };
}

/** No document is the record: ignore it, leave it for a person, or build the external invoice (euro only) or credit note. */
async function buildSale(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const unmatched = { kind: "unmatched", inboundDocumentId: row.id } as const;
  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(db, orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  if (options.manualOnly) return unmatched;
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    if (!options.buildCreditNote) return unmatched;
    const { creditNoteId } = await options.buildCreditNote(row);
    return {
      kind: "created_credit_note",
      inboundDocumentId: row.id,
      creditNoteId,
    };
  }
  if (!options.buildInvoice || !isEuroOrUnstated(row.currency)) {
    return unmatched;
  }
  const { invoiceId } = await options.buildInvoice(row);
  return { kind: "created_invoice", inboundDocumentId: row.id, invoiceId };
}

async function settleLocked(
  orgId: string,
  given: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  // The row is read again in the turn: one settled meanwhile is not settled twice.
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, given.id),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    );
  if (!row) return { kind: "duplicate", inboundDocumentId: given.id };
  if (row.direction !== INBOUND_DOCUMENT_DIRECTION.SALE) {
    throw new Error("Only a sale becomes an invoice or credit note");
  }
  if (await hasIgnoredSibling(db, orgId, row)) {
    await ignoreStillUnmatched(db, orgId, row.id, SAME_UID_AS_IGNORED);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const identity = identityOfRow(row);
  const decision = await reconcileDocument(db, orgId, identity);
  if (decision.kind === "review") return raiseSaleFlag(orgId, row, decision);
  const linked =
    decision.kind === "link"
      ? await linkSaleRow(orgId, row, identity, decision)
      : null;
  return linked ?? buildSale(orgId, row, options);
}

/**
 * Settles an UNMATCHED sale row with no review reason: ignored with its UID
 * sibling, flagged for review, linked to its invoice or credit note, or built
 * as an external invoice or credit note. Caller holds the org turn; this
 * re-takes it (re-entrant). Nothing numbers, sends, or submits.
 */
export function settleSale(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  return withOrgLock(orgId, () => settleLocked(orgId, row, options));
}
