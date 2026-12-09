import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  organisations,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { linkDocumentToCreditNote } from "./link";
import { matchIssuedCreditNote } from "./match-credit-note";
import type { IngestOptions } from "./ingest";
import type { IngestOutcome } from "./types";

/** Link, flag, ignore or build one issued credit note row; only an issued row is built. */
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
    await db
      .update(inboundDocuments)
      .set({
        status: INBOUND_DOCUMENT_STATUS.IGNORED,
        ignoreReason: options.ignoreIfUnmatched,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inboundDocuments.id, row.id),
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        ),
      );
    return { kind: "ignored", inboundDocumentId: row.id };
  }

  const { creditNoteId } = await buildCreditNote(row);
  return {
    kind: "created_credit_note",
    inboundDocumentId: row.id,
    creditNoteId,
  };
}
