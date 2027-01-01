import { and, count, eq } from "drizzle-orm";
import { documentLines, documents, type Document } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { InvalidContentError } from "./errors";
import { frozenCounterparty } from "./counterparty";
import { assertStoredExemptionReasons } from "./exemption";
import { assertCreditCaps } from "./credits";
import { allocateNumber } from "./numbering";
import { assertVersion, nextUpdatedAt } from "./version";
import { assertPeriodOpen } from "./period";
import { assertHasLines, lockWithLinks, requireAction } from "./state";
import { CREDIT_KINDS, DIRECTION, type Kind } from "./kinds";
import { numberColumns } from "./document-number";

const NUMBERED_ON_ISSUE: readonly Kind[] = [
  "invoice",
  "credit_note",
  "debit_note",
  "proforma",
];

type Set = Partial<typeof documents.$inferInsert>;

/**
 * What a draft gains when it leaves the draft status: an issued document gets
 * its number and its frozen counterparty, a quote that is sent only the
 * counterparty (the other side holds it, so renaming the contact later changes
 * nothing). Anything else gains nothing.
 */
async function leavingDraft(
  db: Db,
  orgId: string,
  doc: Document,
  action: string,
  to: string,
  now: Date,
): Promise<Set> {
  const kind = doc.kind as Kind;
  if (doc.status !== "draft") return {};
  if (kind === "quote" && action === "send") {
    return frozenCounterparty(db, orgId, doc);
  }
  if (
    to !== "issued" ||
    doc.issuer !== "opentab" ||
    !NUMBERED_ON_ISSUE.includes(kind)
  ) {
    return {};
  }
  const set: Set = {
    issuedAt: now,
    ...(await frozenCounterparty(db, orgId, doc)),
  };
  if (!doc.number) {
    const next = await allocateNumber(
      db,
      orgId,
      kind,
      doc.seriesId,
      doc.issueDate,
    );
    Object.assign(set, numberColumns(next.number));
    set.seriesId = next.seriesId;
  }
  return set;
}

/** What the lines have to hold before a draft is issued, or a quote is sent. */
async function assertReadyFor(
  db: Db,
  orgId: string,
  doc: Parameters<typeof assertCreditCaps>[2] & { id: string; issuer: string },
  action: string,
  to: string,
): Promise<void> {
  const kind = doc.kind as Kind;
  // A sent quote cannot be edited, and its invoice could never be issued.
  if (kind === "quote" && action === "send") {
    await assertStoredExemptionReasons(db, orgId, doc.id);
  }
  if (to !== "issued" || doc.status !== "draft") return;
  const [lines] = await db
    .select({ n: count() })
    .from(documentLines)
    .where(
      and(eq(documentLines.orgId, orgId), eq(documentLines.documentId, doc.id)),
    );
  assertHasLines(lines.n);
  if (DIRECTION[kind] === "sale" && doc.issuer === "opentab") {
    await assertStoredExemptionReasons(db, orgId, doc.id);
  }
  if (CREDIT_KINDS.includes(kind)) {
    await assertCreditCaps(db, orgId, doc);
  }
}

/**
 * Moves a document along the action map: issue, send, void, convert, accept,
 * reject. Locks the document, then the series (issue and send of a draft take
 * the next number). Changes nothing outside the caller's transaction, and sends
 * nothing: delivery is not decided here.
 */
export async function applyTransition(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    action: string;
    voidReason?: string;
    /** The `version` the caller read; another write since then is `changed_elsewhere`. */
    version?: string;
    now?: Date;
  },
): Promise<{ status: string; number: string | null }> {
  const { orgId, documentId, action } = input;
  const now = input.now ?? new Date();
  const { doc } = await lockWithLinks(db, orgId, documentId);
  assertVersion(doc, input.version);
  const to = await requireAction(db, doc, action);
  if (to === null) {
    throw new InvalidContentError(
      "not_a_transition",
      `${action} is not a status change`,
    );
  }
  // Issuing and voiding touch the record; resending and a quote's steps do not.
  if ((doc.status === "draft" && to === "issued") || to === "void") {
    await assertPeriodOpen(db, orgId, [doc.issueDate]);
  }
  await assertReadyFor(db, orgId, doc, action, to);

  const set: Partial<typeof documents.$inferInsert> = {
    status: to,
    updatedAt: nextUpdatedAt(doc.updatedAt, now),
  };
  Object.assign(set, await leavingDraft(db, orgId, doc, action, to, now));
  if (action === "send") set.sentAt = doc.sentAt ?? now;
  if (to === "void") {
    set.voidedAt = now;
    set.voidReason = input.voidReason ?? null;
    // The same file can be imported again, unless the void says it is a copy.
    if (
      doc.issuer === "external" &&
      doc.origin === "import" &&
      (DIRECTION[doc.kind as Kind] === "sale" ||
        input.voidReason !== "duplicate")
    ) {
      set.importIdempotencyKey = null;
    }
  }
  await db
    .update(documents)
    .set(set)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
  return { status: to, number: set.number ?? doc.number };
}

async function setDeleted(
  db: Db,
  orgId: string,
  documentId: string,
  action: "delete" | "restore",
  deletedAt: Date | null,
  version?: string,
): Promise<void> {
  const { doc } = await lockWithLinks(db, orgId, documentId);
  assertVersion(doc, version);
  await requireAction(db, doc, action);
  if (action === "restore" && CREDIT_KINDS.includes(doc.kind as Kind)) {
    await assertCreditCaps(db, orgId, doc);
  }
  const set: Partial<typeof documents.$inferInsert> = {
    deletedAt,
    updatedAt: nextUpdatedAt(doc.updatedAt),
  };
  if (
    action === "delete" &&
    doc.origin === "import" &&
    DIRECTION[doc.kind as Kind] === "sale"
  ) {
    set.importIdempotencyKey = null;
  }
  await db
    .update(documents)
    .set(set)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)));
}

/** Soft delete of a draft; the row stays and can be restored. */
export const softDeleteDocument = (
  db: Db,
  input: { orgId: string; documentId: string; version?: string },
) =>
  setDeleted(
    db,
    input.orgId,
    input.documentId,
    "delete",
    new Date(),
    input.version,
  );

export const restoreDocument = (
  db: Db,
  input: { orgId: string; documentId: string; version?: string },
) =>
  setDeleted(db, input.orgId, input.documentId, "restore", null, input.version);
