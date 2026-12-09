import { eq } from "drizzle-orm";
import {
  DOCUMENT_FLAG_KIND,
  documentFlags,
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
 * Settles a stored issued credit note row: 1) same number, tax ID and total as
 * one the user typed in or imported: link it; 2) same number or a likely copy:
 * flag it for a person; 3) cancelled before it was seen: ignore it; 4) build
 * the external credit note. Only an issued row is built.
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
    // The target vanished between match and link: treat the record as unmatched.
  } else if (match.kind !== "none") {
    // A person decides in Documents; building now could count the credit twice.
    const [flag] = await db
      .insert(documentFlags)
      .values({
        orgId,
        kind: DOCUMENT_FLAG_KIND[
          match.kind === "number_conflict"
            ? "NUMBER_CONFLICT"
            : "POSSIBLE_DUPLICATE"
        ],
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
