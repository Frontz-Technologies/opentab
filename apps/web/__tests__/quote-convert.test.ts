import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  documentLineTaxes,
  documentLines,
  documents,
  invoices,
  organisations,
  products,
  quoteItems,
  quotes,
  QUOTE_STATUS,
} from "@opentab/db/schema";
import { convertQuoteToSale } from "@/lib/invoicing/convert-quote";
import { asApp, createOrg } from "./books/writer-fixtures";

const { dbHolder, getSessionMock, kinds } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  getSessionMock: vi.fn(),
  kinds: { current: [] as string[] },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/documents/read-kinds", () => ({
  get DOCUMENT_READ_KINDS() {
    return kinds.current;
  },
}));

import { convertToInvoice } from "@/app/(app)/quotes/actions";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  orgA = await createOrg(db);
  orgB = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

/** 3 x 10.00 at 24% and 1 x 5.00 exempt: 30.00 + 7.20 + 5.00 = 42.20. */
async function acceptedQuote(
  orgId: string,
  status: number = QUOTE_STATUS.ACCEPTED,
) {
  const [contact] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Client" })
    .returning();
  const [quote] = await db
    .insert(quotes)
    .values({
      orgId,
      contactId: contact.id,
      quoteNumber: `Q-${Math.random()}`,
      status,
      issueDate: "2026-12-01",
      currencyCode: "EUR",
      contactName: "Client",
      notes: "Thanks",
    })
    .returning();
  const line = { quoteId: quote.id, taxAmount: "0", lineTotal: "0" };
  await db.insert(quoteItems).values([
    {
      ...line,
      sortOrder: 0,
      name: "Work",
      quantity: "3",
      unitPrice: "10.00",
      taxRate: "24",
    },
    {
      ...line,
      sortOrder: 1,
      name: "Fee",
      quantity: "1",
      unitPrice: "5.00",
      taxCategory: "exempt",
      taxRate: "0",
    },
  ]);
  return quote.id;
}
const convert = (orgId: string, quoteId: string) =>
  asApp(db, orgId, (tx) =>
    convertQuoteToSale(tx, { orgId, quoteId, issueDate: "2026-12-20" }),
  );
const docsOf = (orgId: string) =>
  db.select().from(documents).where(eq(documents.orgId, orgId));

describe("convertQuoteToSale", () => {
  it("makes one draft invoice with the quote's lines, and marks the quote", async () => {
    const id = await acceptedQuote(orgA);
    const made = await convert(orgA, id);
    expect(made.ok).toBe(true);
    const [doc] = (await docsOf(orgA)).filter(
      (d) => d.id === (made as { invoiceId: string }).invoiceId,
    );
    expect(doc).toMatchObject({
      kind: "invoice",
      status: "draft",
      payableTotal: "42.20",
      notes: "Thanks",
      issueDate: "2026-12-20",
    });
    const reasons = await db
      .select()
      .from(documentLineTaxes)
      .where(eq(documentLineTaxes.documentId, doc.id));
    expect(reasons.map((t) => t.categoryCode).sort()).toEqual(["E", "S"]);
    const [quote] = await db.select().from(quotes).where(eq(quotes.id, id));
    expect(quote).toMatchObject({
      status: QUOTE_STATUS.CONVERTED,
      invoiceId: doc.id,
    });
  });

  it("gives the first invoice on a second click", async () => {
    const id = await acceptedQuote(orgA);
    const first = await convert(orgA, id);
    const before = (await docsOf(orgA)).length;
    expect(await convert(orgA, id)).toEqual(first);
    expect((await docsOf(orgA)).length).toBe(before);
  });

  it("refuses a quote that is not accepted, and another organisation's quote", async () => {
    const draft = await acceptedQuote(orgA, QUOTE_STATUS.DRAFT);
    expect(await convert(orgA, draft)).toEqual({
      ok: false,
      error: "not_accepted",
    });
    const mine = await acceptedQuote(orgA);
    const before = (await docsOf(orgB)).length;
    expect(await convert(orgB, mine)).toEqual({
      ok: false,
      error: "not_found",
    });
    expect((await docsOf(orgB)).length).toBe(before);
  });
});

describe("the switch", () => {
  const session = (orgId: string) =>
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u@e", name: "U", locale: "en" },
      role: "owner",
      org: {
        id: orgId,
        name: "O",
        slug: "o",
        countryCode: "GR",
        defaultCurrency: "EUR",
      },
    });

  it("off: the old invoice table gets the invoice", async () => {
    kinds.current = [];
    session(orgA);
    const id = await acceptedQuote(orgA);
    const before = (await docsOf(orgA)).length;
    const r = await convertToInvoice(id);
    expect(r.success).toBe(true);
    expect(
      await db.select().from(invoices).where(eq(invoices.quoteId, id)),
    ).toHaveLength(1);
    expect((await docsOf(orgA)).length).toBe(before);
  });

  it("on: the document table gets it and the old one nothing", async () => {
    kinds.current = ["invoice"];
    session(orgA);
    const id = await acceptedQuote(orgA);
    const before = (await docsOf(orgA)).length;
    const r = await convertToInvoice(id);
    expect(r.success).toBe(true);
    expect(
      await db.select().from(invoices).where(eq(invoices.quoteId, id)),
    ).toHaveLength(0);
    expect((await docsOf(orgA)).length).toBe(before + 1);
  });
});

/** A quote with its own header values and lines; the default quote is above. */
async function quoteWith(
  orgId: string,
  header: Partial<typeof quotes.$inferInsert>,
  items: Partial<typeof quoteItems.$inferInsert>[],
) {
  const [contact] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Client" })
    .returning();
  const [quote] = await db
    .insert(quotes)
    .values({
      orgId,
      contactId: contact.id,
      quoteNumber: `Q-${Math.random()}`,
      status: QUOTE_STATUS.ACCEPTED,
      issueDate: "2026-12-01",
      currencyCode: "EUR",
      contactName: "Client",
      ...header,
    })
    .returning();
  await db.insert(quoteItems).values(
    items.map((item, i) => ({
      quoteId: quote.id,
      sortOrder: i,
      name: "Work",
      quantity: "1",
      unitPrice: "10.00",
      taxRate: "24",
      taxAmount: "0",
      lineTotal: "0",
      ...item,
    })),
  );
  return quote.id;
}
const docOf = async (id: string) => {
  const r = await convert(orgA, id);
  if (!r.ok) throw new Error(r.error);
  const [doc] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, r.invoiceId));
  return doc;
};

describe("what the invoice takes from the quote", () => {
  it("keeps the quote's own rate", async () => {
    const id = await quoteWith(
      orgA,
      { currencyCode: "USD", exchangeRate: "0.920000" },
      [{}],
    );
    expect(await docOf(id)).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
  });

  it("keeps tax included in the prices: 3 x 9.99 at 24% is 29.97", async () => {
    const id = await quoteWith(orgA, { usesInclusiveTax: true }, [
      { quantity: "3", unitPrice: "9.99" },
    ]);
    expect(await docOf(id)).toMatchObject({
      pricesIncludeTax: true,
      payableTotal: "29.97",
    });
  });

  it("converts a quote whose product was deleted: the id goes, name and price stay", async () => {
    const [kept] = await db
      .insert(products)
      .values({ orgId: orgA, name: "Kept", unitPrice: "10.00" })
      .returning();
    const id = await quoteWith(orgA, {}, [
      { productId: kept.id, name: "Kept" },
      {
        productId: "00000000-0000-4000-8000-000000000001",
        name: "Gone",
        unitPrice: "12.50",
      },
    ]);
    const doc = await docOf(id);
    const lines = await db
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, doc.id))
      .orderBy(documentLines.position);
    expect(lines.map((l) => [l.name, l.unitPrice, l.productId])).toEqual([
      ["Kept", "10.000000", kept.id],
      ["Gone", "12.500000", null],
    ]);
  });
});

describe("a refusal from the books reaches the page as a key", () => {
  const session = (orgId: string) =>
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u@e", name: "U", locale: "en" },
      role: "owner",
      org: {
        id: orgId,
        name: "O",
        slug: "o",
        countryCode: "GR",
        defaultCurrency: "EUR",
      },
    });

  it("another organisation's quote is not found, and nothing is made", async () => {
    kinds.current = ["invoice"];
    const id = await quoteWith(orgA, {}, [{}]);
    session(orgB);
    const before = (await docsOf(orgB)).length;
    expect(await convertToInvoice(id)).toEqual({
      success: false,
      error: "Quote not found",
    });
    expect((await docsOf(orgB)).length).toBe(before);
    const [quote] = await db.select().from(quotes).where(eq(quotes.id, id));
    expect(quote.status).toBe(QUOTE_STATUS.ACCEPTED);
  });

  it("quantity 0: the line number comes back, the quote stays accepted", async () => {
    kinds.current = ["invoice"];
    const id = await quoteWith(orgA, {}, [{}, { quantity: "0" }]);
    session(orgA);
    expect(await convertToInvoice(id)).toMatchObject({
      success: false,
      messageKey: "quantity_not_positive",
      line: 2,
    });
    const [quote] = await db.select().from(quotes).where(eq(quotes.id, id));
    expect(quote).toMatchObject({
      status: QUOTE_STATUS.ACCEPTED,
      invoiceId: null,
    });
  });

  it("a rate that no longer fits the organisation's currency", async () => {
    kinds.current = ["invoice"];
    const org = await createOrg(db);
    const id = await quoteWith(
      org,
      { currencyCode: "USD", exchangeRate: "0.920000" },
      [{}],
    );
    await db
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, org));
    session(org);
    expect(await convertToInvoice(id)).toMatchObject({
      success: false,
      messageKey: "exchange_rate_invalid",
    });
  });
});
