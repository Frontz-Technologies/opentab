import {
  documentLinks,
  documentLines,
  documentLineTaxes,
  documents,
} from "@opentab/db/schema";
import { numberColumns } from "@/lib/books";
import type { TestDatabase } from "@opentab/db/test-utils";

// One document written with amounts the test calculated by hand, in cents.
export type Put = {
  kind: "invoice" | "credit_note" | "debit_note" | "bill" | "supplier_credit";
  status?: string;
  contactId?: string | null;
  name?: string | null;
  taxId?: string | null;
  categoryId?: string | null;
  date?: string;
  due?: string | null;
  net: number;
  vat?: number;
  rate?: number;
  other?: number;
  withholding?: number;
  paid?: number;
  deleted?: boolean;
  /** No VAT row on the line. */
  noVatRow?: boolean;
};

const money = (cents: number) => (cents / 100).toFixed(2);
let seq = 0;

export async function put(
  db: TestDatabase,
  orgId: string,
  p: Put,
): Promise<string> {
  const purchase = p.kind === "bill" || p.kind === "supplier_credit";
  const vat = p.vat ?? 0;
  const incl = p.net + vat;
  const other = p.other ?? 0;
  const withholding = p.withholding ?? 0;
  const [doc] = await db
    .insert(documents)
    .values({
      orgId,
      kind: p.kind,
      direction: purchase ? "purchase" : "sale",
      typeCode: {
        invoice: "380",
        credit_note: "381",
        debit_note: "383",
        bill: "380",
        supplier_credit: "381",
      }[p.kind],
      origin: "manual",
      issuer: purchase || !p.contactId ? "external" : "opentab",
      status: p.status ?? (purchase ? "booked" : "issued"),
      ...numberColumns(`T-${++seq}`),
      contactId: p.contactId ?? null,
      counterpartyName: p.name ?? null,
      counterpartyTaxId: p.taxId ?? null,
      categoryId: p.categoryId ?? null,
      reason: p.kind === "credit_note" ? "return" : null,
      issueDate: p.date ?? "2026-02-10",
      dueDate:
        p.kind === "invoice" || p.kind === "debit_note"
          ? (p.due ?? "2026-03-01")
          : p.kind === "bill"
            ? (p.due ?? null)
            : null,
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
      lineNetTotal: money(p.net),
      taxExclusiveTotal: money(p.net),
      vatTotal: money(vat),
      taxInclusiveTotal: money(incl),
      otherTaxTotal: money(other),
      withholdingTotal: money(withholding),
      payableTotal: money(incl + other - withholding),
      paidTotal: money(p.paid ?? 0),
      deletedAt: p.deleted ? new Date() : null,
    })
    .returning();
  const [line] = await db
    .insert(documentLines)
    .values({
      orgId,
      documentId: doc.id,
      position: 1,
      name: "L",
      quantity: "1",
      unitPrice: money(p.net),
      netAmount: money(p.net),
    })
    .returning();
  if (!p.noVatRow) {
    const rate = p.rate ?? (vat > 0 ? 24 : 0);
    await db.insert(documentLineTaxes).values({
      orgId,
      documentId: doc.id,
      lineId: line.id,
      taxType: "vat",
      categoryCode: rate > 0 ? "S" : "Z",
      rate: rate.toFixed(4),
      baseAmount: money(p.net),
      amount: money(vat),
    });
  }
  return doc.id;
}

/** A credit note credits an invoice for `cents` of its own total. */
export async function credits(
  db: TestDatabase,
  orgId: string,
  from: string,
  to: string,
  cents: number | null,
): Promise<void> {
  await db.insert(documentLinks).values({
    orgId,
    fromDocumentId: from,
    toDocumentId: to,
    type: "credits",
    amount: cents === null ? null : money(cents),
  });
}
