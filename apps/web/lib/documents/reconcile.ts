import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  creditNotes,
  CREDIT_NOTE_STATUS,
  documents,
  expenses,
  invoices,
  INVOICE_STATUS,
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_STATUS,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PURCHASE_KINDS, type Kind } from "@/lib/books";
import { bookedVatAgrees } from "./booked-vat";
import { billKinds, identityOfBill, loadBills } from "./bill-candidates";
import { openFlagOn } from "./claim";
import { decide, DUPLICATE_DAYS, WINDOW_DAYS } from "./decide";
import { identityOfExpense, identityOfRow } from "./identity";
import { canFillMissingVat } from "./missing-vat";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import type { Candidate, Decision, DocumentIdentity } from "./reconcile-types";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
import { loadSaleCandidates } from "./sale-candidates";
import { SOURCE_RECORD_KIND } from "./types";
import { signedAmount } from "./signed-amount";
import { windowOf } from "./sql-window";
import { taxIdSql } from "./tax-id-sql";

export interface ReconcileOptions {
  /** Documents of the same batch not stored yet; a match names `{ type: "pending", index }`. */
  pending?: DocumentIdentity[];
  /** The total and VAT the provider would write on a fill (see `canFillMissingVat`). */
  fillProposal?: { total: string; taxAmount: string };
  /** The kinds read from `document` too; defaults to `DOCUMENT_READ_KINDS`. */
  documentKinds?: readonly Kind[];
}

type ExpenseRow = typeof expenses.$inferSelect;
type InboundDocumentRow = typeof inboundDocuments.$inferSelect;

/**
 * Expenses the arriving document may be: same tax ID within the window, or any
 * expense dated within a week (widest window for tax-ID-free rules).
 */
export async function loadExpenses(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  countryCode: string | null,
): Promise<ExpenseRow[]> {
  const range = windowOf(id.issueDate, WINDOW_DAYS);
  const week = windowOf(id.issueDate, DUPLICATE_DAYS);
  // Without a date only the supplier's tax ID can narrow the search.
  if (!range && id.partyTaxId === "") return [];
  const taxId = taxIdSql(expenses.contactVatNumber, countryCode);
  const between = (w: NonNullable<typeof range>) =>
    sql`${expenses.expenseDate} between ${w.from} and ${w.to}`;
  const sameSupplier =
    id.partyTaxId === "" ? undefined : sql`${taxId} = ${id.partyTaxId}`;
  return db
    .select()
    .from(expenses)
    .where(
      and(
        eq(expenses.orgId, orgId),
        id.docType === "credit_note"
          ? lt(expenses.total, "0")
          : gte(expenses.total, "0"),
        range && week
          ? or(sameSupplier && and(sameSupplier, between(range)), between(week))
          : sameSupplier,
      ),
    )
    .orderBy(asc(expenses.createdAt));
}

/** Stored records that nobody has booked yet: not ignored, no target. */
async function loadWaiting(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  kinds?: readonly Kind[],
): Promise<Candidate[]> {
  const range = windowOf(id.issueDate, WINDOW_DAYS);
  if (!range && id.partyTaxId === "") return [];
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.direction, INBOUND_DOCUMENT_DIRECTION.PURCHASE),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        isNull(inboundDocuments.matchedExpenseId),
        isNull(inboundDocuments.matchedInvoiceId),
        isNull(inboundDocuments.matchedCreditNoteId),
        billKinds(kinds).length > 0
          ? isNull(inboundDocuments.documentId)
          : undefined,
        // A flagged record waits for its card; claimRow refuses it as well.
        notExists(openFlagOn(db, orgId)),
        id.docType === "credit_note"
          ? eq(inboundDocuments.kind, SOURCE_RECORD_KIND.CREDIT_NOTE)
          : ne(inboundDocuments.kind, SOURCE_RECORD_KIND.CREDIT_NOTE),
        id.rowId ? ne(inboundDocuments.id, id.rowId) : undefined,
        range
          ? or(
              isNull(inboundDocuments.issueDate),
              sql`${inboundDocuments.issueDate} between ${range.from} and ${range.to}`,
            )
          : eq(inboundDocuments.counterpartyTaxId, id.partyTaxId),
      ),
    );
  return rows.map((r) => ({
    target: { type: "source", id: r.id },
    identity: identityOfRow(r),
  }));
}

/** Ids among the rows' sale targets that are cancelled (an expense never is). */
async function cancelledTargets(
  db: Db,
  orgId: string,
  type: "expense" | "invoice" | "credit_note",
  rows: InboundDocumentRow[],
): Promise<Set<string>> {
  if (type === "expense") return new Set();
  const ids = rows.flatMap((r) => {
    const id = type === "invoice" ? r.matchedInvoiceId : r.matchedCreditNoteId;
    return id ? [id] : [];
  });
  if (ids.length === 0) return new Set();
  const found =
    type === "invoice"
      ? await db
          .select({ id: invoices.id })
          .from(invoices)
          .where(
            and(
              eq(invoices.orgId, orgId),
              inArray(invoices.id, ids),
              eq(invoices.status, INVOICE_STATUS.CANCELLED),
            ),
          )
      : await db
          .select({ id: creditNotes.id })
          .from(creditNotes)
          .where(
            and(
              eq(creditNotes.orgId, orgId),
              inArray(creditNotes.id, ids),
              eq(creditNotes.status, CREDIT_NOTE_STATUS.CANCELLED),
            ),
          );
  return new Set(found.map((r) => r.id));
}

/**
 * Records with UID or MARK already booked as expense, invoice or credit note:
 * the target follows the arriving document, so a purchase never becomes an
 * invoice nor a sale an expense.
 */
async function loadBooked(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  kinds?: readonly Kind[],
): Promise<Candidate[]> {
  const same = [
    id.sourceUid ? eq(inboundDocuments.sourceUid, id.sourceUid) : undefined,
    id.sourceMark ? eq(inboundDocuments.externalRef, id.sourceMark) : undefined,
  ].filter((c) => c !== undefined);
  if (same.length === 0) return [];
  const type =
    id.direction === INBOUND_DOCUMENT_DIRECTION.PURCHASE
      ? "expense"
      : id.docType === "credit_note"
        ? "credit_note"
        : "invoice";
  const column = {
    expense: inboundDocuments.matchedExpenseId,
    invoice: inboundDocuments.matchedInvoiceId,
    credit_note: inboundDocuments.matchedCreditNoteId,
  }[type];
  // A row may be linked to a document of `document` instead of the old table.
  const onDocument =
    type === "expense"
      ? billKinds(kinds).length > 0
      : (kinds ?? DOCUMENT_READ_KINDS).includes(type);
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.direction, id.direction),
        onDocument
          ? or(isNotNull(column), isNotNull(inboundDocuments.documentId))
          : isNotNull(column),
        id.rowId ? ne(inboundDocuments.id, id.rowId) : undefined,
        or(...same),
      ),
    )
    .orderBy(asc(inboundDocuments.createdAt), asc(inboundDocuments.id));
  const cancelled = await cancelledTargets(db, orgId, type, rows);
  const onDoc = onDocument
    ? await documentTargets(db, orgId, type, rows)
    : { live: new Set<string>(), void: new Set<string>() };
  for (const id of onDoc.void) cancelled.add(id);
  return rows.flatMap((r) => {
    const oldId =
      type === "expense"
        ? r.matchedExpenseId
        : type === "invoice"
          ? r.matchedInvoiceId
          : r.matchedCreditNoteId;
    const fromDocument =
      !oldId && !!r.documentId && onDoc.live.has(r.documentId);
    const targetId = oldId ?? (fromDocument ? r.documentId : null);
    return targetId
      ? [
          {
            target: fromDocument
              ? { type, id: targetId, document: true as const }
              : { type, id: targetId },
            identity: {
              ...identityOfRow(r),
              cancelled: cancelled.has(targetId),
            },
          },
        ]
      : [];
  });
}

/**
 * Of the documents the rows are booked to: the ones that still count (a bill
 * neither void nor deleted, a sale not deleted) and the void ones. A document
 * of another kind than the arriving one is no target.
 */
async function documentTargets(
  db: Db,
  orgId: string,
  type: "expense" | "invoice" | "credit_note",
  rows: InboundDocumentRow[],
): Promise<{ live: Set<string>; void: Set<string> }> {
  const ids = rows.flatMap((r) => (r.documentId ? [r.documentId] : []));
  if (ids.length === 0) return { live: new Set(), void: new Set() };
  const found = await db
    .select({ id: documents.id, status: documents.status })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        inArray(documents.id, ids),
        type === "expense"
          ? inArray(documents.kind, [...PURCHASE_KINDS])
          : eq(documents.kind, type),
        isNull(documents.deletedAt),
      ),
    );
  const voided = found.filter((d) => d.status === "void");
  return {
    // A void bill is gone, as a deleted expense was; a void sale is cancelled.
    live: new Set(
      found
        .filter((d) => type !== "expense" || d.status !== "void")
        .map((d) => d.id),
    ),
    void: new Set(type === "expense" ? [] : voided.map((d) => d.id)),
  };
}

/** The source-record kind whose sign a document type carries. */
const kindOf = (docType: DocumentIdentity["docType"]) =>
  docType === "credit_note" ? SOURCE_RECORD_KIND.CREDIT_NOTE : null;

/**
 * Expenses that carry the arriving number but not its VAT, and may still
 * receive it: the fill the provider is about to write makes them agree.
 */
async function loadFillable(
  db: Db,
  orgId: string,
  id: DocumentIdentity,
  rows: ExpenseRow[],
  proposal: ReconcileOptions["fillProposal"],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!proposal || !bookedVatAgrees({ bookedVat: id.bookedVat }, proposal)) {
    return out;
  }
  for (const e of rows) {
    if (
      id.number !== "" &&
      normalizeDocumentNumber(e.supplierInvoiceNumber ?? "") === id.number &&
      Number(e.total).toFixed(2) ===
        signedAmount(kindOf(id.docType), proposal.total) &&
      (await canFillMissingVat(db, orgId, e))
    ) {
      out.add(e.id);
    }
  }
  return out;
}

/**
 * Decides what an arriving document is: link, review, or new. Read-only: takes
 * no lock and never submits; the caller writes. Sales match invoices or credit
 * notes, never expenses. Every query is scoped to orgId.
 */
export async function reconcileDocument(
  db: Db,
  orgId: string,
  identity: DocumentIdentity,
  options: ReconcileOptions = {},
): Promise<Decision> {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const countryCode = org?.countryCode ?? null;
  // Tax IDs are compared the way the org's expenses are.
  identity = {
    ...identity,
    partyTaxId: normalizeTaxId(identity.partyTaxId, countryCode),
  };
  const pending = (options.pending ?? []).map((p, index) => ({
    target: { type: "pending" as const, index },
    identity: p,
  }));
  if (identity.direction !== INBOUND_DOCUMENT_DIRECTION.PURCHASE) {
    const [sales, booked] = await Promise.all([
      loadSaleCandidates(
        db,
        orgId,
        identity,
        countryCode,
        options.documentKinds,
      ),
      loadBooked(db, orgId, identity, options.documentKinds),
    ]);
    return decide(identity, { booked, pool: [...sales, ...pending] });
  }
  const kinds = options.documentKinds;
  const [rows, bills, waiting, booked] = await Promise.all([
    loadExpenses(db, orgId, identity, countryCode),
    loadBills(db, orgId, identity, countryCode, kinds),
    loadWaiting(db, orgId, identity, kinds),
    loadBooked(db, orgId, identity, kinds),
  ]);
  const pool: Candidate[] = [
    ...rows.map((e) => ({
      target: { type: "expense" as const, id: e.id },
      identity: identityOfExpense(e, countryCode),
    })),
    ...bills.map((b) => ({
      target: { type: "expense" as const, id: b.id, document: true as const },
      identity: identityOfBill(b, countryCode),
    })),
    ...waiting,
    ...pending,
  ];
  const fillable = await loadFillable(
    db,
    orgId,
    identity,
    rows,
    options.fillProposal,
  );
  return decide(identity, { booked, pool, fillable });
}
