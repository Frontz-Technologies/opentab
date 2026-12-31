import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentLines,
  documentLineTaxes,
  documentLinks,
  documents,
  products,
} from "@opentab/db/schema";
import {
  applyTransition,
  contentOf,
  convertQuote,
  createDocument,
  DocumentNotFoundError,
  InvalidTransitionError,
  ReplayedDocumentError,
  restoreDocument,
  softDeleteDocument,
} from "@/lib/books";
import { asApp, createContact, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  contact = await createContact(db, org);
});
afterAll(async () => {
  await teardown();
});

type QuoteLine = Parameters<typeof contentOf>[1][number];

const stdLine: QuoteLine = {
  name: "Work",
  quantity: "1",
  unitPrice: "100.00",
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
};

async function makeQuote(
  over: {
    currencyCode?: string;
    exchangeRate?: string;
    line?: QuoteLine;
  } = {},
) {
  const { id } = await asApp(db, org, (tx) =>
    createDocument(tx, {
      orgId: org,
      kind: "quote",
      origin: "manual",
      contactId: contact,
      issueDate: "2026-02-10",
      validUntil: "2026-12-31",
      currencyCode: over.currencyCode ?? "EUR",
      exchangeRate: over.exchangeRate ?? "1",
      content: contentOf("computed", [over.line ?? stdLine]),
    }),
  );
  return id;
}

const advance = (id: string) =>
  asApp(db, org, async (tx) => {
    await applyTransition(tx, { orgId: org, documentId: id, action: "send" });
    await applyTransition(tx, { orgId: org, documentId: id, action: "accept" });
  });

const convert = (id: string) =>
  asApp(db, org, (tx) =>
    convertQuote(tx, { orgId: org, documentId: id, issueDate: "2026-02-11" }),
  );

const total = () =>
  db
    .select()
    .from(documents)
    .then((rows) => rows.length);

describe("convertQuote", () => {
  it("makes a draft invoice with the quote's totals and exchange rate", async () => {
    const q = await makeQuote({ currencyCode: "USD", exchangeRate: "0.92" });
    await advance(q);
    const made = await convert(q);
    expect(made.created).toBe(true);
    const [inv] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, made.invoiceId));
    expect(inv.payableTotal).toBe("124.00");
    expect(Number(inv.exchangeRate)).toBe(0.92);
  });

  it("copies the lines, every total, the price basis, notes and terms", async () => {
    const vat = (categoryCode: "S" | "Z", rate: string) => [
      { taxType: "vat" as const, categoryCode, rate },
    ];
    const { id: q } = await asApp(db, org, (tx) =>
      createDocument(tx, {
        orgId: org,
        kind: "quote",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-02-10",
        validUntil: "2026-12-31",
        currencyCode: "EUR",
        pricesIncludeTax: true,
        notes: "Delivery in March",
        terms: "Half in advance",
        content: contentOf("computed", [
          {
            name: "Hours",
            quantity: "3",
            unitPrice: "9.99",
            taxes: vat("S", "24"),
          },
          {
            name: "Book",
            quantity: "1",
            unitPrice: "11.30",
            taxes: vat("S", "13"),
          },
          {
            name: "Fee",
            quantity: "1",
            unitPrice: "5.00",
            taxes: [
              {
                taxType: "vat",
                categoryCode: "E",
                rate: "0",
                exemptionReasonCode: "VATEX-EU-132-1I",
                exemptionReasonText: "Teaching",
              },
            ],
          },
        ]),
      }),
    );
    await advance(q);
    const { invoiceId } = await convert(q);
    const read = async (id: string) => {
      const [doc] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, id));
      const lines = await db
        .select()
        .from(documentLines)
        .where(eq(documentLines.documentId, id))
        .orderBy(documentLines.position);
      const taxes = await db
        .select()
        .from(documentLineTaxes)
        .where(eq(documentLineTaxes.documentId, id));
      return {
        head: {
          pricesIncludeTax: doc.pricesIncludeTax,
          notes: doc.notes,
          terms: doc.terms,
          lineNetTotal: doc.lineNetTotal,
          taxExclusiveTotal: doc.taxExclusiveTotal,
          vatTotal: doc.vatTotal,
          taxInclusiveTotal: doc.taxInclusiveTotal,
          payableTotal: doc.payableTotal,
        },
        lines: lines.map((l) => ({
          name: l.name,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          netAmount: l.netAmount,
          taxes: taxes
            .filter((t) => t.lineId === l.id)
            .map((t) => [
              t.categoryCode,
              t.rate,
              t.baseAmount,
              t.amount,
              t.exemptionReasonCode,
              t.exemptionReasonText,
            ]),
        })),
      };
    };
    const made = await read(invoiceId);
    expect(made).toEqual(await read(q));
    expect(made.head).toEqual({
      pricesIncludeTax: true,
      notes: "Delivery in March",
      terms: "Half in advance",
      lineNetTotal: "39.17",
      taxExclusiveTotal: "39.17",
      vatTotal: "7.10",
      taxInclusiveTotal: "46.27",
      payableTotal: "46.27",
    });
    expect(made.lines[2].taxes[0].slice(4)).toEqual([
      "VATEX-EU-132-1I",
      "Teaching",
    ]);
    expect(made.lines.map((l) => l.netAmount)).toEqual([
      "24.17",
      "10.00",
      "5.00",
    ]);
  });

  it("converts once: a repeat answers the first invoice, one link, the quote converted", async () => {
    const q = await makeQuote();
    await advance(q);
    const first = await convert(q);
    const second = await convert(q);
    expect(second).toEqual({ invoiceId: first.invoiceId, created: false });
    const links = await db
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.toDocumentId, q));
    expect(links).toHaveLength(1);
    expect(links[0].type).toBe("converted_from");
    const [row] = await db.select().from(documents).where(eq(documents.id, q));
    expect(row.status).toBe("converted");
  });

  it("reports a deleted invoice, never replaces it, and answers it once restored", async () => {
    const q = await makeQuote();
    await advance(q);
    const made = await convert(q);
    await asApp(db, org, (tx) =>
      softDeleteDocument(tx, { orgId: org, documentId: made.invoiceId }),
    );
    const before = await total();
    const e = await convert(q).then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(ReplayedDocumentError);
    expect(e).toMatchObject({
      documentId: made.invoiceId,
      state: "deleted",
    });
    expect(await total()).toBe(before);
    await asApp(db, org, (tx) =>
      restoreDocument(tx, { orgId: org, documentId: made.invoiceId }),
    );
    expect(await convert(q)).toEqual({
      invoiceId: made.invoiceId,
      created: false,
    });
  });

  it("keeps an exemption reason and text on the invoice line", async () => {
    const q = await makeQuote({
      line: {
        ...stdLine,
        taxes: [
          {
            taxType: "vat" as const,
            categoryCode: "E",
            rate: "0",
            exemptionReasonCode: "VATEX-EU-132-1C",
            exemptionReasonText: "Exempt supply",
          },
        ],
      },
    });
    await advance(q);
    const made = await convert(q);
    const [tax] = await db
      .select()
      .from(documentLineTaxes)
      .where(eq(documentLineTaxes.documentId, made.invoiceId));
    expect(tax).toMatchObject({
      categoryCode: "E",
      exemptionReasonCode: "VATEX-EU-132-1C",
      exemptionReasonText: "Exempt supply",
    });
  });

  it("keeps the name of a product deleted before the conversion, without the product", async () => {
    const [product] = await db
      .insert(products)
      .values({ orgId: org, name: "P" })
      .returning();
    const q = await makeQuote({
      line: { ...stdLine, name: "Widget", productId: product.id },
    });
    await db.delete(products).where(eq(products.id, product.id));
    await advance(q);
    const made = await convert(q);
    const [line] = await db
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, made.invoiceId));
    expect(line.name).toBe("Widget");
    expect(line.productId).toBeNull();
  });

  it("refuses another organisation's quote", async () => {
    const other = await createOrg(db);
    const q = await makeQuote();
    const before = await total();
    await expect(
      asApp(db, other, (tx) =>
        convertQuote(tx, {
          orgId: other,
          documentId: q,
          issueDate: "2026-02-11",
        }),
      ),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await total()).toBe(before);
  });

  it("refuses a quote that is only sent", async () => {
    const q = await makeQuote();
    await asApp(db, org, (tx) =>
      applyTransition(tx, { orgId: org, documentId: q, action: "send" }),
    );
    const before = await total();
    await expect(convert(q)).rejects.toBeInstanceOf(InvalidTransitionError);
    expect(await total()).toBe(before);
  });
});
