import { eq } from "drizzle-orm";
import {
  INBOUND_DOCUMENT_SOURCE,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { ignoreStillUnmatched } from "./ignore-row";
import { linkDocumentToCreditNote } from "./link";
import { matchIssuedCreditNote } from "./match-credit-note";
import type { IngestOptions } from "./ingest";
import type { IngestOutcome } from "./types";

/**
 * Settles a stored issued credit note record: link it to the credit note the
 * user typed in or imported (same number, tax ID and total), leave it for a
 * person when a credit note has the same number or looks like a copy, ignore
 * it when it was cancelled before it was seen, and otherwise build the
 * external credit note. Only an issued one, in euro, may become a credit note
 * of its own; any other stays unmatched.
 */
export async function settleCreditNote(
  orgId: string,
  row: InboundDocument,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const { buildCreditNote } = options;
  if (
    options.manualOnly ||
    !buildCreditNote ||
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED ||
    (row.currency !== null && row.currency.toUpperCase() !== "EUR")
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
    // The target vanished between match and link: treat the record as unmatched.
  } else if (match.kind !== "none") {
    // Never a second credit note next to one a person has to look at.
    return { kind: "unmatched", inboundDocumentId: row.id };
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
