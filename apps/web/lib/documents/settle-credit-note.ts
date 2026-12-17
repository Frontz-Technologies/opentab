import { eq } from "drizzle-orm";
import {
  documentFlags,
  INBOUND_DOCUMENT_SOURCE,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { canDraftWithRealRate } from "./draft-expense";
import { ignoreStillUnmatched } from "./ignore-row";
import { linkDocumentToCreditNote } from "./link";
import { matchIssuedCreditNote } from "./match-credit-note";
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
 * A received credit note becomes an expense with negative amounts. It is never
 * compared with the org's expenses: it must not link to a positive one. The
 * source row and the expense key are the only duplicate checks (one build per
 * UID).
 */
async function settleReceivedCreditNote(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  if (options.manualOnly || !options.build) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }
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
