import { createHash } from "crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { storeSourceFile } from "@/lib/expenses";
import { claimDraftAndLink, inOneTransaction, linkAndFill } from "./claim";
import { prepareSlot, type AfterLink } from "./missing-vat";
import {
  canDraftWithRealRate,
  findDraftForRow,
  isDraftFor,
  prepareExpenseFromRecord,
} from "./draft-expense";
import { createFlag } from "./create-flag";
import { raiseSourceReview } from "./source-review";
import { ignoreStillUnmatched } from "./ignore-row";
import { linkSale } from "./link-sale";
import { withOrgLock } from "./lock";
import {
  findCanonicalMatch,
  type CanonicalMatch,
  type MatchTarget,
} from "./match";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import { purchaseSupplier } from "./purchase";
import { builtOutcome, settleCreditNote } from "./settle-credit-note";
import {
  SOURCE_RECORD_KIND,
  sourceRecordSchema,
  type IngestOutcome,
  type SourceRecord,
  type SourceRecordInput,
} from "./types";

async function findExisting(orgId: string, record: SourceRecord) {
  const [row] = await db
    .select({ id: inboundDocuments.id, status: inboundDocuments.status })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, record.source),
        eq(inboundDocuments.externalRef, record.externalRef),
      ),
    );
  return row;
}

const MYDATA_SOURCES: string[] = [
  INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
  INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
];

/** Amounts are numeric(12,2): "100" and "100.00" are the same figure. */
const sameMoney = (a: string | null, b: string | null) =>
  a === b || (a !== null && b !== null && Number(a) === Number(b));

/** The flags a sync raises on a row; a person's own decisions are never open ones of another kind. */
const SYNC_FLAG_KINDS = [
  DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
  DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
  DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
  DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
];

type RefreshRecord = Pick<
  SourceRecordInput,
  | "source"
  | "amount"
  | "sourceGrossAmount"
  | "selfAssessedVat"
  | "bookedVat"
  | "reviewReason"
>;

/**
 * A myDATA record read again: the stored row takes the figures of the new
 * read, so rows stored by an older reader heal on the next sync. The row is
 * locked and written once, and only when a figure changed. The source columns
 * are always refreshed; the amount and the review reason only while no
 * document is linked (a link was decided on the old figures and stays). When
 * those two change, the open flags the sync raised are closed and the row is
 * settled again, review gate first. An ignored row is left alone. Never
 * touches an expense. The caller holds the organisation's lock.
 */
export async function refreshStoredRowLocked(
  orgId: string,
  id: string,
  record: RefreshRecord,
  options: IngestOptions = {},
): Promise<void> {
  if (!MYDATA_SOURCES.includes(record.source)) return;
  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(inboundDocuments)
      .where(
        and(eq(inboundDocuments.orgId, orgId), eq(inboundDocuments.id, id)),
      )
      .for("update");
    if (!row || row.status === INBOUND_DOCUMENT_STATUS.IGNORED) return null;
    const unlinked =
      row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED &&
      !row.matchedExpenseId &&
      !row.matchedInvoiceId &&
      !row.matchedCreditNoteId;
    const reason = record.reviewReason ?? null;
    const figuresChanged =
      unlinked &&
      (!sameMoney(row.amount, record.amount) || row.reviewReason !== reason);
    const sourceChanged =
      !sameMoney(row.sourceGrossAmount, record.sourceGrossAmount ?? null) ||
      !sameMoney(row.selfAssessedVat, record.selfAssessedVat ?? null) ||
      !sameMoney(row.bookedVat, record.bookedVat ?? null);
    if (!figuresChanged && !sourceChanged) return null;
    const [updated] = await tx
      .update(inboundDocuments)
      .set({
        sourceGrossAmount: record.sourceGrossAmount ?? null,
        selfAssessedVat: record.selfAssessedVat ?? null,
        bookedVat: record.bookedVat ?? null,
        ...(unlinked ? { amount: record.amount, reviewReason: reason } : {}),
      })
      .where(
        and(eq(inboundDocuments.orgId, orgId), eq(inboundDocuments.id, id)),
      )
      .returning();
    if (!figuresChanged) return null;
    // The review reason or the amount changed: the cards of the old reading are stale.
    await tx
      .update(documentFlags)
      .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED, updatedAt: new Date() })
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.inboundDocumentId, id),
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
          inArray(documentFlags.kind, SYNC_FLAG_KINDS),
        ),
      );
    return updated;
  });
  if (changed) await settleStoredRow(orgId, changed, options);
}

/** `refreshStoredRowLocked` for a caller that does not hold the lock yet (the sync's repeat read). */
export function refreshStoredRow(
  orgId: string,
  id: string,
  record: RefreshRecord,
  options: IngestOptions = {},
): Promise<void> {
  return withOrgLock(orgId, () =>
    refreshStoredRowLocked(orgId, id, record, options),
  );
}

async function storeFile(orgId: string, record: SourceRecord) {
  if (!record.file) return null;
  const sha256 = createHash("sha256").update(record.file.buffer).digest("hex");
  const filePath = await storeSourceFile(
    orgId,
    sha256,
    record.file.buffer,
    record.file.name,
  );
  return {
    contentSha256: sha256,
    filePath,
    fileName: record.file.name,
    mimeType: record.file.mimeType,
    fileSize: record.file.buffer.length,
  };
}

async function insertRow(
  orgId: string,
  record: SourceRecord,
  ignoreReason?: string,
) {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");

  const file = await storeFile(orgId, record);
  const [inserted] = await db
    .insert(inboundDocuments)
    .values({
      orgId,
      countryCode: org.countryCode ?? "GR",
      kind: record.kind,
      source: record.source,
      externalRef: record.externalRef,
      counterpartyTaxId: record.counterpartyTaxId
        ? normalizeTaxId(record.counterpartyTaxId, org.countryCode)
        : null,
      counterpartyName: record.counterpartyName ?? null,
      amount: record.amount,
      sourceGrossAmount: record.sourceGrossAmount ?? null,
      selfAssessedVat: record.selfAssessedVat ?? null,
      bookedVat: record.bookedVat ?? null,
      reviewReason: record.reviewReason ?? null,
      currency: record.currency?.toUpperCase() ?? null,
      issueDate: record.issueDate,
      documentNumber: record.documentNumber ?? null,
      documentNumberNormalized: record.documentNumber
        ? normalizeDocumentNumber(record.documentNumber)
        : null,
      rawPayloadJson: record.rawPayload ?? null,
      fetchedAt: new Date(),
      ...(ignoreReason
        ? { status: INBOUND_DOCUMENT_STATUS.IGNORED, ignoreReason }
        : {}),
      ...file,
    })
    .onConflictDoNothing()
    .returning();
  return inserted;
}

const FLAG_KIND_BY_MATCH = {
  possible_duplicate: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
  amount_mismatch: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
  number_conflict: DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
} as const;

export type StoredRow = NonNullable<Awaited<ReturnType<typeof insertRow>>>;

async function applyLink(
  orgId: string,
  row: StoredRow,
  match: Extract<CanonicalMatch, { kind: "linked" }>,
  afterLink?: AfterLink,
): Promise<IngestOutcome | null> {
  const { target, method } = match;
  if (target.type === "expense") {
    const linked = await linkAndFill(orgId, row, target.id, method, {
      afterLink,
    });
    if (linked === "lost") return null;
    if (linked === "amount_differs") {
      const flagId = await createFlag(
        orgId,
        DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        target,
        { id: row.id, amount: row.amount ?? "0", bookedVat: row.bookedVat },
      );
      return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
    }
  } else {
    const linked = await linkSale(
      orgId,
      row,
      target.id,
      method,
      // Only the exact-sale match carries it; a MARK link never reads it.
      match.orgCountryCode ?? null,
    );
    if (linked === "lost") return null;
    if (linked === "differs") {
      const flagId = await createFlag(
        orgId,
        DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
        target,
        { id: row.id, amount: row.amount ?? "0", bookedVat: row.bookedVat },
      );
      return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
    }
  }
  return {
    kind: "linked",
    inboundDocumentId: row.id,
    ...(target.type === "expense"
      ? { expenseId: target.id }
      : { invoiceId: target.id }),
  };
}

async function draftFromRecord(
  orgId: string,
  row: StoredRow,
  build?: IngestOptions["build"],
): Promise<IngestOutcome> {
  if (build) return builtOutcome(row.id, await build(row));
  // The claim, the draft and the link are one transaction: a failure leaves
  // no draft, and a row someone else settled in the meantime is not drafted.
  const prepared = await prepareExpenseFromRecord(orgId, {
    ...row,
    issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
    amount: row.amount ?? "0",
  });
  const expenseId = await inOneTransaction((tx) =>
    claimDraftAndLink(
      tx,
      orgId,
      row,
      prepared,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    ),
  );
  if (!expenseId) return { kind: "unmatched", inboundDocumentId: row.id };
  return { kind: "created", inboundDocumentId: row.id, expenseId };
}

export interface IngestOptions {
  /**
   * Creates the expense for an unmatched received record, instead of the
   * default one-item draft. It must be safe to run twice for one row. It may
   * flag the row instead of drafting it and return the flag ids.
   */
  build?: (
    row: InboundDocument,
  ) => Promise<{ expenseId: string } | { flagIds: string[] }>;
  /**
   * Creates the external invoice for an unmatched issued record. Without it
   * an issued record stays unmatched. It must be safe to run twice for one
   * row, and it must never number, send or submit the invoice.
   */
  buildInvoice?: (row: InboundDocument) => Promise<{ invoiceId: string }>;
  /**
   * Creates the external credit note for an issued credit note record that
   * matches nothing. Without it a credit note stays unmatched. Same rules as
   * `buildInvoice`.
   */
  buildCreditNote?: (row: InboundDocument) => Promise<{ creditNoteId: string }>;
  /**
   * Runs in the transaction of an automatic link to an expense, with the
   * expense locked, so a source can fill in what the expense lacks.
   */
  afterLink?: AfterLink;
  /** Match and link as usual, but never draft: the row stays unmatched. */
  manualOnly?: boolean;
  /** Store the row as IGNORED with this reason; nothing else happens. */
  ignoreReason?: string;
  /**
   * Match, link and flag as usual, but when nothing matches store the row as
   * IGNORED with this reason instead of drafting or leaving it unmatched.
   */
  ignoreIfUnmatched?: string;
}

/**
 * An issued document becomes an invoice only in euro. The myDATA
 * documentation says the rate is the one "against euro" but never says the
 * amounts are always euro, so a document in another currency stays unmatched
 * for a person to see, like an unsupported currency on the received side.
 * No currency means euro (the default of the format).
 */
export function isEuroOrUnstated(currency: string | null): boolean {
  return currency === null || currency.toUpperCase() === "EUR";
}

async function hasOpenFlag(
  orgId: string,
  rowId: string,
  anyStatus = false,
): Promise<boolean> {
  const [flag] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, rowId),
        anyStatus
          ? undefined
          : eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    )
    .limit(1);
  return !!flag;
}

/**
 * Whether an UNMATCHED row is meant to stay that way: a credit note, a row
 * with an open flag, or one that cannot be drafted at a real exchange rate.
 * The repair step of a sync leaves exactly these rows alone. A caller that
 * builds credit notes (`buildsCreditNotes`) does not count them as such.
 */
export async function isLegitimatelyUnmatched(
  orgId: string,
  rowId: string,
  buildsCreditNotes = false,
): Promise<boolean> {
  const [row] = await db
    .select({
      kind: inboundDocuments.kind,
      source: inboundDocuments.source,
      currency: inboundDocuments.currency,
      issueDate: inboundDocuments.issueDate,
      rawPayloadJson: inboundDocuments.rawPayloadJson,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, rowId), eq(inboundDocuments.orgId, orgId)),
    );
  if (!row) return true;
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE && !buildsCreditNotes) {
    return true;
  }
  if (await hasOpenFlag(orgId, rowId)) return true;
  // A sale becomes an invoice only in euro; a purchase is drafted like a
  // received document, in any currency with a rate.
  if (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !(await purchaseSupplier(row))
  ) {
    return !isEuroOrUnstated(row.currency);
  }
  return !(await canDraftWithRealRate(orgId, {
    currency: row.currency,
    issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
  }));
}

/**
 * Stores one source record and links or drafts it. Calling it again with the
 * same `(source, externalRef)` returns `duplicate`, or `ignored` when the
 * user deleted the linked document. Nothing here issues or submits an
 * invoice: transmitted records are only linked to existing invoices.
 *
 * The draft expense is prepared first (FX rate and number use their own
 * connections), then the claim of the row, the expense insert and the link are
 * one transaction: a crash leaves the row UNMATCHED and no draft, which
 * `listExceptions` reports.
 *
 * Ingests of one organisation take turns (`withOrgLock`), so two sources
 * cannot both draft an expense for the same document. The record is checked
 * before the wait, so a bad one stores nothing. When the turn does not come
 * in time it throws `OrgLockTimeoutError` before anything is stored; the
 * caller can run the whole record again.
 */
export async function ingestSourceRecord(
  orgId: string,
  input: SourceRecordInput,
  options: IngestOptions = {},
): Promise<IngestOutcome> {
  const record = sourceRecordSchema.parse(input);
  return withOrgLock(orgId, () => ingestLocked(orgId, record, options));
}

async function ingestLocked(
  orgId: string,
  record: SourceRecord,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const existing = await findExisting(orgId, record);
  if (existing) {
    if (existing.status === INBOUND_DOCUMENT_STATUS.IGNORED) {
      return { kind: "ignored", inboundDocumentId: existing.id };
    }
    await refreshStoredRowLocked(orgId, existing.id, record, options);
    return { kind: "duplicate", inboundDocumentId: existing.id };
  }

  const inserted = await insertRow(orgId, record, options.ignoreReason);
  if (!inserted) {
    // Lost a race with a parallel ingest of the same record.
    const raced = await findExisting(orgId, record);
    if (!raced) throw new Error("Source record insert failed");
    return { kind: "duplicate", inboundDocumentId: raced.id };
  }

  if (options.ignoreReason) {
    return { kind: "ignored", inboundDocumentId: inserted.id };
  }

  return settleStoredRow(orgId, inserted, options);
}

/**
 * Everything after the row is stored: match against what the user already
 * has (link, or raise a flag), then draft. Shared by a fresh ingest, a stored
 * file that is read later (`completeSourceRecord`) and the repair of a row
 * that a crash left half-finished, so each is matched and flagged exactly like
 * a new one before anything is drafted. The caller holds the organisation's
 * lock. The row must hold the amount and date.
 */
export async function settleStoredRow(
  orgId: string,
  row: StoredRow,
  options: IngestOptions = {},
): Promise<IngestOutcome> {
  // A record with a stored review reason is never matched, linked or drafted
  // by a machine.
  if (row.reviewReason !== null) return settleForReview(orgId, row, options);

  // A credit note is never matched with expenses: an issued one is matched with
  // credit notes or built as one, a received one becomes a negative expense.
  // A transmitted purchase is a received document: its supplier is the issuer.
  const purchase = (await purchaseSupplier(row)) !== null;
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    return settleCreditNote(orgId, row, options, purchase);
  }

  const { afterLink } = options;
  const { fill, slot } = prepareSlot(afterLink, row);

  // A draft made for this row by an earlier try whose link failed: link it,
  // so the row is not matched against (and flagged as a copy of) its own draft.
  // Only when it is the expense this row would make: a draft of a row that
  // was not read yet has another total. Like a normal link, it fills or flags
  // the VAT before adopting: a draft edited to another VAT keeps it, and a
  // person decides.
  const earlier = await findDraftForRow(db, orgId, row.id);
  if (earlier && isDraftFor(earlier, row)) {
    const linked = await linkAndFill(
      orgId,
      row,
      earlier.id,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
      { afterLink: slot },
    );
    if (linked === "linked") {
      return {
        kind: "created",
        inboundDocumentId: row.id,
        expenseId: earlier.id,
      };
    }
    if (linked === "amount_differs") {
      const flagId = await createFlag(
        orgId,
        DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        { type: "expense", id: earlier.id },
        { id: row.id, amount: row.amount ?? "0", bookedVat: row.bookedVat },
      );
      return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
    }
    // "lost": the draft vanished between find and link; match normally.
  }

  const match = await findCanonicalMatch(orgId, row.id, {
    fillProposal: fill ?? undefined,
  });

  if (match.kind === "linked") {
    const outcome = await applyLink(orgId, row, match, slot);
    if (outcome) return outcome;
    // The target vanished between match and link: treat the record as unmatched.
  }

  if (
    match.kind === "possible_duplicate" ||
    match.kind === "amount_mismatch" ||
    match.kind === "number_conflict"
  ) {
    const flagId = await createFlag(
      orgId,
      FLAG_KIND_BY_MATCH[match.kind],
      match.target,
      {
        id: row.id,
        amount: row.amount ?? "0",
        bookedVat: row.bookedVat,
      },
    );
    return {
      kind: "flagged",
      inboundDocumentId: row.id,
      flagIds: [flagId],
    };
  }

  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }

  if (row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED && !purchase) {
    return buildIssued(row, options);
  }
  return draftReceived(orgId, row, options);
}

/**
 * A record with a review reason is never matched, linked or drafted: it gets
 * its own flag, and a person decides. The user's own matching expense goes on
 * the flag as a candidate, so the card shows it.
 */
async function settleForReview(
  orgId: string,
  row: StoredRow,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const match = await findCanonicalMatch(orgId, row.id);
  const candidate =
    match.kind !== "none" && match.target.type === "expense"
      ? match.target.id
      : null;
  // Cancelled before it was first seen: nothing for a person to decide.
  if (!candidate && options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  const flagId = await raiseSourceReview(orgId, row, candidate);
  return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
}

/** A sale the tax office holds: built as an external invoice, in euro only. */
async function buildIssued(
  row: StoredRow,
  options: IngestOptions,
): Promise<IngestOutcome> {
  if (
    options.manualOnly ||
    !options.buildInvoice ||
    !isEuroOrUnstated(row.currency)
  ) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }
  const { invoiceId } = await options.buildInvoice(row);
  return { kind: "created_invoice", inboundDocumentId: row.id, invoiceId };
}

/** A received document, or a purchase of the business: drafted when its currency has a rate. */
async function draftReceived(
  orgId: string,
  row: StoredRow,
  options: IngestOptions,
): Promise<IngestOutcome> {
  if (
    options.manualOnly ||
    !(await canDraftWithRealRate(orgId, {
      currency: row.currency,
      issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
    }))
  ) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }
  return draftFromRecord(orgId, row, options.build);
}

/**
 * Finishes a stored row that is still UNMATCHED with no target, for example
 * after a crash between the insert and the link. Returns null when the row is
 * not in that state. A flag that already exists is not raised twice.
 *
 * Runs in the organisation's turn (`withOrgLock`), like ingest, and reads the
 * row again inside it: of two parallel resumes the second finds the row
 * linked and returns null. The link step claims the row only while it is
 * still UNMATCHED, so a row the user ignored meanwhile stays ignored. Throws
 * `OrgLockTimeoutError` before anything changes when the turn does not come.
 */
export async function resumeSourceRecord(
  orgId: string,
  rowId: string,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  return withOrgLock(orgId, () => resumeLocked(orgId, rowId, options));
}

async function resumeLocked(
  orgId: string,
  rowId: string,
  options: IngestOptions,
): Promise<IngestOutcome | null> {
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, rowId), eq(inboundDocuments.orgId, orgId)),
    );
  if (
    !row ||
    row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED ||
    row.matchedExpenseId ||
    row.matchedInvoiceId ||
    row.matchedCreditNoteId
  ) {
    return null;
  }
  // A flag of any status means a person has been or is being asked.
  if (await hasOpenFlag(orgId, row.id, true)) return null;
  return settleStoredRow(orgId, row, options);
}
