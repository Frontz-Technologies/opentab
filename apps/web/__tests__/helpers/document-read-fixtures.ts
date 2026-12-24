import fc from "fast-check";
import {
  contacts,
  creditNotes,
  CREDIT_NOTE_STATUS,
  documents,
  expenses,
  invoices,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import type { TestDatabase as TestDb } from "@opentab/db/test-utils";

/** One business thing, written once to the old tables and once to `document` with the same id. */
export type Biz = {
  id: string;
  type: "invoice" | "bill" | "supplier_credit" | "credit_note";
  state: "live" | "draft" | "void" | "deleted";
  date: string;
  number: string;
  name: string;
  taxId: string;
  cents: number;
  currency: "EUR" | "USD" | "GBP";
  origin: "manual" | "import" | "integration" | "mailbox";
};

// Few dates on purpose: most rows tie, so only the tie-break orders them.
const DATES = ["2026-03-01", "2026-03-05", "2026-03-12", "2026-03-28"] as const;
const NAMES = [
  "Ελληνικά Έργα",
  "ΑΛΦΑ Ε.Π.Ε.",
  "Smith & Co",
  "Μήκος & Υιός ΟΕ",
] as const;

export function normalise(b: Biz): Biz {
  let { state, origin } = b;
  if (b.type !== "invoice") {
    if (state === "draft") state = "live";
    else if (state === "deleted") state = "void";
  }
  if (
    (b.type === "invoice" || b.type === "credit_note") &&
    origin !== "manual" &&
    origin !== "integration"
  ) {
    origin = "manual";
  }
  return { ...b, state, origin };
}

export const bizArb: fc.Arbitrary<Biz> = fc
  .record({
    id: fc.uuid(),
    type: fc.constantFrom(
      "invoice",
      "bill",
      "supplier_credit",
      "credit_note",
    ) as fc.Arbitrary<Biz["type"]>,
    state: fc.constantFrom("live", "draft", "void", "deleted") as fc.Arbitrary<
      Biz["state"]
    >,
    date: fc.constantFrom(...DATES),
    number: fc.constant("N"),
    name: fc.constantFrom(...NAMES),
    taxId: fc.integer({ min: 100000000, max: 999999999 }).map(String),
    cents: fc.integer({ min: 1, max: 10000000 }),
    currency: fc.constantFrom("EUR", "USD", "GBP") as fc.Arbitrary<
      Biz["currency"]
    >,
    origin: fc.constantFrom(
      "manual",
      "import",
      "integration",
      "mailbox",
    ) as fc.Arbitrary<Biz["origin"]>,
  })
  .map(normalise);

const amountOf = (b: Biz) => (b.cents / 100).toFixed(2);

async function contactOf(db: TestDb, orgId: string): Promise<string> {
  const [c] = await db
    .insert(contacts)
    .values({ orgId, displayName: "C" })
    .returning();
  return c.id;
}

export async function seedOld(
  db: TestDb,
  orgId: string,
  bs: Biz[],
): Promise<void> {
  const contactId = await contactOf(db, orgId);
  for (const b of bs) {
    const amount = amountOf(b);
    if (b.type === "invoice") {
      if (b.state === "deleted") continue;
      await db.insert(invoices).values({
        orgId,
        id: b.id,
        contactId,
        status:
          b.state === "live"
            ? INVOICE_STATUS.SENT
            : b.state === "draft"
              ? INVOICE_STATUS.DRAFT
              : INVOICE_STATUS.CANCELLED,
        invoiceNumber: b.number,
        issueDate: b.date,
        contactName: b.name,
        contactVatNumber: b.taxId,
        total: amount,
        taxAmount: "0.00",
        currencyCode: b.currency,
        origin: b.origin === "integration" ? "external" : "opentab",
      });
    } else if (b.type === "credit_note") {
      if (b.state !== "live") continue;
      await db.insert(creditNotes).values({
        orgId,
        id: b.id,
        contactId,
        status: CREDIT_NOTE_STATUS.SENT,
        creditNoteNumber: b.number,
        issueDate: b.date,
        contactName: b.name,
        contactVatNumber: b.taxId,
        reason: "correction",
        total: amount,
        taxAmount: "0.00",
        currencyCode: b.currency,
      });
    } else {
      if (b.state === "void") continue;
      const total = b.type === "supplier_credit" ? `-${amount}` : amount;
      await db.insert(expenses).values({
        orgId,
        id: b.id,
        expenseNumber: `E-${b.id}`,
        supplierInvoiceNumber: b.number,
        expenseDate: b.date,
        contactName: b.name,
        contactVatNumber: b.taxId,
        total,
        subtotal: total,
        taxAmount: "0.00",
        currencyCode: b.currency,
        source: b.origin === "integration" ? "mydata" : b.origin,
      });
    }
  }
}

export async function seedNew(
  db: TestDb,
  orgId: string,
  bs: Biz[],
): Promise<void> {
  const contactId = await contactOf(db, orgId);
  for (const b of bs) {
    const amount = amountOf(b);
    const common = {
      orgId,
      id: b.id,
      currencyCode: b.currency,
      exchangeRate: "1",
      amountsMode: "computed",
      issueDate: b.date,
      counterpartyName: b.name,
      counterpartyTaxId: b.taxId,
      lineNetTotal: amount,
      taxExclusiveTotal: amount,
      taxInclusiveTotal: amount,
      payableTotal: amount,
    };
    if (b.type === "invoice") {
      const external = b.origin === "integration";
      const status =
        b.state === "live" ? "issued" : b.state === "void" ? "void" : "draft";
      await db.insert(documents).values({
        ...common,
        kind: "invoice",
        direction: "sale",
        typeCode: "380",
        status,
        deletedAt: b.state === "deleted" ? new Date() : null,
        issuer: external ? "external" : "opentab",
        contactId: external ? null : contactId,
        number: b.number,
        origin: b.origin,
        integration: external ? "mydata" : null,
      });
    } else if (b.type === "credit_note") {
      await db.insert(documents).values({
        ...common,
        kind: "credit_note",
        direction: "sale",
        typeCode: "381",
        status: b.state === "void" ? "void" : "issued",
        issuer: "opentab",
        contactId,
        reason: "correction",
        number: b.number,
        origin: "manual",
      });
    } else {
      await db.insert(documents).values({
        ...common,
        kind: b.type,
        direction: "purchase",
        typeCode: b.type === "bill" ? "380" : "381",
        status: b.state === "void" ? "void" : "booked",
        issuer: "external",
        number: b.number,
        origin: b.origin,
        integration: b.origin === "integration" ? "mydata" : null,
      });
    }
  }
}
