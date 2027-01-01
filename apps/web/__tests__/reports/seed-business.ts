import {
  contacts,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
  expenseCategories,
  organisations,
} from "@opentab/db/schema";
import { numberColumns } from "@/lib/books";
import type { TestDatabase } from "@opentab/db/test-utils";
import { totals, vatCents, type Business, type Line } from "./business-gen";
import { testOrg } from "@opentab/db/test-utils";

const money = (cents: number) => (cents / 100).toFixed(2);
const rateOf = (c: "EUR" | "USD") => (c === "EUR" ? "1" : "0.9");

export type OrgIds = {
  orgId: string;
  contactIds: string[];
  categoryIds: string[];
};

export async function createOrg(
  db: TestDatabase,
  tag: string,
  vatRegistered: boolean | null,
): Promise<OrgIds> {
  const [org] = await db
    .insert(organisations)
    .values(
      testOrg({
        name: tag,
        slug: `${tag}-${Math.random().toString(36).slice(2)}`,
        vatRegistered,
      }),
    )
    .returning();
  const cs = await db
    .insert(contacts)
    .values([0, 1, 2].map((i) => ({ orgId: org.id, displayName: `C${i}` })))
    .returning();
  const cats = await db
    .insert(expenseCategories)
    .values(
      [0, 1].map((i) => ({
        orgId: org.id,
        groupCode: "software",
        code: `c${i}`,
        name: `Cat${i}`,
      })),
    )
    .returning();
  return {
    orgId: org.id,
    contactIds: cs
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((c) => c.id),
    categoryIds: cats
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => c.id),
  };
}

/** Writes the business into `document`. */
export async function seedBusiness(
  db: TestDatabase,
  o: OrgIds,
  biz: Business,
): Promise<void> {
  const ids = new Map<number, string>();
  for (const inv of biz.invoices) {
    ids.set(
      inv.key,
      await newDocument(db, o, {
        kind: "invoice",
        number: inv.status === "draft" ? null : `INV-${inv.key}`,
        status: inv.status,
        contact: inv.contact,
        date: inv.date,
        due: inv.due,
        currency: inv.currency,
        lines: inv.lines,
        withholding: inv.withholdingCents,
        paid: inv.paidCents,
        deleted: inv.deleted,
      }),
    );
  }

  for (const c of biz.credits) {
    const inv = biz.invoices.find((i) => i.key === c.invoiceKey);
    const id = await newDocument(db, o, {
      kind: "credit_note",
      number: c.status === "draft" ? null : `CN-${c.key}`,
      status: c.status,
      contact: inv?.contact ?? 0,
      date: c.date,
      due: null,
      currency: inv?.currency ?? "EUR",
      lines: c.lines,
      withholding: 0,
      paid: 0,
    });
    const to = inv ? ids.get(inv.key) : undefined;
    if (to)
      await db.insert(documentLinks).values({
        orgId: o.orgId,
        fromDocumentId: id,
        toDocumentId: to,
        type: "credits",
        amount: money(totals(c.lines).gross),
      });
  }

  const purchases = [
    ...biz.bills.map((b) => ({ ...b, kind: "bill" as const })),
    ...biz.supplierCredits.map((s) => ({
      ...s,
      kind: "supplier_credit" as const,
      status: "booked" as const,
      currency: "EUR" as const,
      withholdingCents: 0,
    })),
  ];
  for (const p of purchases) {
    await newDocument(db, o, {
      kind: p.kind,
      number: null,
      status: p.status,
      contact: null,
      category: p.category,
      date: p.date,
      due: null,
      currency: p.currency,
      lines: p.lines,
      withholding: p.withholdingCents,
      paid: 0,
    });
  }
}

type NewDoc = {
  kind: "invoice" | "credit_note" | "bill" | "supplier_credit";
  number: string | null;
  status: string;
  contact: number | null;
  category?: 0 | 1 | null;
  date: string;
  due: string | null;
  currency: "EUR" | "USD";
  lines: Line[];
  withholding: number;
  paid: number;
  deleted?: boolean;
};

async function newDocument(
  db: TestDatabase,
  o: OrgIds,
  d: NewDoc,
): Promise<string> {
  const t = totals(d.lines);
  const sale = d.kind === "invoice" || d.kind === "credit_note";
  const [doc] = await db
    .insert(documents)
    .values({
      orgId: o.orgId,
      kind: d.kind,
      direction: sale ? "sale" : "purchase",
      typeCode: d.kind === "invoice" || d.kind === "bill" ? "380" : "381",
      origin: "manual",
      issuer: sale ? "opentab" : "external",
      status: d.status,
      ...numberColumns(d.number),
      contactId: d.contact === null ? null : o.contactIds[d.contact],
      categoryId: d.category == null ? null : o.categoryIds[d.category],
      counterpartyName: d.contact === null ? "S" : `C${d.contact}`,
      issueDate: d.date,
      dueDate: d.kind === "invoice" || d.kind === "bill" ? d.due : null,
      reason: d.kind === "credit_note" ? "return" : null,
      currencyCode: d.currency,
      exchangeRate: rateOf(d.currency),
      amountsMode: "recorded",
      lineNetTotal: money(t.net),
      taxExclusiveTotal: money(t.net),
      vatTotal: money(t.vat),
      taxInclusiveTotal: money(t.gross),
      withholdingTotal: money(d.withholding),
      payableTotal: money(t.gross - d.withholding),
      paidTotal: money(d.paid),
      deletedAt: d.deleted ? new Date() : null,
    })
    .returning();
  for (const [i, l] of d.lines.entries()) {
    const [line] = await db
      .insert(documentLines)
      .values({
        orgId: o.orgId,
        documentId: doc.id,
        position: i + 1,
        name: "L",
        quantity: "1",
        unitPrice: money(l.net),
        netAmount: money(l.net),
      })
      .returning();
    await db.insert(documentLineTaxes).values({
      orgId: o.orgId,
      documentId: doc.id,
      lineId: line.id,
      taxType: "vat",
      categoryCode: l.rate > 0 ? "S" : "Z",
      rate: l.rate.toFixed(4),
      baseAmount: money(l.net),
      amount: money(vatCents(l)),
    });
  }
  return doc.id;
}
