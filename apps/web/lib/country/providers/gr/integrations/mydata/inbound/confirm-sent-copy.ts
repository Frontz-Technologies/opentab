// What the sync tells about our own sent documents. A record that carries the
// MARK a person stated, and agrees on number, date and total, confirms it. An
// own send that got no clear answer and is found by number is confirmed the
// same way, so that nobody sends it again. Nothing is sent to the authority.

import { and, desc, eq, isNull, ne } from "drizzle-orm";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  documents,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { recordActivityInTx } from "@/lib/activities";
import { DocumentNotFoundError, Money, lockDocument } from "@/lib/books";
import { normalizeDocumentNumber } from "@/lib/documents";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { currentCopies, sendOutcome } from "@/lib/country/send-outcome";

const INTEGRATION = "mydata";

export type SentCopy =
  | { kind: "none" }
  | { kind: "confirmed"; documentId: string }
  | { kind: "differs"; documentId: string };

/** Number, date and total of the record against the document. */
function agrees(doc: Document, invoice: ParsedInvoice): boolean {
  const h = invoice.invoiceHeader;
  const number = [h.series, h.aa]
    .map((p) => p.trim())
    .filter(Boolean)
    .join(" ");
  const total = invoice.invoiceSummary.totalGrossValue;
  return (
    normalizeDocumentNumber(doc.number ?? "") ===
      normalizeDocumentNumber(number) &&
    doc.issueDate === h.issueDate &&
    new Money(doc.taxInclusiveTotal).eq(total || "0")
  );
}

/** The attempt that says what the authority holds for the document, newest first. */
async function currentAttempt(db: Db, orgId: string, documentId: string) {
  const rows = await db
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.orgId, orgId),
        eq(submissions.documentId, documentId),
        eq(submissions.kind, INTEGRATION),
      ),
    )
    .orderBy(desc(submissions.createdAt));
  return currentCopies(rows)[0];
}

/** An own send with no clear answer and no MARK: failed, and nothing said what happened. */
const isUnclearSend = (s: typeof submissions.$inferSelect): boolean =>
  s.externalId === null &&
  (s.status === STATUS.FAILED || s.status === STATUS.FAILED_PERMANENT) &&
  sendOutcome({
    status: s.status,
    errorCode: s.errorCode,
    attemptCount: s.attemptCount,
    hasResponse: s.responseJson !== null,
  }) === "unclear";

/** What the sync's record is, among our documents: a stated MARK, or an unclear send found by number. */
async function candidate(
  db: Db,
  orgId: string,
  invoice: ParsedInvoice,
  kind: "invoice" | "credit_note",
) {
  const ofOurs = and(
    eq(documents.orgId, orgId),
    eq(documents.kind, kind),
    eq(documents.issuer, "opentab"),
    isNull(documents.deletedAt),
  );
  const [stated] = await db
    .select({ doc: documents, sub: submissions })
    .from(submissions)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, submissions.orgId),
        eq(documents.id, submissions.documentId),
      ),
    )
    .where(
      and(
        ofOurs,
        eq(submissions.orgId, orgId),
        eq(submissions.kind, INTEGRATION),
        eq(submissions.externalId, invoice.mark),
        eq(submissions.status, STATUS.STATED),
      ),
    )
    .limit(1);
  if (stated) return stated;
  const found = await db
    .select()
    .from(documents)
    .where(
      and(
        ofOurs,
        eq(documents.issueDate, invoice.invoiceHeader.issueDate),
        ne(documents.status, "draft"),
      ),
    );
  const same = found.filter((d) => agrees(d, invoice));
  const sent = [];
  for (const doc of same) {
    const sub = await currentAttempt(db, orgId, doc.id);
    if (sub && isUnclearSend(sub)) sent.push({ doc, sub });
  }
  return sent.length === 1 ? sent[0] : null;
}

/**
 * Locks the document, then the attempt, the order `resolve-submission` takes,
 * and writes the confirmation where the attempt still has the state it was
 * seen in. A repeat finds nothing to confirm.
 */
async function confirm(
  db: Db,
  orgId: string,
  found: { doc: Document; sub: typeof submissions.$inferSelect },
  invoice: ParsedInvoice,
): Promise<boolean> {
  const { doc, sub } = found;
  return db.transaction(async (tx) => {
    try {
      await lockDocument(tx, orgId, doc.id);
    } catch (e) {
      if (e instanceof DocumentNotFoundError) return false;
      throw e;
    }
    const [now] = await tx
      .select()
      .from(submissions)
      .where(and(eq(submissions.id, sub.id), eq(submissions.orgId, orgId)))
      .for("update");
    if (!now || now.status !== sub.status || now.updatedAt > sub.updatedAt) {
      return false;
    }
    const [taken] = await tx
      .select({ id: submissions.id })
      .from(submissions)
      .where(
        and(
          eq(submissions.orgId, orgId),
          eq(submissions.externalId, invoice.mark),
          ne(submissions.id, sub.id),
        ),
      )
      .limit(1);
    if (taken) return false;
    await tx
      .update(submissions)
      .set({
        status: STATUS.CONFIRMED,
        externalId: invoice.mark,
        qrUrl: invoice.qrCodeUrl ?? now.qrUrl,
        errorCode: null,
        errorMessage: null,
        submittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(submissions.id, sub.id), eq(submissions.orgId, orgId)));
    await recordActivityInTx(tx, {
      orgId,
      entityType: ENTITY_TYPE.DOCUMENT,
      entityId: doc.id,
      userId: null,
      type: ACTIVITY_TYPE.DOCUMENT_SUBMISSION_RESOLVED,
      payload: {
        kind: doc.kind,
        integration: INTEGRATION,
        answer: "present",
        stored: "present",
        confirmed: true,
        externalId: invoice.mark,
        by: "sync",
      },
    });
    return true;
  });
}

/**
 * The record of the sync against our own sent documents. `confirmed`: the
 * attempt is now CONFIRMED. `differs`: it carries a MARK a person stated for a
 * document that does not agree; the caller raises the card.
 */
export async function confirmSentCopy(
  db: Db,
  orgId: string,
  invoice: ParsedInvoice,
  kind: "invoice" | "credit_note",
): Promise<SentCopy> {
  const found = await candidate(db, orgId, invoice, kind);
  if (!found) return { kind: "none" };
  const documentId = found.doc.id;
  if (!agrees(found.doc, invoice)) return { kind: "differs", documentId };
  return (await confirm(db, orgId, found, invoice))
    ? { kind: "confirmed", documentId }
    : { kind: "none" };
}

/** The card for a stated MARK whose document does not agree with the record. */
export async function raiseStatedDiffers(
  db: Db,
  orgId: string,
  inboundDocumentId: string,
  documentId: string,
): Promise<void> {
  await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
      inboundDocumentId,
      documentId,
    })
    .onConflictDoNothing();
}
