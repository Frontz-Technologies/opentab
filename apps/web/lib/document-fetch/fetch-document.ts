import { createHash } from "crypto";
import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_PDF_STATE as STATE,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  isUuid,
  linkedTargetHasFile,
  storeAndAttachFile,
} from "@/lib/documents";
import { createLogger } from "@/lib/logging";
import type { safeFetch } from "@/lib/net-safety";
import { fetchPdf } from "./fetch-pdf";
import { StorageLimitError } from "@/lib/storage";
import { classifyOutcome, type PdfDecision } from "./outcome";
import { checkPdfUrl } from "./url-policy";

const log = createLogger("document-fetch");

/** A claimed row is not picked again for this long, so a crash or a second run does not repeat at once. */
const CLAIM_MS = 10 * 60 * 1000;
const LINKED = [
  INBOUND_DOCUMENT_STATUS.MATCHED,
  INBOUND_DOCUMENT_STATUS.CONFIRMED,
];
const SOURCES = [
  INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
  INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
];

export type FetchDocumentResult =
  "gone" | "no_link" | "not_claimed" | "skipped" | PdfDecision["state"];

/** The link as written in the provider payload, or null. Only a string counts. */
function linkFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const value = (payload as Record<string, unknown>).downloadingInvoiceUrl;
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** `mydata-<MARK>.pdf`, never built from the link or a header. */
function storedName(mark: string | null): string {
  const safe = (mark ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  return safe ? `mydata-${safe}.pdf` : "mydata-document.pdf";
}

async function writeState(
  orgId: string,
  docId: string,
  state: string,
  reason: string | null,
  nextAt: Date | null,
): Promise<void> {
  await db
    .update(inboundDocuments)
    .set({
      pdfState: state,
      pdfReason: reason,
      pdfNextAttemptAt: nextAt,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, docId),
        eq(inboundDocuments.orgId, orgId),
        inArray(inboundDocuments.status, LINKED),
      ),
    );
}

/**
 * Fetches the PDF behind one linked myDATA document and records the state. Only
 * one run claims a document at a time; others get "not_claimed". A file already
 * on the expense or invoice wins: state becomes `skipped`. Never submits or
 * issues anything.
 */
export async function fetchDocumentPdf(
  orgId: string,
  docId: string,
  fetchImpl?: typeof safeFetch,
): Promise<FetchDocumentResult> {
  if (!isUuid(docId) || !isUuid(orgId)) return "not_claimed";
  const now = new Date();
  const [claimed] = await db
    .update(inboundDocuments)
    .set({
      pdfState: STATE.PENDING,
      pdfAttempts: sql`${inboundDocuments.pdfAttempts} + 1`,
      pdfNextAttemptAt: new Date(now.getTime() + CLAIM_MS),
      updatedAt: now,
    })
    .where(
      and(
        eq(inboundDocuments.id, docId),
        eq(inboundDocuments.orgId, orgId),
        inArray(inboundDocuments.status, LINKED),
        inArray(inboundDocuments.source, SOURCES),
        isNull(inboundDocuments.filePath),
        or(
          isNull(inboundDocuments.pdfState),
          eq(inboundDocuments.pdfState, STATE.PENDING),
        ),
        or(
          isNull(inboundDocuments.pdfNextAttemptAt),
          lte(inboundDocuments.pdfNextAttemptAt, now),
        ),
      ),
    )
    .returning({
      payload: inboundDocuments.rawPayloadJson,
      mark: inboundDocuments.externalRef,
      number: inboundDocuments.documentNumberNormalized,
      attempts: inboundDocuments.pdfAttempts,
    });
  if (!claimed) return "not_claimed";

  try {
    return await processClaimed(orgId, docId, claimed, fetchImpl);
  } catch (err) {
    // Storage or database errors count as transient so the five-try cap ends
    // them.
    // A demo organisation with no room left is refused at once, not retried.
    const decision: PdfDecision =
      err instanceof StorageLimitError
        ? { state: "failed", reason: "storage_limit" }
        : classifyOutcome(
            { kind: "transient", reason: "network" },
            claimed.attempts,
          );
    log.error("document pdf failed", {
      orgId,
      documentId: docId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    const reason = "reason" in decision ? decision.reason : null;
    const nextAt =
      decision.state === "pending"
        ? new Date(Date.now() + decision.delayMs)
        : null;
    await writeState(orgId, docId, decision.state, reason, nextAt);
    return decision.state;
  }
}

interface Claimed {
  payload: unknown;
  mark: string | null;
  number: string | null;
  attempts: number;
}

async function processClaimed(
  orgId: string,
  docId: string,
  claimed: Claimed,
  fetchImpl?: typeof safeFetch,
): Promise<FetchDocumentResult> {
  const link = linkFromPayload(claimed.payload);
  if (!link) {
    await db
      .update(inboundDocuments)
      .set({ pdfState: null, pdfAttempts: 0, pdfNextAttemptAt: null })
      .where(
        and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
      );
    return "no_link";
  }
  if (await linkedTargetHasFile(orgId, docId)) {
    await writeState(orgId, docId, STATE.SKIPPED, "user_file", null);
    return "skipped";
  }

  const checked = checkPdfUrl(link);
  await db
    .update(inboundDocuments)
    .set({
      pdfUrlHash: createHash("sha256").update(link).digest("hex"),
      pdfHost: checked.ok ? checked.host.slice(0, 255) : null,
    })
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );

  const out = await fetchPdf(link, fetchImpl, orgId, {
    mark: claimed.mark,
    number: claimed.number,
  });
  let decision = classifyOutcome(out, claimed.attempts);
  if (out.kind === "pdf") {
    const attached = await storeAndAttachFile(
      orgId,
      docId,
      out.bytes,
      storedName(claimed.mark),
      "application/pdf",
      true,
    );
    if (attached === "gone") return "gone";
    if (attached !== "attached") {
      await writeState(orgId, docId, STATE.SKIPPED, "user_file", null);
      return "skipped";
    }
    decision = { state: "fetched" };
  }

  const reason = "reason" in decision ? decision.reason : null;
  const nextAt =
    decision.state === "pending"
      ? new Date(Date.now() + decision.delayMs)
      : null;
  // A fetched file wrote its state together with the attachment.
  if (out.kind !== "pdf") {
    await writeState(orgId, docId, decision.state, reason, nextAt);
  }
  log.info("document pdf", {
    orgId,
    documentId: docId,
    host: checked.ok ? checked.host : null,
    state: decision.state,
    reason,
  });
  return decision.state;
}
