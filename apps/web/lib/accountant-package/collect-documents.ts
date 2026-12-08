import { and, asc, eq, gte, inArray, lte, notInArray } from "drizzle-orm";
import {
  creditNotes,
  expenseAttachments,
  expenses,
  invoiceAttachments,
  invoices,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { monthRange } from "./period";

export type PackageSection = "issued" | "received";

export type PackageSource =
  | { kind: "invoice-render"; id: string }
  | { kind: "credit-note-render"; id: string }
  | { kind: "stored"; key: string; mimeType: string; fileName: string }
  | { kind: "missing" };

export type DocumentType = "invoice" | "credit-note" | "expense";

export type PackageEntry = {
  section: PackageSection;
  documentType: DocumentType;
  documentId: string;
  date: string;
  counterparty: string | null;
  number: string | null;
  source: PackageSource;
};

/**
 * A stored file key is only readable when it sits under the org's own
 * folder and has no parent-directory segment. A row that fails this is
 * treated as a missing file, so a bad path can never make the job read
 * another org's data.
 */
export function isOrgFileKey(orgId: string, key: string): boolean {
  return (
    key.startsWith(`${orgId}/`) &&
    !key.includes("\\") &&
    !key.split("/").some((part) => part === ".." || part === "")
  );
}

function storedSource(
  orgId: string,
  file: { filePath: string; mimeType: string; fileName: string } | undefined,
): PackageSource {
  if (!file || !isOrgFileKey(orgId, file.filePath)) return { kind: "missing" };
  return {
    kind: "stored",
    key: file.filePath,
    mimeType: file.mimeType,
    fileName: file.fileName,
  };
}

async function issuedInvoiceEntries(
  orgId: string,
  period: string,
): Promise<PackageEntry[]> {
  const { from, to } = monthRange(period);
  const rows = await db
    .select({
      id: invoices.id,
      origin: invoices.origin,
      date: invoices.issueDate,
      number: invoices.invoiceNumber,
      counterparty: invoices.contactName,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.orgId, orgId),
        gte(invoices.issueDate, from),
        lte(invoices.issueDate, to),
        notInArray(invoices.status, [
          INVOICE_STATUS.DRAFT,
          INVOICE_STATUS.CANCELLED,
        ]),
      ),
    );

  // Any stored original goes into the package, whatever the invoice's
  // origin. Our own layout is only the fallback for invoices made here.
  const invoiceIds = rows.map((r) => r.id);
  const files =
    invoiceIds.length === 0
      ? []
      : await db
          .select({
            invoiceId: invoiceAttachments.invoiceId,
            filePath: invoiceAttachments.filePath,
            fileName: invoiceAttachments.fileName,
            mimeType: invoiceAttachments.mimeType,
          })
          .from(invoiceAttachments)
          .innerJoin(invoices, eq(invoices.id, invoiceAttachments.invoiceId))
          .where(
            and(
              eq(invoices.orgId, orgId),
              inArray(invoiceAttachments.invoiceId, invoiceIds),
            ),
          )
          .orderBy(asc(invoiceAttachments.uploadedAt));
  const filesByInvoice = new Map<string, typeof files>();
  for (const file of files) {
    filesByInvoice.set(file.invoiceId, [
      ...(filesByInvoice.get(file.invoiceId) ?? []),
      file,
    ]);
  }

  return rows.flatMap((r) => {
    const base = {
      section: "issued" as const,
      documentType: "invoice" as const,
      documentId: r.id,
      date: r.date,
      counterparty: r.counterparty,
      number: r.number,
    };
    const attached = filesByInvoice.get(r.id) ?? [];
    if (attached.length === 0) {
      return [
        {
          ...base,
          source:
            r.origin === "external"
              ? { kind: "missing" as const }
              : { kind: "invoice-render" as const, id: r.id },
        },
      ];
    }
    return attached.map((file) => ({
      ...base,
      source: storedSource(orgId, file),
    }));
  });
}

async function issuedCreditNoteEntries(
  orgId: string,
  period: string,
): Promise<PackageEntry[]> {
  const { from, to } = monthRange(period);
  const rows = await db
    .select({
      id: creditNotes.id,
      date: creditNotes.issueDate,
      number: creditNotes.creditNoteNumber,
      counterparty: creditNotes.contactName,
    })
    .from(creditNotes)
    .where(
      and(
        eq(creditNotes.orgId, orgId),
        gte(creditNotes.issueDate, from),
        lte(creditNotes.issueDate, to),
        notInArray(creditNotes.status, [
          CREDIT_NOTE_STATUS.DRAFT,
          CREDIT_NOTE_STATUS.CANCELLED,
        ]),
      ),
    );
  return rows.map((r) => ({
    section: "issued" as const,
    documentType: "credit-note" as const,
    documentId: r.id,
    date: r.date,
    counterparty: r.counterparty,
    number: r.number,
    source: { kind: "credit-note-render" as const, id: r.id },
  }));
}

async function receivedEntries(
  orgId: string,
  period: string,
): Promise<PackageEntry[]> {
  const { from, to } = monthRange(period);
  const rows = await db
    .select({
      id: expenses.id,
      date: expenses.expenseDate,
      number: expenses.supplierInvoiceNumber,
      fallbackNumber: expenses.expenseNumber,
      counterparty: expenses.contactName,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.orgId, orgId),
        gte(expenses.expenseDate, from),
        lte(expenses.expenseDate, to),
      ),
    );
  if (rows.length === 0) return [];

  const files = await db
    .select({
      expenseId: expenseAttachments.expenseId,
      filePath: expenseAttachments.filePath,
      fileName: expenseAttachments.fileName,
      mimeType: expenseAttachments.mimeType,
    })
    .from(expenseAttachments)
    .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
    .where(
      and(
        eq(expenses.orgId, orgId),
        inArray(
          expenseAttachments.expenseId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(expenseAttachments.uploadedAt));
  const byExpense = new Map<string, typeof files>();
  for (const file of files) {
    byExpense.set(file.expenseId, [
      ...(byExpense.get(file.expenseId) ?? []),
      file,
    ]);
  }

  return rows.flatMap((r) => {
    const base = {
      section: "received" as const,
      documentType: "expense" as const,
      documentId: r.id,
      date: r.date,
      counterparty: r.counterparty,
      number: r.number ?? r.fallbackNumber,
    };
    const attached = byExpense.get(r.id) ?? [];
    if (attached.length === 0) {
      return [{ ...base, source: { kind: "missing" as const } }];
    }
    return attached.map((file) => ({
      ...base,
      source: storedSource(orgId, file),
    }));
  });
}

/**
 * Everything that belongs in the package for one month: issued invoices
 * and credit notes (drafts and cancelled excluded) and received expenses.
 * Each entry says where its file comes from, or that it has none. Every
 * query is scoped by `orgId`; attachment tables are joined through their
 * org-scoped parent.
 */
export async function collectPackageDocuments(
  orgId: string,
  period: string,
): Promise<PackageEntry[]> {
  const [invoiceEntries, creditNoteEntries, expenseEntries] = await Promise.all(
    [
      issuedInvoiceEntries(orgId, period),
      issuedCreditNoteEntries(orgId, period),
      receivedEntries(orgId, period),
    ],
  );
  const entries = [...invoiceEntries, ...creditNoteEntries, ...expenseEntries];
  return entries.sort(
    (a, b) =>
      a.section.localeCompare(b.section) ||
      a.date.localeCompare(b.date) ||
      (a.number ?? "").localeCompare(b.number ?? "") ||
      a.documentId.localeCompare(b.documentId),
  );
}
