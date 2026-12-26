// The last step of a sync run: our own sent documents whose attempt is still
// unclear (a failed send with no clear answer, a send that has been pending for
// good, a MARK a person stated) against the source records already stored. A
// record can be read before the attempt reaches one of these states, so the
// per-record check alone would never see it again. Nothing is sent.

import { and, desc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { createLogger } from "@/lib/logging";
import { normalizeDocumentNumber } from "@/lib/documents";
import { UNCLEAR_AFTER_MINUTES } from "@/lib/country/resolve-submission";
import {
  currentAttempt,
  isUnclearSend,
  judgeSentCopy,
  raiseStatedDiffers,
  settleSentCopy,
  type SentPair,
} from "./confirm-sent-copy";
import { payloadAsInvoice } from "./received-builder";
import { flagCancelled } from "./record-dispatch";

const log = createLogger("mydata-confirm-sent");
const BATCH = 500;

/** The stored records an attempt may be about, each parsed. */
async function recordsFor(db: Db, orgId: string, pair: SentPair) {
  const { doc, sub } = pair;
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED),
        isNotNull(inboundDocuments.rawPayloadJson),
        pair.via === "stated"
          ? eq(inboundDocuments.externalRef, sub.externalId ?? "")
          : and(
              eq(inboundDocuments.issueDate, doc.issueDate),
              or(
                isNull(inboundDocuments.documentId),
                eq(inboundDocuments.documentId, doc.id),
              ),
            ),
      ),
    );
  const parsed: { rowId: string; invoice: ParsedInvoice }[] = [];
  for (const row of rows) {
    try {
      parsed.push({
        rowId: row.id,
        invoice: payloadAsInvoice(row.rawPayloadJson),
      });
    } catch {
      // A record that cannot be read is no proof of anything.
    }
  }
  return parsed;
}

/** A number written another way is still the same number. */
const sameNumber = (doc: { number: string | null }, invoice: ParsedInvoice) =>
  normalizeDocumentNumber(doc.number ?? "") ===
  normalizeDocumentNumber(
    [invoice.invoiceHeader.series, invoice.invoiceHeader.aa]
      .map((p) => p.trim())
      .filter(Boolean)
      .join(" "),
  );

/** Own attempts that may be answered by a stored record: stated, an unclear send, or a send pending for good. */
async function openAttempts(db: Db, orgId: string, saleKinds: string[]) {
  const staleBefore = new Date(Date.now() - UNCLEAR_AFTER_MINUTES * 60_000);
  return db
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
        eq(submissions.orgId, orgId),
        eq(submissions.kind, "mydata"),
        inArray(documents.kind, saleKinds),
        eq(documents.issuer, "opentab"),
        isNull(documents.deletedAt),
        or(
          eq(submissions.status, STATUS.STATED),
          and(
            inArray(submissions.status, [
              STATUS.FAILED,
              STATUS.FAILED_PERMANENT,
            ]),
            isNull(submissions.externalId),
          ),
          and(
            eq(submissions.status, STATUS.PENDING),
            lt(submissions.updatedAt, staleBefore),
          ),
        ),
      ),
    )
    .orderBy(desc(submissions.updatedAt))
    .limit(BATCH);
}

type Claim = SentPair & { rowId: string; invoice: ParsedInvoice };

/** The one stored record each attempt is about; none or several: no claim. */
async function claimsOf(db: Db, orgId: string, saleKinds: string[]) {
  const claims: Claim[] = [];
  for (const { doc, sub } of await openAttempts(db, orgId, saleKinds)) {
    const current = await currentAttempt(db, orgId, doc.id);
    if (current?.id !== sub.id) continue;
    const stated = sub.status === STATUS.STATED;
    const waiting = sub.status === STATUS.PENDING;
    if (!stated && !waiting && !isUnclearSend(sub)) continue;
    const via = stated ? "stated" : "number";
    const found = (await recordsFor(db, orgId, { doc, sub, via })).filter(
      (r) =>
        stated ||
        (sameNumber(doc, r.invoice) &&
          r.invoice.invoiceHeader.issueDate === doc.issueDate),
    );
    if (found.length === 1) claims.push({ doc, sub, via, ...found[0] });
  }
  // A record that two of our documents claim confirms nothing.
  const count = new Map<string, number>();
  for (const c of claims) count.set(c.rowId, (count.get(c.rowId) ?? 0) + 1);
  return claims.filter((c) => count.get(c.rowId) === 1);
}

/** What one record does to one attempt: confirm it, settle a void document, or raise the card. */
async function answer(db: Db, orgId: string, c: Claim): Promise<void> {
  const verdict = await judgeSentCopy(db, orgId, c, c.invoice);
  let done: "done" | "skipped" | "conflict" = "skipped";
  if (verdict === "confirm") {
    done = await settleSentCopy(db, orgId, c, c.invoice, "confirmed");
  } else if (verdict === "cancelled" && c.doc.status === "void") {
    done = await settleSentCopy(db, orgId, c, c.invoice, "cancelled");
  } else if (verdict === "cancelled") {
    await flagCancelled(orgId, {
      inboundDocumentId: c.rowId,
      documentId: c.doc.id,
    });
  }
  if (verdict === "differs" || done === "conflict") {
    await raiseStatedDiffers(db, orgId, c.rowId, c.doc.id);
  }
}

/**
 * Confirms (or settles, or raises a card for) every own attempt that a stored
 * record answers, by the criteria of the per-record check. One failing pair
 * never stops the others; a repeat changes nothing.
 */
export async function confirmSentAttempts(
  db: Db,
  orgId: string,
  kinds: readonly string[],
): Promise<void> {
  const saleKinds = ["invoice", "credit_note"].filter((k) => kinds.includes(k));
  if (saleKinds.length === 0) return;
  for (const claim of await claimsOf(db, orgId, saleKinds)) {
    try {
      await answer(db, orgId, claim);
    } catch {
      // Codes only: never the record or the MARKs.
      log.warn("confirm sent copy failed", { documentId: claim.doc.id });
    }
  }
}
