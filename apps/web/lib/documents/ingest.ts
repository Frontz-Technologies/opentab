import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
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
import {
  findCanonicalMatch,
  type CanonicalMatch,
  type MatchTarget,
} from "./match";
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
  target: MatchTarget,
  doc: { id: string; amount: string },
) {
  const isInvoice = target.type === "invoice";
  const [canonical] = isInvoice
    ? await db
        .select({ total: invoices.total })
        .from(invoices)
        .where(and(eq(invoices.id, target.id), eq(invoices.orgId, orgId)))
    : await db
        .select({ total: expenses.total })
        .from(expenses)
        .where(and(eq(expenses.id, target.id), eq(expenses.orgId, orgId)));
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId,
      kind,
      ...(isInvoice ? { invoiceId: target.id } : { expenseId: target.id }),
      inboundDocumentId: doc.id,
      detailJson: {
        documentAmount: doc.amount,
        canonicalAmount: canonical?.total ?? null,
      },
    })
    .returning({ id: documentFlags.id });
  return flag.id;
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

type StoredRow = NonNullable<Awaited<ReturnType<typeof insertRow>>>;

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
  record: { currency?: string | null; issueDate: string },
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
  build?: IngestOptions["build"],
): Promise<IngestOutcome> {
  if (build) {
    const { expenseId } = await build(row);
    return { kind: "created", inboundDocumentId: row.id, expenseId };
  }
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const { expense } = await createDraftExpense(
    orgId,
    {
      expenseDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
      currencyCode: row.currency ?? org?.defaultCurrency ?? "EUR",
      usesInclusiveTax: true,
      supplierInvoiceNumber: row.documentNumber ?? "",
      contactName: row.counterpartyName ?? "",
      contactVatNumber: row.counterpartyTaxId ?? "",
      categoryId: "",
      description: "",
      notes: "",
      items: [
        {
          sortOrder: 0,
          name: row.counterpartyName ?? row.documentNumber ?? row.kind,
          description: "",
          quantity: "1",
          unitPrice: row.amount ?? "0",
          taxRate: "0.00",
        },
      ],
    },
    { source: expenseSourceFor(row.source) },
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

export interface IngestOptions {
  /**
   * Creates the expense for an unmatched received record, instead of the
   * default one-item draft. It must be safe to run twice for one row.
   */
  build?: (row: InboundDocument) => Promise<{ expenseId: string }>;
  /**
   * Creates the external invoice for an unmatched issued record. Without it
   * an issued record stays unmatched. It must be safe to run twice for one
   * row, and it must never number, send or submit the invoice.
   */
  buildInvoice?: (row: InboundDocument) => Promise<{ invoiceId: string }>;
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
 * The repair step of a sync leaves exactly these rows alone.
 */
export async function isLegitimatelyUnmatched(
  orgId: string,
  rowId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      kind: inboundDocuments.kind,
      source: inboundDocuments.source,
      currency: inboundDocuments.currency,
      issueDate: inboundDocuments.issueDate,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, rowId), eq(inboundDocuments.orgId, orgId)),
    );
  if (!row || row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) return true;
  if (await hasOpenFlag(orgId, rowId)) return true;
  // An issued record becomes an invoice in euro, whatever the exchange rate.
  if (row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) return false;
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
 * The draft expense is created through `createDraftExpense`, which uses its
 * own connection for the FX lookup and number, so the steps are sequential
 * rather than one transaction. A crash between them leaves an UNMATCHED row,
 * which `listExceptions` reports.
 */
export async function ingestSourceRecord(
  orgId: string,
  input: SourceRecordInput,
  options: IngestOptions = {},
): Promise<IngestOutcome> {
  const record = sourceRecordSchema.parse(input);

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

  return matchAndBuild(orgId, inserted, options);
}

/**
 * The steps after a source row exists: match against what the user already
 * has (link, or raise a flag), then draft. Shared by a fresh ingest and by the
 * repair of a row that a crash left half-finished, so a repaired row is
 * matched and flagged exactly like a new one before anything is drafted.
 */
async function matchAndBuild(
  orgId: string,
  row: StoredRow,
  options: IngestOptions,
): Promise<IngestOutcome> {
  // A credit note reverses an invoice: it is kept for review and never
  // compared with, linked to, or drafted as an expense.
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }

  const match = await findCanonicalMatch(orgId, row.id);

  if (match.kind === "linked") {
    const outcome = await applyLink(orgId, row, match);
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
      },
    );
    return {
      kind: "flagged",
      inboundDocumentId: row.id,
      flagIds: [flagId],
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

  if (row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) {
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
 */
export async function resumeSourceRecord(
  orgId: string,
  rowId: string,
  options: IngestOptions = {},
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
    row.matchedInvoiceId
  ) {
    return null;
  }
  // A flag of any status means a person has been or is being asked.
  if (await hasOpenFlag(orgId, row.id, true)) return null;
  return matchAndBuild(orgId, row, options);
}
