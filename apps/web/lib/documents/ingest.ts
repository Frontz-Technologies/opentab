import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  DOCUMENT_FLAG_KIND,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createDraftExpense, storeSourceFile } from "@/lib/expenses";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { getFxRateWithFallback } from "@/lib/fx";
import { expenseSourceFor } from "./expense-source";
import { linkDocumentToExpense, linkDocumentToInvoice } from "./link";
import { withOrgLock } from "./lock";
import { findCanonicalMatch, type CanonicalMatch } from "./match";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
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

async function createFlag(
  orgId: string,
  kind: string,
  expenseId: string,
  doc: { id: string; amount: string },
) {
  const [expense] = await db
    .select({ total: expenses.total })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId,
      kind,
      expenseId,
      inboundDocumentId: doc.id,
      detailJson: {
        documentAmount: doc.amount,
        canonicalAmount: expense?.total ?? null,
      },
    })
    .returning({ id: documentFlags.id });
  return flag.id;
}

async function insertRow(orgId: string, record: SourceRecord) {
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
      currency: record.currency?.toUpperCase() ?? null,
      issueDate: record.issueDate,
      documentNumber: record.documentNumber ?? null,
      documentNumberNormalized: record.documentNumber
        ? normalizeDocumentNumber(record.documentNumber)
        : null,
      rawPayloadJson: record.rawPayload ?? null,
      fetchedAt: new Date(),
      ...file,
    })
    .onConflictDoNothing()
    .returning();
  return inserted;
}

export type StoredRow = NonNullable<Awaited<ReturnType<typeof insertRow>>>;

async function applyLink(
  orgId: string,
  row: StoredRow,
  match: Extract<CanonicalMatch, { kind: "linked" }>,
): Promise<IngestOutcome | null> {
  const { target, method } = match;
  const linked = await db.transaction((tx) =>
    target.type === "expense"
      ? linkDocumentToExpense(tx, orgId, row, target.id, method)
      : linkDocumentToInvoice(tx, orgId, row.id, target.id, method),
  );
  if (!linked) return null;
  return {
    kind: "linked",
    inboundDocumentId: row.id,
    ...(target.type === "expense"
      ? { expenseId: target.id }
      : { invoiceId: target.id }),
  };
}

/**
 * A draft expense needs the real exchange rate to base currency. An
 * unsupported currency, or a supported one with no rate available, would be
 * drafted at rate 1 or fail the whole sync, so the record stays unmatched
 * for review instead. A missing currency means the organisation default.
 */
async function canDraftWithRealRate(
  orgId: string,
  record: SourceRecord,
): Promise<boolean> {
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const base = org?.defaultCurrency ?? "EUR";
  const currency = record.currency?.toUpperCase() ?? base;
  if (!isSupportedCurrency(currency) || !isSupportedCurrency(base)) {
    return false;
  }
  if (currency === base) return true;
  try {
    await getFxRateWithFallback(
      new Date(`${record.issueDate}T00:00:00Z`),
      currency as SupportedCurrencyCode,
      base as SupportedCurrencyCode,
    );
    return true;
  } catch {
    return false;
  }
}

async function draftFromRecord(
  orgId: string,
  row: StoredRow,
  record: SourceRecord,
): Promise<IngestOutcome> {
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const { expense } = await createDraftExpense(
    orgId,
    {
      expenseDate: record.issueDate,
      currencyCode:
        record.currency?.toUpperCase() ?? org?.defaultCurrency ?? "EUR",
      usesInclusiveTax: true,
      supplierInvoiceNumber: record.documentNumber ?? "",
      contactName: record.counterpartyName ?? "",
      contactVatNumber: record.counterpartyTaxId ?? "",
      categoryId: "",
      description: "",
      notes: "",
      items: [
        {
          sortOrder: 0,
          name: record.counterpartyName ?? record.documentNumber ?? record.kind,
          description: "",
          quantity: "1",
          unitPrice: record.amount,
          taxRate: "0.00",
        },
      ],
    },
    { source: expenseSourceFor(record.source) },
  );
  await db.transaction((tx) =>
    linkDocumentToExpense(
      tx,
      orgId,
      row,
      expense.id,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    ),
  );
  return {
    kind: "created",
    inboundDocumentId: row.id,
    expenseId: expense.id,
  };
}

/**
 * Stores one source record and links or drafts it. Calling it again with the
 * same `(source, externalRef)` returns `duplicate`, or `ignored` when the
 * user deleted the linked document. Nothing here issues or submits an
 * invoice: transmitted records are only linked to existing invoices.
 *
 * The draft expense is created through `createDraftExpense`, which uses its
 * own connection for the FX lookup and number, so the steps are sequential
 * rather than one transaction. A crash between them leaves an UNMATCHED row,
 * which `listExceptions` reports.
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
): Promise<IngestOutcome> {
  const record = sourceRecordSchema.parse(input);
  return withOrgLock(orgId, () => ingestLocked(orgId, record));
}

async function ingestLocked(
  orgId: string,
  record: SourceRecord,
): Promise<IngestOutcome> {
  const existing = await findExisting(orgId, record);
  if (existing) {
    return {
      kind:
        existing.status === INBOUND_DOCUMENT_STATUS.IGNORED
          ? "ignored"
          : "duplicate",
      inboundDocumentId: existing.id,
    };
  }

  const inserted = await insertRow(orgId, record);
  if (!inserted) {
    // Lost a race with a parallel ingest of the same record.
    const raced = await findExisting(orgId, record);
    if (!raced) throw new Error("Source record insert failed");
    return { kind: "duplicate", inboundDocumentId: raced.id };
  }

  return settleStoredRow(orgId, inserted, record);
}

/**
 * Everything after the row is stored: credit notes wait for review, then the
 * row is linked, flagged, or drafted as an expense. Shared by a record that
 * arrives whole (`ingestSourceRecord`) and a stored file that is read later
 * (`completeSourceRecord`). The caller holds the organisation's lock. The row
 * must hold the amount and date of `record`.
 */
export async function settleStoredRow(
  orgId: string,
  inserted: StoredRow,
  record: SourceRecord,
): Promise<IngestOutcome> {
  // A credit note reverses an invoice: it is kept for review and never
  // compared with, linked to, or drafted as an expense.
  if (record.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    return { kind: "unmatched", inboundDocumentId: inserted.id };
  }

  const match = await findCanonicalMatch(orgId, inserted.id);

  if (match.kind === "linked") {
    const outcome = await applyLink(orgId, inserted, match);
    if (outcome) return outcome;
    // The target vanished between match and link: treat the record as unmatched.
  }

  if (match.kind === "possible_duplicate" || match.kind === "amount_mismatch") {
    const flagId = await createFlag(
      orgId,
      match.kind === "amount_mismatch"
        ? DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH
        : DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      match.target.id,
      { id: inserted.id, amount: record.amount },
    );
    return {
      kind: "flagged",
      inboundDocumentId: inserted.id,
      flagIds: [flagId],
    };
  }

  if (record.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) {
    return { kind: "unmatched", inboundDocumentId: inserted.id };
  }

  if (!(await canDraftWithRealRate(orgId, record))) {
    return { kind: "unmatched", inboundDocumentId: inserted.id };
  }

  return draftFromRecord(orgId, inserted, record);
}
