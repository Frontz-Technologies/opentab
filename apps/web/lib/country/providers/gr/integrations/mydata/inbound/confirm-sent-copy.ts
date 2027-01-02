// What the sync tells about our own sent documents. A record that carries the
// MARK a person stated, and agrees on number, date and total, confirms it. An
// own send that got no clear answer and is found by number is confirmed the
// same way, so that nobody sends it again. Nothing is sent to the authority.

import { and, desc, eq, isNull, ne } from "drizzle-orm";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentLines,
  documentLinks,
  documents,
  organisations,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { SourceRecords } from "@opentab/country-kit";
import { OrgLockTimeoutError, type IngestOutcome } from "@/lib/inbox";
import {
  resolveDocumentType,
  type ParsedInvoice,
} from "@opentab/country-gr/mydata";
import { recordActivityInTx } from "@/lib/activities";
import { normalizeDocumentNumber } from "@/lib/books";
import {
  DocumentNotFoundError,
  Money,
  isServiceUnit,
  lockDocument,
  type UnitCode,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { currentCopies } from "@/lib/country/send-outcome";
import {
  assertMarkFree,
  SubmissionRefusedError,
  UNCLEAR_AFTER_MINUTES,
} from "@/lib/country/resolve-submission";
import { resolveCounterpartCountry } from "../counterpart";
import { sentNumber } from "../sent-number";
import { matchSent } from "./find-sent";

const INTEGRATION = "mydata";

/** One of our documents and the attempt that says what the authority holds for it. */
export interface SentPair {
  doc: Document;
  sub: typeof submissions.$inferSelect;
  via: "stated" | "number";
}

export type SentCopy =
  | { kind: "none" }
  | { kind: "confirmed"; documentId: string }
  | { kind: "differs"; documentId: string }
  /** The record is cancelled at the source: nothing is confirmed; `voided` says whether our document already is. */
  | { kind: "cancelled"; documentId: string; voided: boolean };

/**
 * Whether a record carries the number of our document, spelling aside: as
 * OpenTab writes it, or split into series and number, as other programs do.
 */
export function carriesNumber(
  doc: { kind: string; number: string | null },
  header: { series: string; aa: string },
): boolean {
  if (!doc.number) return false;
  const same = (a: string, b: string) =>
    normalizeDocumentNumber(a) === normalizeDocumentNumber(b);
  const sent = sentNumber(doc.kind, doc.number);
  return (
    (same(header.aa, sent.aa) && same(header.series, sent.series)) ||
    same(`${header.series} ${header.aa}`, doc.number)
  );
}

/** Number, date and total of the record against the document. */
function agrees(doc: Document, invoice: ParsedInvoice): boolean {
  const h = invoice.invoiceHeader;
  const total = invoice.invoiceSummary.totalGrossValue;
  return (
    carriesNumber(doc, h) &&
    doc.issueDate === h.issueDate &&
    new Money(doc.taxInclusiveTotal).eq(total || "0")
  );
}

/** The client's tax number without country prefix and separators. */
const taxKey = (v: string | null | undefined) =>
  (v ?? "")
    .replace(/^(EL|GR)/i, "")
    .replace(/\W/g, "")
    .toUpperCase();

/**
 * The type OpenTab sends the document as: the integration's own rule, read from
 * the document, never from the record. Null when there is none.
 */
async function sentTypeOf(
  db: Db,
  orgId: string,
  doc: Document,
): Promise<string | null> {
  if (doc.kind === "credit_note") {
    const parents = await db
      .select({ id: documentLinks.toDocumentId })
      .from(documentLinks)
      .where(
        and(
          eq(documentLinks.orgId, orgId),
          eq(documentLinks.fromDocumentId, doc.id),
          eq(documentLinks.type, "credits"),
        ),
      );
    return parents.length === 1 ? "5.1" : "5.2";
  }
  if (doc.kind !== "invoice") return null;
  const lines = await db
    .select({ unit: documentLines.unitCode })
    .from(documentLines)
    .where(eq(documentLines.documentId, doc.id));
  return resolveDocumentType({
    contactCountryCode: resolveCounterpartCountry(
      doc.counterpartyCountry,
      doc.counterpartyTaxId,
    ),
    contactVatNumber: doc.counterpartyTaxId,
    isService: lines.some((l) => isServiceUnit(l.unit as UnitCode | null)),
    isCreditNote: false,
    relatedInvoiceId: null,
  });
}

/**
 * The criteria of `matchSent` (the lookup a person's answer uses), run on the
 * record: series and number exactly as sent, issuer tax number and total as
 * sent, the type OpenTab sends for the document, plus the client's tax number
 * when both sides have one. A number that only looks alike does not pass.
 */
async function sentExactly(
  db: Db,
  orgId: string,
  doc: Document,
  invoice: ParsedInvoice,
): Promise<boolean> {
  const [org] = await db
    .select({ taxId: organisations.taxId })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const clientBoth =
    taxKey(doc.counterpartyTaxId) && taxKey(invoice.counterpart?.vatNumber);
  if (
    clientBoth &&
    taxKey(doc.counterpartyTaxId) !== taxKey(invoice.counterpart?.vatNumber)
  ) {
    return false;
  }
  if (!doc.number || !org?.taxId || invoice.issuer?.vatNumber !== org.taxId)
    return false;
  const invoiceType = await sentTypeOf(db, orgId, doc);
  if (!invoiceType) return false;
  const found = matchSent(
    // Whether the record is cancelled is judged by the caller; here only whether it is the document.
    [
      {
        invoices: [{ ...invoice, cancelledByMark: undefined }],
        continuation: null,
        rejected: [],
      } as never,
    ],
    {
      ...sentNumber(doc.kind, doc.number),
      issueDate: doc.issueDate,
      invoiceType,
      issuerVatNumber: org.taxId,
      total: doc.taxInclusiveTotal,
    },
  );
  return found.state === "found";
}

/** The attempt that says what the authority holds for the document, newest first. */
export async function currentAttempt(
  db: Db,
  orgId: string,
  documentId: string,
) {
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

/** An own send with no clear answer and no MARK. */
const isUnclearSend = (s: typeof submissions.$inferSelect): boolean =>
  s.externalId === null && s.unclear;

/** An own send that may be answered by a record: unclear, or pending for good. */
export const isOpenSend = (s: typeof submissions.$inferSelect): boolean =>
  isUnclearSend(s) ||
  (s.status === STATUS.PENDING &&
    s.updatedAt < new Date(Date.now() - UNCLEAR_AFTER_MINUTES * 60_000));

/** Whether the record may answer the document's current attempt: one rule for intake and answer. */
async function pairOf(
  db: Db,
  orgId: string,
  doc: Document,
  invoice: ParsedInvoice,
): Promise<SentPair | null> {
  const sub = await currentAttempt(db, orgId, doc.id);
  if (!sub) return null;
  if (sub.status === STATUS.STATED) {
    return sub.externalId === invoice.mark ? { doc, sub, via: "stated" } : null;
  }
  const numbered =
    carriesNumber(doc, invoice.invoiceHeader) &&
    doc.issueDate === invoice.invoiceHeader.issueDate;
  return numbered && isOpenSend(sub) ? { doc, sub, via: "number" } : null;
}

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
  const stated = await db
    .select({ doc: documents })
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
    );
  for (const { doc } of stated) {
    const pair = await pairOf(db, orgId, doc, invoice);
    if (pair?.via === "stated") return pair;
  }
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
    const pair = await pairOf(db, orgId, doc, invoice);
    if (pair?.via === "number" && isUnclearSend(pair.sub)) sent.push(pair);
  }
  return sent.length === 1 ? sent[0] : null;
}

/**
 * What a record is to one of our documents: it agrees (`confirm`), is another
 * document (`differs`), or agrees and is cancelled at the source. Compared
 * first, so a cancelled record of another document touches nothing.
 */
async function judgeSentCopy(
  db: Db,
  orgId: string,
  pair: SentPair,
  invoice: ParsedInvoice,
): Promise<"confirm" | "differs" | "cancelled"> {
  const alike =
    pair.via === "stated"
      ? agrees(pair.doc, invoice)
      : await sentExactly(db, orgId, pair.doc, invoice);
  if (!alike) return "differs";
  return invoice.cancelledByMark ? "cancelled" : "confirm";
}

/**
 * Locks the document, then the attempt, the order `resolve-submission` takes,
 * and writes the answer where the attempt still has the state it was seen in:
 * CONFIRMED, or CANCELLED when the record is cancelled and our document is
 * void. A repeat finds nothing.
 *
 * @public Exported for its test.
 */
export async function settleSentCopy(
  db: Db,
  orgId: string,
  { doc, sub }: SentPair,
  invoice: ParsedInvoice,
  to: "confirmed" | "cancelled",
): Promise<"done" | "skipped" | "conflict"> {
  return db.transaction(async (tx) => {
    let locked: Document;
    try {
      locked = await lockDocument(tx, orgId, doc.id);
    } catch (e) {
      if (e instanceof DocumentNotFoundError) return "skipped";
      throw e;
    }
    // A cancelled copy settles only a document that is void.
    if (to === "cancelled" && locked.status !== "void") return "skipped";
    const [now] = await tx
      .select()
      .from(submissions)
      .where(and(eq(submissions.id, sub.id), eq(submissions.orgId, orgId)))
      .for("update");
    if (!now || now.status !== sub.status || now.updatedAt > sub.updatedAt) {
      return "skipped";
    }
    // The check a person's answer makes: another attempt holds the MARK, or a source record is linked to another document.
    try {
      await assertMarkFree(
        tx,
        { orgId, documentId: doc.id, integration: INTEGRATION },
        invoice.mark,
        sub.id,
      );
    } catch (e) {
      if (e instanceof SubmissionRefusedError) return "conflict";
      throw e;
    }
    await tx
      .update(submissions)
      .set(
        to === "confirmed"
          ? {
              status: STATUS.CONFIRMED,
              externalId: invoice.mark,
              qrUrl: invoice.qrCodeUrl ?? now.qrUrl,
              errorCode: null,
              errorMessage: null,
              submittedAt: new Date(),
              updatedAt: new Date(),
            }
          : {
              status: STATUS.CANCELLED,
              externalId: invoice.mark,
              updatedAt: new Date(),
            },
      )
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
        confirmed: to === "confirmed",
        externalId: invoice.mark,
        by: "sync",
      },
    });
    return "done";
  });
}

/** The record of the sync against our own sent documents. Reads only. */
export async function findSentCopy(
  db: Db,
  orgId: string,
  invoice: ParsedInvoice,
  kind: "invoice" | "credit_note",
): Promise<SentCopy> {
  const found = await candidate(db, orgId, invoice, kind);
  if (!found) return { kind: "none" };
  const documentId = found.doc.id;
  const verdict = await judgeSentCopy(db, orgId, found, invoice);
  if (verdict === "differs") return { kind: "differs", documentId };
  // A record cancelled at the source confirms nothing. The attempt is left as it is (CANCELLED would let the next send through by itself); the step at the end of the run settles a void document, a card tells a person.
  if (verdict === "cancelled") {
    return {
      kind: "cancelled",
      documentId,
      voided: found.doc.status === "void",
    };
  }
  return { kind: "confirmed", documentId };
}

/** What is left to write once the attempt is answered: the books are the caller's. */
export type SentAnswer =
  "unchanged" | "confirmed" | "settled_cancelled" | "differs" | "cancelled";

export async function answerSentCopy(
  db: Db,
  orgId: string,
  invoice: ParsedInvoice,
  documentId: string,
): Promise<SentAnswer> {
  const [doc] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, documentId),
        eq(documents.issuer, "opentab"),
        isNull(documents.deletedAt),
      ),
    );
  const pair = doc && (await pairOf(db, orgId, doc, invoice));
  if (!pair) return "unchanged";
  const verdict = await judgeSentCopy(db, orgId, pair, invoice);
  if (verdict === "differs") return "differs";
  if (verdict === "cancelled" && pair.doc.status !== "void") return "cancelled";
  const to = verdict === "confirm" ? "confirmed" : "cancelled";
  const done = await settleSentCopy(db, orgId, pair, invoice, to);
  if (done === "conflict") return "differs";
  if (done === "skipped") return "unchanged";
  return to === "confirmed" ? "confirmed" : "settled_cancelled";
}

/**
 * Answers our sent copy in the booking's own write, before the row is matched.
 * True when the record is that copy: it is never drafted.
 */
export async function answerOnBooking(
  db: Db,
  orgId: string,
  invoice: ParsedInvoice,
  kind: "invoice" | "credit_note",
): Promise<boolean> {
  const sent = await findSentCopy(db, orgId, invoice, kind);
  if (sent.kind === "none") return false;
  await answerSentCopy(db, orgId, invoice, sent.documentId);
  return true;
}

/**
 * The card, or the link the booking could not make. After the booking, which
 * stops at an open card. A void copy waits for the end of the run.
 */
export async function confirmAfter(
  records: SourceRecords,
  sent: SentCopy,
  inboxItemId: string,
  booked: IngestOutcome | null,
): Promise<void> {
  if (sent.kind === "none" || (sent.kind === "cancelled" && sent.voided))
    return;
  // The booking already answered and linked it.
  if (
    sent.kind === "confirmed" &&
    booked?.kind === "linked" &&
    (booked.invoiceId ?? booked.creditNoteId) === sent.documentId
  ) {
    return;
  }
  const out = await records.confirmSent(inboxItemId, sent.documentId);
  if (out.kind === "busy") throw new OrgLockTimeoutError();
}
