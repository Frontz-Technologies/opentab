import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  expenses,
  EXPENSE_SOURCE,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  DOCUMENT_FLAG_KIND,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createDraftExpense, storeSourceFile } from "@/lib/expenses";
import { linkDocumentToExpense, linkDocumentToInvoice } from "./link";
import { findCanonicalMatch } from "./match";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import {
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
        ? normalizeTaxId(record.counterpartyTaxId)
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

  if (!inserted) {
    // Lost a race with a parallel ingest of the same record.
    const raced = await findExisting(orgId, record);
    if (!raced) throw new Error("Source record insert failed");
    return { kind: "duplicate", inboundDocumentId: raced.id };
  }

  const match = await findCanonicalMatch(orgId, inserted.id);

  if (match.kind === "linked") {
    const linked = await db.transaction((tx) =>
      match.target.type === "expense"
        ? linkDocumentToExpense(
            tx,
            orgId,
            inserted,
            match.target.id,
            match.method,
          )
        : linkDocumentToInvoice(
            tx,
            orgId,
            inserted.id,
            match.target.id,
            match.method,
          ),
    );
    if (linked) {
      return {
        kind: "linked",
        inboundDocumentId: inserted.id,
        ...(match.target.type === "expense"
          ? { expenseId: match.target.id }
          : { invoiceId: match.target.id }),
      };
    }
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

  const { expense } = await createDraftExpense(
    orgId,
    {
      expenseDate: record.issueDate,
      currencyCode: record.currency?.toUpperCase() ?? "EUR",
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
    { source: EXPENSE_SOURCE.MYDATA },
  );
  await db.transaction((tx) =>
    linkDocumentToExpense(
      tx,
      orgId,
      inserted,
      expense.id,
      INBOUND_DOCUMENT_LINK_METHOD.NEW,
    ),
  );
  return {
    kind: "created",
    inboundDocumentId: inserted.id,
    expenseId: expense.id,
  };
}
