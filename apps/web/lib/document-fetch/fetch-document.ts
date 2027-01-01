import { createHash } from "crypto";
import { and, eq, sql, isNull } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_PDF_STATE as STATE,
  type InboxItemPdfState,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { uploadFile } from "@/lib/files";
import {
  type AttachResult,
  isUuid,
  linkedTargetHasFile,
  pdfLinkOf,
} from "@/lib/inbox";
import { createLogger } from "@/lib/logging";
import type { safeFetch } from "@/lib/net-safety";
import { fetchPdf } from "./fetch-pdf";
import { safeExtension, StorageLimitError } from "@/lib/storage";
import { inOrg, pdfDue } from "@/lib/tenancy";
import { classifyOutcome, type PdfDecision } from "./outcome";
import { checkPdfUrl } from "./url-policy";

const log = createLogger("document-fetch");

/** Wait when another import held the organisation's turn. */
const BUSY_RETRY_MS = 5 * 60 * 1000;
/** A claimed row is not picked again for this long, so a crash or a second run does not repeat at once. */
const CLAIM_MS = 10 * 60 * 1000;

export type FetchDocumentResult =
  "gone" | "no_link" | "not_claimed" | "skipped" | PdfDecision["state"];

/**
 * Puts the stored file on the row's document and marks its PDF fetched; the job
 * gives it. It throws when nothing was decided, so the fetch is tried again.
 */
export type AttachSource = (
  orgId: string,
  inboxItemId: string,
  fileId: string,
) => Promise<AttachResult | "busy">;

/** `mydata-<MARK>.pdf`, never built from the link or a header. */
function storedName(mark: string | null): string {
  const safe = (mark ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  return safe ? `mydata-${safe}.pdf` : "mydata-document.pdf";
}

async function writeState(
  orgId: string,
  docId: string,
  state: InboxItemPdfState,
  reason: string | null,
  nextAt: Date | null,
): Promise<void> {
  await inOrg({ orgId }, (db) =>
    db
      .update(inboxItems)
      .set({
        pdfState: state,
        pdfReason: reason,
        pdfNextAttemptAt: nextAt,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inboxItems.id, docId),
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.status, INBOX_ITEM_STATUS.MATCHED),
        ),
      ),
  );
}

/** Nothing was decided: the try does not count, and the row is due again soon. */
async function giveBack(orgId: string, docId: string): Promise<void> {
  await inOrg({ orgId }, (db) =>
    db
      .update(inboxItems)
      .set({
        pdfState: STATE.PENDING,
        pdfAttempts: sql`greatest(${inboxItems.pdfAttempts} - 1, 0)`,
        pdfNextAttemptAt: new Date(Date.now() + BUSY_RETRY_MS),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inboxItems.id, docId),
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.status, INBOX_ITEM_STATUS.MATCHED),
          // A newer state stays.
          eq(inboxItems.pdfState, STATE.PENDING),
          isNull(inboxItems.fileId),
        ),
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
  attach: AttachSource,
  fetchImpl?: typeof safeFetch,
): Promise<FetchDocumentResult> {
  if (!isUuid(docId) || !isUuid(orgId)) return "not_claimed";
  const now = new Date();
  const [claimed] = await inOrg({ orgId }, (db) =>
    db
      .update(inboxItems)
      .set({
        pdfState: STATE.PENDING,
        pdfAttempts: sql`${inboxItems.pdfAttempts} + 1`,
        pdfNextAttemptAt: new Date(now.getTime() + CLAIM_MS),
        updatedAt: now,
      })
      .where(
        and(eq(inboxItems.id, docId), eq(inboxItems.orgId, orgId), pdfDue(now)),
      )
      .returning({
        payload: inboxItems.rawPayloadJson,
        mark: inboxItems.externalRef,
        number: inboxItems.documentNumberNormalized,
        attempts: inboxItems.pdfAttempts,
      }),
  );
  if (!claimed) return "not_claimed";

  try {
    return await processClaimed(orgId, docId, claimed, attach, fetchImpl);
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
  attach: AttachSource,
  fetchImpl?: typeof safeFetch,
): Promise<FetchDocumentResult> {
  const link = pdfLinkOf(claimed.payload);
  if (!link) {
    await inOrg({ orgId }, (db) =>
      db
        .update(inboxItems)
        .set({
          pdfState: STATE.NO_LINK,
          pdfAttempts: 0,
          pdfNextAttemptAt: null,
        })
        .where(and(eq(inboxItems.id, docId), eq(inboxItems.orgId, orgId))),
    );
    return "no_link";
  }
  if (await linkedTargetHasFile(orgId, docId)) {
    await writeState(orgId, docId, STATE.SKIPPED, "user_file", null);
    return "skipped";
  }

  const checked = checkPdfUrl(link);
  await inOrg({ orgId }, (db) =>
    db
      .update(inboxItems)
      .set({
        pdfUrlHash: createHash("sha256").update(link).digest("hex"),
        pdfHost: checked.ok ? checked.host.slice(0, 255) : null,
      })
      .where(and(eq(inboxItems.id, docId), eq(inboxItems.orgId, orgId))),
  );

  const out = await fetchPdf(link, fetchImpl, orgId, {
    mark: claimed.mark,
    number: claimed.number,
  });
  let decision = classifyOutcome(out, claimed.attempts);
  if (out.kind === "pdf") {
    const name = storedName(claimed.mark);
    const file = await uploadFile((fn) => inOrg({ orgId }, fn), orgId, {
      bytes: out.bytes,
      name,
      mime: "application/pdf",
      ext: safeExtension(name),
    });
    const attached = await attach(orgId, docId, file.id);
    if (attached === "busy") {
      await giveBack(orgId, docId);
      return "pending";
    }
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
