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
import { createFlag } from "./create-flag";
import { reviewValues, saleAgrees } from "./decide";
import { identityOfRow } from "./identity";
import { identityOfSale, type SaleFields } from "./identity-sale";
import {
  hasIgnoredSibling,
  ignoreStillUnmatched,
  SAME_UID_AS_IGNORED,
} from "./ignore-row";
import { isEuroOrUnstated, type IngestOptions } from "./ingest";
import { linkDocumentToInvoice } from "./link";
import { methodOfVia } from "./link-method";
import { normalizeTaxId } from "./normalize-number";
import { withOrgLock } from "./lock";
import { reconcileDocument } from "./reconcile";
import type { Decision, DocumentIdentity } from "./reconcile-types";
import type { IngestOutcome } from "./types";

type Link = Extract<Decision, { kind: "link" }>;
type Review = Extract<Decision, { kind: "review" }>;

/** A missing number holds the record as a possible duplicate; any other review is a number conflict. */
export function saleFlagKind(decision: Review) {
  return decision.reason === "number_missing"
    ? DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE
    : DOCUMENT_FLAG_KIND.NUMBER_CONFLICT;
}

/** The card of a review: it names the first invoice the decision found. */
async function raiseSaleFlag(
  orgId: string,
  row: InboundDocument,
  decision: Review,
): Promise<IngestOutcome> {
  const found = decision.candidates.find((t) => t.type === "invoice");
  if (found?.type !== "invoice") {
    throw new Error("A review of a sale invoice names an invoice");
  }
  const identity = identityOfRow(row);
  const flagId = await createFlag(
    orgId,
    saleFlagKind(decision),
    { type: "invoice", id: found.id },
    {
      id: row.id,
      amount: identity.amount ?? "0",
      bookedVat: identity.bookedVat,
      differences: decision.differences,
      reason: decision.reason,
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
 * Links the row to the invoice the decision named. The invoice is read again
 * under its lock: one edited or cancelled since the decision takes no record
 * and gets a card with what differs now. Null when the invoice is gone or the
 * row was settled meanwhile.
 */
async function linkSaleRow(
  orgId: string,
  row: InboundDocument,
  identity: DocumentIdentity,
  decision: Link,
): Promise<IngestOutcome | null> {
  const { target } = decision;
  if (target.type !== "invoice") return null;
  const country = await countryOf(orgId);
  // Tax IDs are compared the way `reconcileDocument` compared them.
  const arriving = {
    ...identity,
    partyTaxId: normalizeTaxId(identity.partyTaxId, country),
  };
  const seen: { ours?: DocumentIdentity } = {};
  const agrees = (sale: SaleFields) => {
    seen.ours = identityOfSale("invoice", sale, country);
    // A UID or MARK link was decided on the sibling record's values, which the
    // invoice's own totals need not equal; only a cancellation stops it.
    return decision.via === "number_amount"
      ? saleAgrees(seen.ours, arriving)
      : !seen.ours.cancelled;
  };
  const method = methodOfVia(decision.via);
  const linked = await db.transaction((tx) =>
    linkDocumentToInvoice(tx, orgId, row.id, target.id, method, agrees),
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
  return { kind: "linked", inboundDocumentId: row.id, invoiceId: target.id };
}

/** No invoice is the record: ignore it, leave it for a person, or build the external invoice (euro only). */
async function buildSale(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const unmatched = { kind: "unmatched", inboundDocumentId: row.id } as const;
  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  if (options.manualOnly) return unmatched;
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
    throw new Error("Only a sale becomes an invoice");
  }
  if (await hasIgnoredSibling(orgId, row)) {
    await ignoreStillUnmatched(orgId, row.id, SAME_UID_AS_IGNORED);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const identity = identityOfRow(row);
  const decision = await reconcileDocument(orgId, identity);
  if (decision.kind === "review") return raiseSaleFlag(orgId, row, decision);
  const linked =
    decision.kind === "link"
      ? await linkSaleRow(orgId, row, identity, decision)
      : null;
  return linked ?? buildSale(orgId, row, options);
}

/**
 * Settles a stored sale row that is UNMATCHED and has no review reason: ignored
 * with its UID sibling, flagged for a person, linked to the invoice it is, or
 * built as an external invoice. A sale credit note is settled by
 * `settleCreditNote`. The caller holds the organisation's turn; this takes it
 * again (re-entrant). Nothing here numbers, sends or submits anything to a tax
 * system.
 */
export function settleSale(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  return withOrgLock(orgId, () => settleLocked(orgId, row, options));
}
