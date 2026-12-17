import {
  and,
  asc,
  eq,
  gte,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_STATUS,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { bookedVatAgrees } from "./booked-vat";
import { openFlagOn } from "./claim";
import { decide, DUPLICATE_DAYS, WINDOW_DAYS } from "./decide";
import { identityOfExpense, identityOfRow } from "./identity";
import { canFillMissingVat } from "./missing-vat";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import type { Candidate, Decision, DocumentIdentity } from "./reconcile-types";
import { SOURCE_RECORD_KIND } from "./types";
import { windowOf } from "./sql-window";
import { taxIdSql } from "./tax-id-sql";

export interface ReconcileOptions {
  /** Documents of the same batch not stored yet; a match names `{ type: "pending", index }`. */
  pending?: DocumentIdentity[];
  /** The total and VAT the provider would write on a fill (see `canFillMissingVat`). */
  fillProposal?: { total: string; taxAmount: string };
  /**
   * Compare with stored records nobody has booked yet (default true). A
   * caller that cannot link two records leaves them out.
   */
  includeWaiting?: boolean;
}

type ExpenseRow = typeof expenses.$inferSelect;

/**
 * Expenses of the org the arriving document may be: the same supplier (same
 * tax ID) within the window, or any expense dated within a week, which every
 * rule that fires without equal tax IDs needs at most.
 */
export async function loadExpenses(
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
  orgId: string,
  id: DocumentIdentity,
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
        // A flagged record waits for its card; claimRow refuses it as well.
        notExists(openFlagOn(orgId)),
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

/** Other records with the same UID or MARK that already are a booked expense. */
async function loadBooked(
  orgId: string,
  id: DocumentIdentity,
): Promise<Candidate[]> {
  const same = [
    id.sourceUid ? eq(inboundDocuments.sourceUid, id.sourceUid) : undefined,
    id.sourceMark ? eq(inboundDocuments.externalRef, id.sourceMark) : undefined,
  ].filter((c) => c !== undefined);
  if (same.length === 0) return [];
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        sql`${inboundDocuments.matchedExpenseId} is not null`,
        id.rowId ? ne(inboundDocuments.id, id.rowId) : undefined,
        or(...same),
      ),
    )
    .orderBy(asc(inboundDocuments.createdAt), asc(inboundDocuments.id));
  return rows.flatMap((r) =>
    r.matchedExpenseId
      ? [
          {
            target: { type: "expense" as const, id: r.matchedExpenseId },
            identity: identityOfRow(r),
          },
        ]
      : [],
  );
}

/**
 * Expenses that carry the arriving number but not its VAT, and may still
 * receive it: the fill the provider is about to write makes them agree.
 */
async function loadFillable(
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
      Number(e.total).toFixed(2) === proposal.total &&
      (await canFillMissingVat(db, orgId, e))
    ) {
      out.add(e.id);
    }
  }
  return out;
}

/**
 * Decides what an arriving document is: the same as one OpenTab holds (link),
 * unclear (review, with the differences), or new. Read-only: it takes no lock
 * and never submits anything; the caller writes. A sale is not decided here
 * yet and is always `new`. Every query is scoped to `orgId`.
 */
export async function reconcileDocument(
  orgId: string,
  identity: DocumentIdentity,
  options: ReconcileOptions = {},
): Promise<Decision> {
  if (identity.direction !== INBOUND_DOCUMENT_DIRECTION.PURCHASE) {
    return { kind: "new" };
  }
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
  const [rows, waiting, booked] = await Promise.all([
    loadExpenses(orgId, identity, countryCode),
    options.includeWaiting === false ? [] : loadWaiting(orgId, identity),
    loadBooked(orgId, identity),
  ]);
  const pending = (options.pending ?? []).map((p, index) => ({
    target: { type: "pending" as const, index },
    identity: p,
  }));
  const pool: Candidate[] = [
    ...rows.map((e) => ({
      target: { type: "expense" as const, id: e.id },
      identity: identityOfExpense(e, countryCode),
    })),
    ...waiting,
    ...pending,
  ];
  const fillable = await loadFillable(
    orgId,
    identity,
    rows,
    options.fillProposal,
  );
  return decide(identity, { booked, pool, fillable });
}
