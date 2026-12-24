import fc from "fast-check";
import { eq } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documentFlags,
  documentLines,
  documentLineTaxes,
  expenseAttachments,
  expenseCategories,
  expenseItems,
  files,
  inboundDocuments,
  invoiceAttachments,
  organisations,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_STATUS,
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
  x: Extra;
};

/** What hangs off a row: lines and their VAT, files, source records, a no-VAT confirmation. */
export type Extra = {
  category: boolean;
  lines: "none" | "zero" | "vat";
  file: "none" | "manual" | "source";
  inbound: "none" | "zero" | "vat" | "mailbox" | "ignored";
  confirmed: boolean;
  country: null | "GR" | "DE";
};

// Few dates on purpose: most rows tie, so only the tie-break orders them.
const DATES = ["2026-03-01", "2026-03-05", "2026-03-12", "2026-03-28"] as const;
const NAMES = [
  "Ελληνικά Έργα",
  "ΑΛΦΑ Ε.Π.Ε.",
  "Smith & Co",
  "Μήκος & Υιός ΟΕ",
] as const;

function normalise(b: Biz): Biz {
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
    x: fc.record({
      category: fc.boolean(),
      lines: fc.constantFrom("none", "zero", "vat", "zero", "zero"),
      file: fc.constantFrom("none", "manual", "source"),
      inbound: fc.constantFrom("none", "zero", "vat", "mailbox", "ignored"),
      confirmed: fc.boolean(),
      country: fc.constantFrom(null, "GR", "DE"),
    }) as fc.Arbitrary<Extra>,
  })
  .map(normalise);

const amountOf = (b: Biz) => (b.cents / 100).toFixed(2);

type Ctx = {
  contactId: string;
  contactByCountry: Record<string, string>;
  categoryId: string;
};

async function context(db: TestDb, orgId: string): Promise<Ctx> {
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, orgId));
  const [c] = await db
    .insert(contacts)
    .values({ orgId, displayName: "C" })
    .returning();
  const byCountry: Record<string, string> = { none: c.id };
  for (const code of ["GR", "DE"]) {
    const [r] = await db
      .insert(contacts)
      .values({ orgId, displayName: code, countryCode: code })
      .returning();
    byCountry[code] = r.id;
  }
  const [cat] = await db
    .insert(expenseCategories)
    .values({ orgId, groupCode: "other", code: "x", name: "X" })
    .returning();
  return { contactId: c.id, contactByCountry: byCountry, categoryId: cat.id };
}

let counter = 0;
const next = () => (counter += 1);

/** A record from a source, linked to the business through `link`. */
async function inbound(
  db: TestDb,
  orgId: string,
  b: Biz,
  link: Partial<typeof inboundDocuments.$inferInsert>,
  kind: "zero" | "vat" | "mailbox" | "ignored" | "file",
): Promise<string> {
  const n = next();
  const [row] = await db
    .insert(inboundDocuments)
    .values({
      orgId,
      direction: "purchase",
      countryCode: "GR",
      kind: "invoice",
      externalRef: `R-${n}`,
      amount: "10.00",
      issueDate: b.date,
      source:
        kind === "mailbox" || kind === "file" ? "mailbox" : "mydata_received",
      bookedVat: kind === "zero" ? "0.00" : "2.40",
      status:
        kind === "ignored"
          ? INBOUND_DOCUMENT_STATUS.IGNORED
          : INBOUND_DOCUMENT_STATUS.MATCHED,
      ...link,
    })
    .returning();
  return row.id;
}

const fileFields = (n: number) => ({
  fileName: `f${n}.pdf`,
  mimeType: "application/pdf",
});

/** Rows around an old expense or invoice, which `ids` names. */
async function oldExtras(
  db: TestDb,
  orgId: string,
  b: Biz,
  link: { matchedExpenseId: string } | { matchedInvoiceId: string },
): Promise<void> {
  const { x } = b;
  const purchase = "matchedExpenseId" in link;
  if (x.inbound !== "none") await inbound(db, orgId, b, link, x.inbound);
  if (x.file !== "none") {
    const n = next();
    const source =
      x.file === "source" ? await inbound(db, orgId, b, link, "file") : null;
    const row = {
      ...fileFields(n),
      filePath: `p/${n}`,
      fileSize: 1,
      fileHash: String(n).padStart(64, "0"),
      inboundDocumentId: source,
    };
    if (purchase) {
      await db
        .insert(expenseAttachments)
        .values({ ...row, expenseId: link.matchedExpenseId });
    } else {
      await db.insert(invoiceAttachments).values({
        ...row,
        invoiceId: (link as { matchedInvoiceId: string }).matchedInvoiceId,
      });
    }
  }
  if (!purchase) return;
  if (x.lines !== "none") {
    await db.insert(expenseItems).values({
      expenseId: link.matchedExpenseId,
      name: "L",
      unitPrice: "10.00",
      taxRate: x.lines === "vat" ? "24.00" : "0.00",
      taxAmount: x.lines === "vat" ? "2.40" : "0.00",
      lineTotal: "10.00",
    });
  }
  if (x.confirmed) {
    await db.insert(documentFlags).values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
      expenseId: link.matchedExpenseId,
    });
  }
}

export async function seedOld(
  db: TestDb,
  orgId: string,
  bs: Biz[],
): Promise<void> {
  const ctx = await context(db, orgId);
  for (const b of bs) {
    const amount = amountOf(b);
    if (b.type === "invoice") {
      if (b.state === "deleted") continue;
      await db.insert(invoices).values({
        orgId,
        id: b.id,
        contactId: ctx.contactId,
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
      await oldExtras(db, orgId, b, { matchedInvoiceId: b.id });
    } else if (b.type === "credit_note") {
      if (b.state !== "live") continue;
      await db.insert(creditNotes).values({
        orgId,
        id: b.id,
        contactId: ctx.contactId,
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
        contactId: ctx.contactByCountry[b.x.country ?? "none"],
        categoryId: b.x.category ? ctx.categoryId : null,
        total,
        subtotal: total,
        taxAmount: "0.00",
        currencyCode: b.currency,
        source: b.origin === "integration" ? "mydata" : b.origin,
      });
      await oldExtras(db, orgId, b, { matchedExpenseId: b.id });
    }
  }
}

/** The same extras on a `document` row. */
async function newExtras(db: TestDb, orgId: string, b: Biz): Promise<void> {
  const { x } = b;
  const link = { documentId: b.id };
  if (x.inbound !== "none") await inbound(db, orgId, b, link, x.inbound);
  if (x.file !== "none") {
    const n = next();
    if (x.file === "source") await inbound(db, orgId, b, link, "file");
    const [file] = await db
      .insert(files)
      .values({
        orgId,
        storageKey: `k/${n}`,
        sha256: String(n).padStart(64, "0"),
        mimeType: "application/pdf",
        size: 1,
        originalName: `f${n}.pdf`,
      })
      .returning();
    await db.insert(documentAttachments).values({
      orgId,
      documentId: b.id,
      fileId: file.id,
      provenance: x.file === "source" ? "fetched" : "manual",
    });
  }
  if (b.type === "invoice") return;
  if (x.lines !== "none") {
    const [line] = await db
      .insert(documentLines)
      .values({
        orgId,
        documentId: b.id,
        position: 1,
        name: "L",
        quantity: "1",
        unitPrice: "10",
        netAmount: "10.00",
      })
      .returning();
    const vat = x.lines === "vat";
    await db.insert(documentLineTaxes).values({
      orgId,
      documentId: b.id,
      lineId: line.id,
      taxType: "vat",
      categoryCode: vat ? "S" : "Z",
      rate: vat ? "24.0000" : "0.0000",
      baseAmount: "10.00",
      amount: vat ? "2.40" : "0.00",
    });
  }
  if (x.confirmed) {
    await db.insert(documentFlags).values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
      documentId: b.id,
    });
  }
}

export async function seedNew(
  db: TestDb,
  orgId: string,
  bs: Biz[],
): Promise<void> {
  const ctx = await context(db, orgId);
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
        contactId: external ? null : ctx.contactId,
        number: b.number,
        origin: b.origin,
        integration: external ? "mydata" : null,
      });
      if (b.state !== "deleted") await newExtras(db, orgId, b);
    } else if (b.type === "credit_note") {
      await db.insert(documents).values({
        ...common,
        kind: "credit_note",
        direction: "sale",
        typeCode: "381",
        status: b.state === "void" ? "void" : "issued",
        issuer: "opentab",
        contactId: ctx.contactId,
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
        counterpartyCountry: b.x.country,
        categoryId: b.x.category ? ctx.categoryId : null,
        origin: b.origin,
        integration: b.origin === "integration" ? "mydata" : null,
      });
      if (b.state !== "void") await newExtras(db, orgId, b);
    }
  }
}
