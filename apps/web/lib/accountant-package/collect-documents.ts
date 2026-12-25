import { and, asc, eq, gte, inArray, lte, notInArray } from "drizzle-orm";
import {
  creditNotes,
  expenseAttachments,
  expenses,
  invoiceAttachments,
  inboundDocuments,
  invoices,
  CREDIT_NOTE_STATUS,
  INBOUND_DOCUMENT_STATUS,
  INVOICE_STATUS,
  documentAttachments,
  files as storedFiles,
  type Document,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PURCHASE_KINDS, searchDocuments, type Kind } from "@/lib/books";
import { db as sharedDb } from "@/lib/db";
import { DOCUMENT_READ_KINDS, sourceDateSql } from "@/lib/documents";
import { monthRange } from "./period";

/** `unmatched` holds source records that never became an invoice or expense. */
export type PackageSection = "issued" | "received" | "unmatched";

type PackageSource =
  | { kind: "invoice-render"; id: string }
  | { kind: "credit-note-render"; id: string }
  | { kind: "stored"; key: string; mimeType: string; fileName: string }
  | { kind: "missing" }
  // An invoice or credit note read from the tax office without a file: read-only here, so
  // there is nothing to add.
  | { kind: "unavailable" };

export type DocumentType =
  "invoice" | "credit-note" | "expense" | "source-record";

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
 * A key is readable only under the org's own folder, with no parent segment. A
 * bad path reads as a missing file, never another org's data.
 */
function isOrgFileKey(orgId: string, key: string): boolean {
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
  db: Db,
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
              ? { kind: "unavailable" as const }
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
  db: Db,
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
      origin: creditNotes.origin,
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
    source:
      r.origin === "external"
        ? { kind: "unavailable" as const }
        : { kind: "credit-note-render" as const, id: r.id },
  }));
}

/** What each kind of `document` is called in the package. */
const PACKAGE_TYPE: Partial<Record<Kind, DocumentType>> = {
  invoice: "invoice",
  credit_note: "credit-note",
  bill: "expense",
  supplier_credit: "expense",
};

/** A kind without a name above is listed as its direction's main document. */
const typeOf = (doc: Document): DocumentType =>
  PACKAGE_TYPE[doc.kind as Kind] ??
  (doc.direction === "purchase" ? "expense" : "invoice");

/** Pages of the books' search until none follows. */
async function issuedDocuments(
  db: Db,
  orgId: string,
  period: string,
  kinds: readonly Kind[],
): Promise<Document[]> {
  const { from, to } = monthRange(period);
  const found: Document[] = [];
  for (const kind of kinds) {
    const status = PURCHASE_KINDS.includes(kind) ? "booked" : "issued";
    let cursor: string | undefined;
    do {
      const page = await searchDocuments(db, {
        orgId,
        kind,
        status,
        from,
        to,
        cursor,
        limit: 100,
      });
      found.push(...page.rows.map((r) => r.doc));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  return found;
}

/** What a document without a stored file stands for in the package. */
function sourceWithoutFile(doc: Document): PackageSource {
  if (doc.direction === "purchase") return { kind: "missing" };
  if (doc.issuer === "external") return { kind: "unavailable" };
  if (doc.kind === "invoice") return { kind: "invoice-render", id: doc.id };
  if (doc.kind === "credit_note") {
    return { kind: "credit-note-render", id: doc.id };
  }
  return { kind: "unavailable" };
}

/**
 * Issued (sales) or booked (purchases) documents of the month, not deleted and
 * not void: stored date, frozen name and number. Files come from
 * `document_attachment`, joined to `file` inside the organisation on both sides.
 */
async function documentEntries(
  db: Db,
  orgId: string,
  period: string,
  kinds: readonly Kind[],
): Promise<PackageEntry[]> {
  const docs = await issuedDocuments(db, orgId, period, kinds);
  if (docs.length === 0) return [];
  const attached = await db
    .select({
      documentId: documentAttachments.documentId,
      filePath: storedFiles.storageKey,
      fileName: storedFiles.originalName,
      mimeType: storedFiles.mimeType,
      provenance: documentAttachments.provenance,
    })
    .from(documentAttachments)
    .innerJoin(
      storedFiles,
      and(
        eq(storedFiles.orgId, documentAttachments.orgId),
        eq(storedFiles.id, documentAttachments.fileId),
      ),
    )
    .where(
      and(
        eq(documentAttachments.orgId, orgId),
        inArray(
          documentAttachments.documentId,
          docs.map((d) => d.id),
        ),
      ),
    )
    .orderBy(asc(documentAttachments.createdAt));
  return docs.flatMap((doc) => {
    const base = {
      section:
        doc.direction === "purchase"
          ? ("received" as const)
          : ("issued" as const),
      documentType: typeOf(doc),
      documentId: doc.id,
      date: doc.issueDate,
      counterparty: doc.counterpartyName,
      number: doc.number,
    };
    const own = attached.filter((f) => f.documentId === doc.id);
    const stored = (files: typeof own) =>
      files.map((file) => ({ ...base, source: storedSource(orgId, file) }));
    if (doc.direction === "sale" && doc.issuer === "opentab") {
      // Our own PDF stays unless the file we issued or fetched is stored;
      // files added by hand sit beside it.
      const main = own.filter((f) => f.provenance !== "manual");
      const byHand = own.filter((f) => f.provenance === "manual");
      return [
        ...(main.length > 0
          ? stored(main)
          : [{ ...base, source: sourceWithoutFile(doc) }]),
        ...stored(byHand),
      ];
    }
    if (own.length === 0) return [{ ...base, source: sourceWithoutFile(doc) }];
    return stored(own);
  });
}

async function receivedEntries(
  db: Db,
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

/** File name without its extension, to name a record that has no supplier or number. */
const stem = (name: string | null) =>
  name ? name.replace(/\.[^./\\]{1,8}$/, "") : null;

/**
 * Source records for the month that became no invoice or expense, not ignored.
 * Day is the document date, else the mail date. Records linked to an expense or
 * invoice are already in the package as that document.
 */
async function unmatchedEntries(
  db: Db,
  orgId: string,
  period: string,
): Promise<PackageEntry[]> {
  const { from, to } = monthRange(period);
  const rows = await db
    .select({
      id: inboundDocuments.id,
      date: sourceDateSql,
      counterparty: inboundDocuments.counterpartyName,
      number: inboundDocuments.documentNumber,
      filePath: inboundDocuments.filePath,
      fileName: inboundDocuments.fileName,
      mimeType: inboundDocuments.mimeType,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        gte(sourceDateSql, from),
        lte(sourceDateSql, to),
      ),
    )
    .orderBy(asc(sourceDateSql), asc(inboundDocuments.id));
  return rows.map((r) => ({
    section: "unmatched" as const,
    documentType: "source-record" as const,
    documentId: r.id,
    date: r.date,
    counterparty: r.counterparty ?? (r.number ? null : stem(r.fileName)),
    number: r.number,
    source: storedSource(
      orgId,
      r.filePath
        ? {
            filePath: r.filePath,
            mimeType: r.mimeType ?? "application/octet-stream",
            fileName: r.fileName ?? "file",
          }
        : undefined,
    ),
  }));
}

/**
 * Package for one month: issued invoices and credit notes (drafts and cancelled
 * excluded), received expenses, unmatched source records. Kinds in
 * `documentKinds` come from `document`, the others from the old tables. Queries are scoped by
 * orgId; attachments join via their org-scoped parent.
 */
export async function collectPackageDocuments(
  orgId: string,
  period: string,
  db: Db = sharedDb,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<PackageEntry[]> {
  // A kind is read from one place only, so no document is listed twice.
  const old = (kind: Kind, read: () => Promise<PackageEntry[]>) =>
    documentKinds.includes(kind) ? [] : read();
  const parts = await Promise.all([
    old("invoice", () => issuedInvoiceEntries(db, orgId, period)),
    old("credit_note", () => issuedCreditNoteEntries(db, orgId, period)),
    old("bill", () => receivedEntries(db, orgId, period)),
    documentEntries(db, orgId, period, documentKinds),
    unmatchedEntries(db, orgId, period),
  ]);
  const entries = parts.flat();
  return entries.sort(
    (a, b) =>
      a.section.localeCompare(b.section) ||
      a.date.localeCompare(b.date) ||
      (a.number ?? "").localeCompare(b.number ?? "") ||
      a.documentId.localeCompare(b.documentId),
  );
}
