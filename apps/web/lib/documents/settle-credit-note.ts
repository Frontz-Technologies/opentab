import { eq } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_SOURCE,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { canDraftWithRealRate } from "./draft-expense";
import { ignoreStillUnmatched } from "./ignore-row";
import { createFlag } from "./create-flag";
import { identityOfRow } from "./identity";
import { linkDocumentToCreditNote, linkDocumentToExpense } from "./link";
import { canonicalFromDecision } from "./match";
import { matchIssuedCreditNote } from "./match-credit-note";
import { reconcileDocument } from "./reconcile";
import type { IngestOptions } from "./ingest";
import type { IngestOutcome } from "./types";

/**
 * The outcome of a builder: a created expense, a link to the expense another
 * record of the same document booked (`replayed`), or the flags it raised.
 */
export function builtOutcome(
  inboundDocumentId: string,
  built: { expenseId: string; replayed?: boolean } | { flagIds: string[] },
): IngestOutcome {
  if (!("expenseId" in built)) {
    return { kind: "flagged", inboundDocumentId, flagIds: built.flagIds };
  }
  return {
    kind: built.replayed ? "linked" : "created",
    inboundDocumentId,
    expenseId: built.expenseId,
  };
}

/**
 * The negative expense a received credit note already is, when it arrived
 * another way (typed in, or from another source): linked when one strong match
 * agrees, flagged for a person when it is unclear. Amounts are compared
 * unsigned and only against negative expenses, never a positive one. Null
 * when nothing matches.
 */
async function matchReceivedCreditNote(
  orgId: string,
  row: InboundDocument,
): Promise<IngestOutcome | null> {
  const match = canonicalFromDecision(
    await reconcileDocument(orgId, identityOfRow(row), {
      includeWaiting: false,
    }),
  );
  if (match.kind === "none") return null;
  if (match.kind === "linked" && match.target.type === "expense") {
    const expenseId = match.target.id;
    const linked = await db.transaction((tx) =>
      linkDocumentToExpense(tx, orgId, row, expenseId, match.method),
    );
    return linked
      ? { kind: "linked", inboundDocumentId: row.id, expenseId }
      : null;
  }
  if (match.kind === "linked") return null;
  // The totals carry opposite signs, so a person decides, never a mismatch card.
  const flagId = await createFlag(
    orgId,
    DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
    match.target,
    {
      id: row.id,
      amount: row.amount ?? "0",
      bookedVat: row.bookedVat,
      ...("differences" in match && { differences: match.differences }),
    },
  );
  return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
}

/**
 * A received credit note becomes an expense with negative amounts, unless a
 * negative expense of the same credit note already exists
 * (`matchReceivedCreditNote`). One build per UID: the source row and the
 * expense key are the other duplicate checks.
 */
async function settleReceivedCreditNote(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  if (options.manualOnly || !options.build) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }
  const found = await matchReceivedCreditNote(orgId, row);
  if (found) return found;
  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const usable = await canDraftWithRealRate(orgId, {
    currency: row.currency,
    issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
  });
  if (!usable) return { kind: "unmatched", inboundDocumentId: row.id };
  return builtOutcome(row.id, await options.build(row));
}

/** Settles one credit note row: a received one, or a transmitted purchase (13.31, 14.31), becomes a negative expense; an issued one is linked, flagged, ignored or built as a credit note. */
export async function settleCreditNote(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
  purchase = false,
): Promise<IngestOutcome> {
  const { buildCreditNote } = options;
  if (purchase || row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED) {
    return settleReceivedCreditNote(orgId, row, options);
  }
  if (
    options.manualOnly ||
    !buildCreditNote ||
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED
  ) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const match = await matchIssuedCreditNote(orgId, row, org?.countryCode);

  if (match.kind === "linked") {
    const linked = await db.transaction((tx) =>
      linkDocumentToCreditNote(
        tx,
        orgId,
        row.id,
        match.creditNoteId,
        match.method,
      ),
    );
    if (linked) {
      return {
        kind: "linked",
        inboundDocumentId: row.id,
        creditNoteId: match.creditNoteId,
      };
    }
  } else if (match.kind !== "none") {
    // A person decides in Documents; building now could count the credit twice.
    const [flag] = await db
      .insert(documentFlags)
      .values({
        orgId,
        kind: match.kind, // the match kinds are the flag kinds
        inboundDocumentId: row.id,
        detailJson: { documentAmount: row.amount, canonicalAmount: null },
      })
      .returning({ id: documentFlags.id });
    return {
      kind: "flagged",
      inboundDocumentId: row.id,
      flagIds: [flag.id],
    };
  }

  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }

  const { creditNoteId } = await buildCreditNote(row);
  return {
    kind: "created_credit_note",
    inboundDocumentId: row.id,
    creditNoteId,
  };
}
