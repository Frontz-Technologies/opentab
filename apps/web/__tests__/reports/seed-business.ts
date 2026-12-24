import {
  contacts,
  creditNoteItems,
  creditNotes,
  CREDIT_NOTE_STATUS as CN,
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
  expenseCategories,
  expenseItems,
  expenses,
  INVOICE_STATUS as S,
  invoiceItems,
  invoices,
  organisations,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import { totals, vatCents, type Business, type Line } from "./business-gen";

export type Store = "old" | "new";
/** Which store takes a row: by kind and key. A credit follows its invoice. */
export type Place = (
  kind: "inv" | "credit" | "bill" | "sc",
  key: number,
) => Store;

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
    .values({
      name: tag,
      slug: `${tag}-${Math.random().toString(36).slice(2)}`,
      vatRegistered,
    })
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

/** Writes the rows `place` sends to each store: the same business, old tables or `document`. */
export async function seedBusiness(
  db: TestDatabase,
  o: OrgIds,
  biz: Business,
  store: "old" | "new" | Place,
): Promise<void> {
  const place: Place = typeof store === "function" ? store : () => store;
  const oldIds = new Map<number, string>();
  const newIds = new Map<number, string>();

  for (const inv of biz.invoices) {
    const t = totals(inv.lines);
    const name = `C${inv.contact}`;
    const contactId = o.contactIds[inv.contact];
    if (place("inv", inv.key) === "old") {
      if (inv.deleted) continue;
      const [row] = await db
        .insert(invoices)
        .values({
          orgId: o.orgId,
          contactId,
          contactName: name,
          invoiceNumber: `INV-${inv.key}`,
          issueDate: inv.date,
          dueDate: inv.due,
          status: { draft: S.DRAFT, issued: S.SENT, void: S.CANCELLED }[
            inv.status
          ],
          currencyCode: inv.currency,
          exchangeRate: rateOf(inv.currency),
          subtotal: money(t.net),
          taxAmount: money(t.vat),
          total: money(t.gross),
          amountPaid: money(inv.paidCents),
          balance: money(t.gross - inv.withholdingCents - inv.paidCents),
        })
        .returning();
      oldIds.set(inv.key, row.id);
      await db.insert(invoiceItems).values(
        inv.lines.map((l, i) => ({
          invoiceId: row.id,
          sortOrder: i,
          name: "L",
          quantity: "1",
          unitPrice: money(l.net),
          taxRate: l.rate.toFixed(2),
          taxAmount: money(vatCents(l)),
          lineTotal: money(l.net + vatCents(l)),
        })),
      );
    } else {
      const id = await newDocument(db, o, {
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
      });
      newIds.set(inv.key, id);
    }
  }

  for (const c of biz.credits) {
    const inv = biz.invoices.find((i) => i.key === c.invoiceKey);
    const currency = inv?.currency ?? "EUR";
    const t = totals(c.lines);
    const contact = inv?.contact ?? 0;
    const target = inv ? place("inv", inv.key) : place("credit", c.key);
    if (target === "old") {
      const [row] = await db
        .insert(creditNotes)
        .values({
          orgId: o.orgId,
          contactId: o.contactIds[contact],
          contactName: `C${contact}`,
          creditNoteNumber: `CN-${c.key}`,
          invoiceId: inv ? (oldIds.get(inv.key) ?? null) : null,
          status: { draft: CN.DRAFT, issued: CN.PUBLISHED, void: CN.CANCELLED }[
            c.status
          ],
          issueDate: c.date,
          currencyCode: currency,
          exchangeRate: rateOf(currency),
          subtotal: money(t.net),
          taxAmount: money(t.vat),
          total: money(t.gross),
          reason: "return",
        })
        .returning();
      await db.insert(creditNoteItems).values(
        c.lines.map((l, i) => ({
          creditNoteId: row.id,
          sortOrder: i,
          name: "L",
          quantity: "1",
          unitPrice: money(l.net),
          taxRate: l.rate.toFixed(2),
          taxAmount: money(vatCents(l)),
          lineTotal: money(l.net + vatCents(l)),
        })),
      );
    } else {
      const id = await newDocument(db, o, {
        kind: "credit_note",
        number: c.status === "draft" ? null : `CN-${c.key}`,
        status: c.status,
        contact,
        date: c.date,
        due: null,
        currency,
        lines: c.lines,
        withholding: 0,
        paid: 0,
      });
      const to = inv ? newIds.get(inv.key) : undefined;
      if (to)
        await db.insert(documentLinks).values({
          orgId: o.orgId,
          fromDocumentId: id,
          toDocumentId: to,
          type: "credits",
          amount: money(t.gross),
        });
    }
  }

  const purchases = [
    ...biz.bills.map((b) => ({ ...b, kind: "bill" as const, key: b.key })),
    ...biz.supplierCredits.map((s) => ({
      ...s,
      kind: "supplier_credit" as const,
      status: "booked" as const,
      currency: "EUR" as const,
      withholdingCents: 0,
    })),
  ];
  for (const p of purchases) {
    const sign = p.kind === "bill" ? 1 : -1;
    const t = totals(p.lines);
    if (place(p.kind === "bill" ? "bill" : "sc", p.key) === "old") {
      if (p.status === "void") continue;
      const [row] = await db
        .insert(expenses)
        .values({
          orgId: o.orgId,
          categoryId: p.category === null ? null : o.categoryIds[p.category],
          expenseNumber: `E-${p.kind}-${p.key}`,
          expenseDate: p.date,
          currencyCode: p.currency,
          exchangeRate: rateOf(p.currency),
          subtotal: money(sign * t.net),
          taxAmount: money(sign * t.vat),
          total: money(sign * t.gross),
          contactName: "S",
        })
        .returning();
      await db.insert(expenseItems).values(
        p.lines.map((l, i) => ({
          expenseId: row.id,
          sortOrder: i,
          name: "L",
          quantity: "1",
          unitPrice: money(sign * l.net),
          taxRate: l.rate.toFixed(2),
          taxAmount: money(sign * vatCents(l)),
          lineTotal: money(sign * (l.net + vatCents(l))),
        })),
      );
    } else {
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
      number: d.number,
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
