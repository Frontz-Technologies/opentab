import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { insertContact } from "./helpers/contact-tax";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationSubmissions,
  documentFlags,
  inboundDocuments,
  invoiceItems,
  invoiceSequences,
  invoices,
  organisations,
} from "@opentab/db/schema";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { ingestSourceRecord } = await import("../lib/documents");
const { toSourceRecord } = await import(`${base}/mapper`);
const { buildExternalInvoice } = await import(`${base}/issued-builder`);
const { payloadAsInvoice } = await import(`${base}/received-builder`);

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const issued = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { counterpartVat: "987654321", ...spec });

/** The same call the sync makes for an issued income document. */
function ingest(org: string, doc: ReturnType<typeof invoice>) {
  return ingestSourceRecord(org, toSourceRecord(doc, "transmitted"), {
    buildInvoice: (row) =>
      buildExternalInvoice(org, row, payloadAsInvoice(row.rawPayloadJson)),
  });
}

const invoiceRows = (org = orgId) =>
  db().select().from(invoices).where(eq(invoices.orgId, org));
const itemRows = async (invoiceId: string) =>
  (
    await db()
      .select()
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, invoiceId))
  ).sort((a, b) => a.sortOrder - b.sortOrder);
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

async function seedInvoice(
  org: string,
  values: Partial<typeof invoices.$inferInsert> = {},
) {
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId: org, displayName: "Local client" })
    .returning();
  const [row] = await db()
    .insert(invoices)
    .values({
      orgId: org,
      contactId: contact.id,
      contactName: "Local client",
      issueDate: "2026-03-10",
      ...values,
    })
    .returning();
  return row;
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `issued-${++slug}`);
});

describe("external invoice amounts", () => {
  it("keeps net, VAT per rate and total to the cent, and the AADE VAT as sent", async () => {
    // Worked by hand. Category 1 (24%): 100.00 + 33.33 net, VAT 24.00 + 8.00
    // (AADE rounded 7.9992 up; it is not recomputed). Category 2 (13%): 50.00,
    // VAT 6.50. Category 7 (0%): 20.00. Net 203.33, VAT 38.50, total 241.83.
    const doc = issued(1, {
      lines: [
        { net: "100.00", vat: "24.00", cat: "1" },
        { net: "50.00", vat: "6.50", cat: "2" },
        { net: "33.33", vat: "8.00", cat: "1" },
        { net: "20.00", vat: "0.00", cat: "7" },
      ],
    });
    const outcome = await ingest(orgId, doc);
    expect(outcome.kind).toBe("created_invoice");

    const [inv] = await invoiceRows();
    expect(inv).toMatchObject({
      origin: "external",
      status: 2,
      subtotal: "203.33",
      taxAmount: "38.50",
      total: "241.83",
      amountPaid: "0.00",
      balance: "241.83",
      currencyCode: "EUR",
      exchangeRate: "1.000000",
      issueDate: doc.invoiceHeader.issueDate,
    });
    const items = await itemRows(inv.id);
    expect(
      items.map((i) => [i.unitPrice, i.taxRate, i.taxAmount, i.lineTotal]),
    ).toEqual([
      ["133.33", "24.00", "32.00", "165.33"],
      ["50.00", "13.00", "6.50", "56.50"],
      ["20.00", "0.00", "0.00", "20.00"],
    ]);
  });

  it("counts withholding as paid; fees and stamp duty add no line and no total", async () => {
    // Net 1000.00, VAT 240.00, fees 5.00, stamp duty 1.50, withheld 200.00.
    // The invoice is net + VAT; the rest goes to the notes.
    const doc = issued(2, {
      lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
      gross: "1046.50",
      summary: {
        totalWithheldAmount: "200.00",
        totalFeesAmount: "5.00",
        totalStampDutyAmount: "1.50",
      },
    });
    await ingest(orgId, doc);
    const [inv] = await invoiceRows();
    expect(inv).toMatchObject({
      subtotal: "1000.00",
      taxAmount: "240.00",
      total: "1240.00",
      amountPaid: "200.00",
      balance: "1040.00",
    });
    const items = await itemRows(inv.id);
    expect(items.map((i) => [i.unitPrice, i.taxRate, i.lineTotal])).toEqual([
      ["1000.00", "24.00", "1240.00"],
    ]);
    expect(items.map((i) => i.description ?? "")).not.toContain(
      "Fees, stamp duty and other charges",
    );
    expect(inv.internalNotes).toContain("fees 5.00");
    expect(inv.internalNotes).toContain("stamp duty 1.50");
    expect(inv.internalNotes).toContain("withheld 200.00");
  });

  it("keeps the extras in the notes when the gross does not follow the formula", async () => {
    const doc = issued(3, {
      lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
      gross: "130.00",
      summary: { totalFeesAmount: "1.00" },
    });
    await ingest(orgId, doc);
    const [inv] = await invoiceRows();
    expect(inv).toMatchObject({ total: "124.00", balance: "124.00" });
    expect(inv.internalNotes).toContain("fees 1.00");
    expect(await itemRows(inv.id)).toHaveLength(1);
  });

  it("refuses a document whose lines do not add up to its own totals", async () => {
    const doc = issued(4, { net: "99.00" });
    await expect(ingest(orgId, doc)).rejects.toThrow("totals_mismatch");
    expect(await invoiceRows()).toHaveLength(0);
  });

  it("keeps the code of a VAT category without a rate in the item text", async () => {
    await ingest(
      orgId,
      issued(5, { lines: [{ net: "10.00", vat: "0.00", cat: "8" }] }),
    );
    const [inv] = await invoiceRows();
    const [item] = await itemRows(inv.id);
    expect(item.taxRate).toBe("0.00");
    expect(item.description).toBe("VAT category 8");
  });
});

describe("external invoice is read only", () => {
  it("keeps the number AADE reports and never takes one from the app's sequence", async () => {
    await db().insert(invoiceSequences).values({
      orgId,
      type: "invoice",
      prefix: "INV-",
      nextNumber: 7,
      digitCount: 4,
      includeYear: false,
    });
    await ingest(orgId, issued(6, { series: "ΤΠΥ", aa: "0012" }));
    const [inv] = await invoiceRows();
    expect(inv.invoiceNumber).toBe("ΤΠΥ 0012");
    expect(inv.origin).toBe("external");
    const [seq] = await db()
      .select()
      .from(invoiceSequences)
      .where(eq(invoiceSequences.orgId, orgId));
    expect(seq.nextNumber).toBe(7);
  });

  it("sets sent date and due date 30 days after the issue date, and no submission exists", async () => {
    await ingest(orgId, issued(7, { date: "2026-01-20" }));
    const [inv] = await invoiceRows();
    expect(inv.dueDate).toBe("2026-02-19");
    expect(inv.sentAt?.toISOString()).toBe("2026-01-20T00:00:00.000Z");
    expect(
      await db()
        .select()
        .from(countryIntegrationSubmissions)
        .where(eq(countryIntegrationSubmissions.orgId, orgId)),
    ).toHaveLength(0);
  });

  it("imports as unpaid, except a retail receipt and a cash or card sale", async () => {
    await ingest(orgId, issued(8)); // 1.1 sales invoice, no payment info
    await ingest(orgId, issued(9, { paymentTypes: ["1"] })); // bank transfer
    await ingest(orgId, issued(10, { type: "11.1", counterpartVat: null }));
    await ingest(orgId, issued(11, { paymentTypes: ["3"] })); // cash
    await ingest(orgId, issued(12, { paymentTypes: ["7", "3"] })); // card + cash
    const byNumber = Object.fromEntries(
      (await invoiceRows()).map((i) => [i.invoiceNumber, i]),
    );
    expect(byNumber["A 0008"]).toMatchObject({ status: 2, balance: "124.00" });
    expect(byNumber["A 0009"]).toMatchObject({ status: 2, balance: "124.00" });
    expect(byNumber["A 0010"]).toMatchObject({ status: 4, balance: "0.00" });
    expect(byNumber["A 0011"]).toMatchObject({
      status: 4,
      amountPaid: "124.00",
      balance: "0.00",
    });
    expect(byNumber["A 0012"]).toMatchObject({ status: 4 });
  });

  it("imports a document that is already cancelled as CANCELLED", async () => {
    await ingest(orgId, issued(13, { cancelledByMark: mark(99) }));
    const [inv] = await invoiceRows();
    expect(inv.status).toBe(5);
  });

  it("refuses an organisation whose currency is not euro, and creates nothing", async () => {
    await db()
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, orgId));
    await expect(ingest(orgId, issued(14))).rejects.toThrow(
      "org_currency_not_eur",
    );
    expect(await invoiceRows()).toHaveLength(0);
  });

  it("keeps a document in another currency unmatched: no invoice, source row visible", async () => {
    const out = await ingest(orgId, issued(15, { currency: "USD" }));
    expect(out.kind).toBe("unmatched");
    expect(await invoiceRows()).toHaveLength(0);
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    expect(row).toMatchObject({ status: 1, matchedInvoiceId: null });
  });
});

describe("issued document repeats", () => {
  it("a second ingest of the same MARK makes no second invoice", async () => {
    const doc = issued(20);
    expect((await ingest(orgId, doc)).kind).toBe("created_invoice");
    expect((await ingest(orgId, doc)).kind).toBe("duplicate");
    expect(await invoiceRows()).toHaveLength(1);
  });

  it("building the same row twice returns the same invoice with one set of items", async () => {
    const doc = issued(21);
    await ingest(orgId, doc);
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    const again = await buildExternalInvoice(
      orgId,
      row,
      payloadAsInvoice(row.rawPayloadJson),
    );
    const [inv] = await invoiceRows();
    expect(again.invoiceId).toBe(inv.id);
    expect(await invoiceRows()).toHaveLength(1);
    expect(await itemRows(inv.id)).toHaveLength(1);
  });

  it("links to an invoice OpenTab sent, by MARK, and creates no second one", async () => {
    const mine = await seedInvoice(orgId, {
      status: 2,
      invoiceNumber: "INV-0001",
      total: "124.00",
    });
    await db()
      .insert(countryIntegrationSubmissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        invoiceId: mine.id,
        externalId: mark(22),
      });
    const outcome = await ingest(orgId, issued(22));
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: mine.id });
    expect(await invoiceRows()).toHaveLength(1);
  });
});

describe("a number clash", () => {
  it("a number taken meanwhile stops the build and leaves nothing half made", async () => {
    // The matcher found nothing, then another invoice took the number.
    await ingest(orgId, issued(38, { aa: "0038" }));
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    const clash = {
      ...row,
      id: row.id,
      externalRef: mark(39),
    };
    await expect(
      buildExternalInvoice(
        orgId,
        clash,
        payloadAsInvoice({
          ...(row.rawPayloadJson as object),
          mark: mark(39),
        }),
      ),
    ).rejects.toThrow("number_conflict");
    expect(await invoiceRows()).toHaveLength(1);
  });
});

describe("client contact", () => {
  const clientRows = (org = orgId) =>
    selectContactsWithVat(db(), "GR")
      .where(eq(contacts.orgId, org))
      .then((rows) => rows.map(withVatNumber));

  it("reuses the contact with the same VAT number, whatever the prefix, and changes nothing in it", async () => {
    const mine = await insertContact(
      db(),
      {
        orgId,
        displayName: "Typed by me",
        countryCode: "GR",
        email: "me@example.com",
      },
      { vatNumber: "EL 987654321" },
    );
    await ingest(orgId, issued(40, { counterpartName: "Name At AADE" }));
    const all = await clientRows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      id: mine.id,
      displayName: "Typed by me",
      email: "me@example.com",
      vatNumber: "987654321",
    });
    const [inv] = await invoiceRows();
    expect(inv.contactId).toBe(mine.id);
  });

  it("creates the client once, and a second invoice for it reuses it", async () => {
    await ingest(orgId, issued(41, { counterpartName: "New Client SA" }));
    await ingest(orgId, issued(42, { counterpartName: "New Client SA" }));
    const all = await clientRows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      type: "client",
      displayName: "New Client SA",
      vatNumber: "987654321",
      countryCode: "GR",
    });
    expect(new Set((await invoiceRows()).map((i) => i.contactId)).size).toBe(1);
  });

  it("the tax ID text on the invoice has the country's prefix abroad, none in Greece", async () => {
    await ingest(
      orgId,
      issued(43, {
        counterpartName: "Berlin GmbH",
        counterpartVat: "811111111",
        counterpartCountry: "DE",
      }),
    );
    await ingest(orgId, issued(44, { counterpartName: "Athens SA" }));
    const byNumber = Object.fromEntries(
      (await invoiceRows()).map((i) => [i.contactName, i.contactVatNumber]),
    );
    expect(byNumber).toMatchObject({
      "Berlin GmbH": "DE811111111",
      "Athens SA": "987654321",
    });
  });

  it("never uses a contact of another organisation", async () => {
    const other = await seedOrg(db(), `issued-contacts-${slug}`);
    await insertContact(
      db(),
      { orgId: other, displayName: "Theirs" },
      { vatNumber: "987654321" },
    );
    await ingest(orgId, issued(43));
    const mine = await clientRows();
    expect(mine).toHaveLength(1);
    expect(mine[0].displayName).not.toBe("Theirs");
    expect(await clientRows(other)).toHaveLength(1);
  });

  it("does not match the same digits in another country", async () => {
    await insertContact(
      db(),
      { orgId, displayName: "German client", countryCode: "DE" },
      { vatNumber: "987654321" },
    );
    await ingest(orgId, issued(44, { counterpartCountry: "GR" }));
    expect(await clientRows()).toHaveLength(2);
  });

  it("keeps the tax ID text bare for a Greek client and prefixed for a foreign one", async () => {
    const other = await seedOrg(db(), `issued-other-${++slug}`);
    await ingest(orgId, issued(45, { counterpartCountry: "GR" }));
    await ingest(
      orgId,
      issued(46, { counterpartVat: "811111111", counterpartCountry: "DE" }),
    );
    // Another organisation's invoices are not read.
    await ingest(other, issued(47, { counterpartCountry: "GR" }));
    const texts = (await invoiceRows()).map((i) => i.contactVatNumber).sort();
    expect(texts).toEqual(["987654321", "DE811111111"].sort());
    expect(await invoiceRows(other)).toHaveLength(1);
  });

  it("uses one placeholder contact for retail receipts, named without any client data", async () => {
    await db()
      .insert(contacts)
      .values({ orgId, displayName: "Retail customers" });
    await ingest(orgId, issued(45, { type: "11.1", counterpartVat: null }));
    await ingest(orgId, issued(46, { type: "11.1", counterpartVat: null }));
    const placeholders = (await clientRows()).filter(
      (c) => c.importIdempotencyKey !== null,
    );
    expect(placeholders).toHaveLength(1);
    const ids = new Set((await invoiceRows()).map((i) => i.contactId));
    expect([...ids]).toEqual([placeholders[0].id]);
  });

  it("falls back to the VAT number as the name when AADE sends none", async () => {
    const doc = issued(47);
    delete (doc.counterpart as { name?: string }).name;
    await ingest(orgId, doc);
    const [inv] = await invoiceRows();
    const [contact] = await db()
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, inv.contactId), eq(contacts.orgId, orgId)));
    expect(contact.displayName).toBe("VAT 987654321");
  });
});
