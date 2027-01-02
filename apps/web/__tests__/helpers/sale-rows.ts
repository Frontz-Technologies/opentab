import { eq, sql } from "drizzle-orm";
import { numberColumns } from "@/lib/books";
import {
  documentLinks,
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";

/** Where a seeded sale stands. `paid` is stored as issued with all of it paid. */
export const SALE = {
  DRAFT: "draft",
  SENT: "issued",
  PUBLISHED: "issued",
  PAID: "paid",
  CANCELLED: "void",
} as const;

export type SaleStatus = (typeof SALE)[keyof typeof SALE];

export type SaleSeed = {
  id?: string;
  orgId: string;
  contactId?: string | null;
  contactName?: string | null;
  contactVatNumber?: string | null;
  number?: string | null;
  status?: SaleStatus;
  issueDate?: string;
  dueDate?: string | null;
  currencyCode?: string;
  exchangeRate?: string;
  subtotal?: string;
  taxAmount?: string;
  total?: string;
  amountPaid?: string;
  balance?: string;
  external?: boolean;
  /** A credit note only: the invoice it credits, for its whole total. */
  invoiceId?: string | null;
  reason?: string;
};

export type SaleLine = {
  saleId: string;
  name?: string;
  sortOrder?: number;
  quantity?: string;
  unitPrice?: string;
  taxRate?: string;
  taxAmount?: string;
  lineTotal?: string;
};

const money = (value: number) => value.toFixed(2);
let seq = 0;
const REASONS = ["return", "correction", "discount", "other"];
const reasonOf = (reason = "return") =>
  REASONS.includes(reason) ? reason : "other";

async function insertSale(
  db: TestDatabase,
  kind: "invoice" | "credit_note",
  v: SaleSeed,
) {
  const total = Number(v.total ?? 0);
  const vat = Number(v.taxAmount ?? 0);
  const net = money(total - vat);
  const status = v.status ?? "draft";
  const paid =
    status === "paid"
      ? total
      : v.amountPaid !== undefined
        ? Number(v.amountPaid)
        : v.balance !== undefined
          ? total - Number(v.balance)
          : 0;
  const external = v.external || !v.contactId;
  const [doc] = await db
    .insert(documents)
    .values({
      ...(v.id ? { id: v.id } : {}),
      orgId: v.orgId,
      kind,
      direction: "sale",
      typeCode: kind === "invoice" ? "380" : "381",
      origin: v.external ? "integration" : "manual",
      integration: v.external ? "mydata" : null,
      issuer: external ? "external" : "opentab",
      status: status === "paid" ? "issued" : status,
      ...numberColumns(v.number === undefined ? `S-${++seq}` : v.number),
      contactId: v.contactId ?? null,
      counterpartyName: v.contactName ?? null,
      counterpartyTaxId: v.contactVatNumber ?? null,
      reason: kind === "credit_note" ? reasonOf(v.reason) : null,
      issueDate: v.issueDate ?? "2026-01-01",
      dueDate: kind === "invoice" ? (v.dueDate ?? null) : null,
      currencyCode: v.currencyCode ?? "EUR",
      exchangeRate: v.exchangeRate ?? "1",
      amountsMode: "recorded",
      lineNetTotal: net,
      taxExclusiveTotal: net,
      vatTotal: money(vat),
      taxInclusiveTotal: money(total),
      payableTotal: money(total),
      paidTotal: money(paid),
    })
    .returning();
  if (v.invoiceId) {
    await db.insert(documentLinks).values({
      orgId: v.orgId,
      fromDocumentId: doc.id,
      toDocumentId: v.invoiceId,
      type: "credits",
      amount: money(total),
    });
  }
  return doc;
}

const insertSales =
  (kind: "invoice" | "credit_note") =>
  async (db: TestDatabase, values: SaleSeed | SaleSeed[]) => {
    const rows = [];
    for (const v of [values].flat()) rows.push(await insertSale(db, kind, v));
    return rows;
  };

export const insertInvoices = insertSales("invoice");
export const insertCreditNotes = insertSales("credit_note");

/** Lines of seeded sales, each with its VAT row. */
export async function insertSaleLines(
  db: TestDatabase,
  values: SaleLine | SaleLine[],
): Promise<void> {
  for (const v of [values].flat()) {
    const [{ orgId, position }] = await db
      .select({
        orgId: documents.orgId,
        position: sql<number>`1 + (select count(*)::int from document_line l where l.document_id = document.id)`,
      })
      .from(documents)
      .where(eq(documents.id, v.saleId));
    const tax = Number(v.taxAmount ?? 0);
    const quantity = v.quantity ?? "1";
    const net =
      v.lineTotal !== undefined
        ? money(Number(v.lineTotal) - tax)
        : money(Number(quantity) * Number(v.unitPrice ?? 0));
    const [line] = await db
      .insert(documentLines)
      .values({
        orgId,
        documentId: v.saleId,
        position,
        name: v.name ?? "L",
        quantity,
        unitPrice: v.unitPrice ?? net,
        netAmount: net,
      })
      .returning();
    const rate = Number(v.taxRate ?? 0);
    await db.insert(documentLineTaxes).values({
      orgId,
      documentId: v.saleId,
      lineId: line.id,
      taxType: "vat",
      categoryCode: rate > 0 ? "S" : "Z",
      rate: rate.toFixed(4),
      baseAmount: net,
      amount: money(tax),
    });
  }
}
