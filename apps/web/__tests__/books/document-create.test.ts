import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLines, documents, documentSeries } from "@opentab/db/schema";
import {
  createDocument,
  DocumentConflictError,
  MAX_LINES,
  PeriodClosedError,
  saveDocumentContent,
  type NewDocument,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  createContact,
  createOrg,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;
let contactA: string;
let contactB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgA = await createOrg(db);
  orgB = await createOrg(db);
  contactA = await createContact(db, orgA);
  contactB = await createContact(db, orgB);
});
afterAll(async () => {
  await teardown();
});

const vat24 = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
const computed = {
  mode: "computed" as const,
  lines: [{ name: "Work", quantity: "1", unitPrice: "100.00", taxes: [vat24] }],
};
const base = (over: Partial<NewDocument> = {}): NewDocument => ({
  orgId: orgA,
  kind: "invoice",
  origin: "manual",
  contactId: contactA,
  issueDate: "2026-02-10",
  currencyCode: "EUR",
  exchangeRate: "1",
  content: computed,
  ...over,
});
const make = (input: NewDocument) =>
  asApp(db, input.orgId, (tx) => createDocument(tx, input));
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

describe("createDocument", () => {
  it("creates a draft with lines and totals and no number", async () => {
    const { id, number, totals } = await make(base());
    expect(number).toBeNull();
    expect(totals.payableTotal).toBe("124.00");
    expect(await rowOf(id)).toMatchObject({
      status: "draft",
      direction: "sale",
      typeCode: "380",
      issuer: "opentab",
      payableTotal: "124.00",
    });
    expect(
      await db
        .select()
        .from(documentLines)
        .where(eq(documentLines.documentId, id)),
    ).toHaveLength(1);
  });

  it("numbers a quote at creation and an issued invoice from the series", async () => {
    const quote = await make(base({ kind: "quote", validUntil: "2026-12-31" }));
    expect(quote.number).toBe("QTE-0001");
    const invoice = await make(base({ origin: "import", status: "issued" }));
    expect(invoice.number).toBe("INV-0001");
    expect((await rowOf(invoice.id)).seriesId).not.toBeNull();
    expect((await rowOf(invoice.id)).issuedAt).not.toBeNull();
  });

  it("stores a sale issued elsewhere as stated, with its own number and no series", async () => {
    const { id, number, totals } = await make(
      base({
        origin: "integration",
        integration: "mydata",
        issuer: "external",
        status: "issued",
        number: "A 12",
        contactId: null,
        counterpartyName: "Buyer SA",
        content: {
          mode: "recorded",
          lines: [
            {
              name: "Sold",
              quantity: "1",
              unitPrice: "10.00",
              netAmount: "10.00",
              taxes: [{ ...vat24, baseAmount: "10.00", amount: "2.41" }],
            },
          ],
        },
      }),
    );
    expect(number).toBe("A 12");
    expect(totals.payableTotal).toBe("12.41");
    expect(await rowOf(id)).toMatchObject({
      seriesId: null,
      issuer: "external",
    });
  });

  it("R-2: amounts_mode follows the content mode, never the origin", async () => {
    const recordedLine = {
      name: "Stated",
      quantity: "1",
      unitPrice: "100.00",
      netAmount: "100.00",
      taxes: [{ ...vat24, baseAmount: "100.00", amount: "23.99" }],
    };
    const manualBill = await make(
      base({
        kind: "bill",
        counterpartyName: "Acme",
        contactId: null,
        number: "S-REC",
        content: { mode: "recorded", lines: [recordedLine] },
      }),
    );
    expect((await rowOf(manualBill.id)).amountsMode).toBe("recorded");
    expect((await rowOf(manualBill.id)).vatTotal).toBe("23.99");
    const imported = await make(
      base({ origin: "import", status: "issued", number: "OLD-AM" }),
    );
    expect((await rowOf(imported.id)).amountsMode).toBe("computed");
    const draft = await make(base());
    expect((await rowOf(draft.id)).amountsMode).toBe("computed");
    await asApp(db, orgA, (tx) =>
      saveDocumentContent(tx, {
        orgId: orgA,
        documentId: manualBill.id,
        content: { mode: "computed", lines: computed.lines },
      }),
    );
    expect((await rowOf(manualBill.id)).amountsMode).toBe("computed");
  });

  describe("R-4: input rules with typed errors", () => {
    const line = (over: Record<string, unknown>) => ({
      name: "L",
      quantity: "1",
      unitPrice: "10.00",
      taxes: [],
      ...over,
    });
    const withLine = (over: Record<string, unknown>) =>
      base({ content: { mode: "computed", lines: [line(over)] } });

    it("refuses an unknown currency", async () => {
      await expect(make(base({ currencyCode: "QQQ" }))).rejects.toMatchObject({
        code: "unknown_currency",
      });
    });

    it("refuses more than 4 decimals of quantity and 6 of unit price, takes exactly those", async () => {
      await expect(
        make(withLine({ quantity: "1.00001" })),
      ).rejects.toMatchObject({ code: "too_many_decimals" });
      await expect(
        make(withLine({ unitPrice: "1.0000001" })),
      ).rejects.toMatchObject({ code: "too_many_decimals" });
      await make(withLine({ quantity: "1.0001", unitPrice: "1.000001" }));
    });

    it("refuses a fixed document tax with more decimals than the currency", async () => {
      await expect(
        make(
          base({
            currencyCode: "JPY",
            content: {
              mode: "computed",
              lines: [line({})],
              documentTaxes: [
                { taxType: "stamp_duty", categoryCode: null, amount: "1.50" },
              ],
            },
          }),
        ),
      ).rejects.toMatchObject({ code: "too_many_decimals" });
    });

    it("refuses a series that does not exist or belongs to another organisation", async () => {
      await expect(
        make(
          base({
            origin: "import",
            status: "issued",
            seriesId: "00000000-0000-4000-8000-000000000009",
          }),
        ),
      ).rejects.toMatchObject({ code: "unknown_series" });
    });

    it("refuses a field that is not a header field", async () => {
      await expect(
        make({ ...base(), paidTotal: "5.00" } as NewDocument),
      ).rejects.toMatchObject({ code: "unknown_field" });
      await expect(
        make({
          ...base(),
          id: "00000000-0000-4000-8000-000000000009",
        } as NewDocument),
      ).rejects.toMatchObject({ code: "unknown_field" });
    });
  });

  it("stores an issued import with its number", async () => {
    const { id } = await make(
      base({ origin: "import", status: "issued", number: "OLD-7" }),
    );
    expect(await rowOf(id)).toMatchObject({
      origin: "import",
      number: "OLD-7",
    });
  });

  it("books a bill as purchase, external, with no series number", async () => {
    const { id, number } = await make(
      base({
        kind: "bill",
        counterpartyName: "Acme",
        contactId: null,
        number: "S-1",
        dueDate: "2026-03-01",
      }),
    );
    expect(number).toBe("S-1");
    expect(await rowOf(id)).toMatchObject({
      direction: "purchase",
      issuer: "external",
      status: "booked",
    });
  });

  it("refuses a date in a closed period", async () => {
    const org = await createOrg(db);
    await closePeriod(db, org, "2026-01-01", "2026-03-31");
    await expect(
      make(
        base({
          orgId: org,
          contactId: await createContact(db, org),
          issueDate: "2026-03-31",
          origin: "import",
          status: "issued",
          number: "OLD-CP",
        }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
  });

  it("turns a taken number and another organisation's contact into typed errors", async () => {
    await make(base({ origin: "import", status: "issued", number: "DUP-1" }));
    await expect(
      make(base({ origin: "import", status: "issued", number: "DUP-1" })),
    ).rejects.toMatchObject({
      constructor: DocumentConflictError,
      code: "duplicate",
    });
    await expect(make(base({ contactId: contactB }))).rejects.toMatchObject({
      constructor: DocumentConflictError,
      code: "reference",
    });
  });

  it("starts an OpenTab invoice as a draft only, and issues none without lines", async () => {
    await expect(make(base({ status: "issued" }))).rejects.toMatchObject({
      code: "invalid_status",
    });
    await expect(
      make(
        base({
          origin: "import",
          status: "issued",
          number: "OLD-8",
          content: { mode: "computed", lines: [] },
        }),
      ),
    ).rejects.toMatchObject({ code: "empty_document" });
  });

  it("refuses an empty bill, as any booked or issued document with no lines", async () => {
    await expect(
      make(
        base({
          kind: "bill",
          counterpartyName: "Acme",
          contactId: null,
          number: "S-EMPTY",
          content: { mode: "recorded", lines: [] },
        }),
      ),
    ).rejects.toMatchObject({ code: "empty_document" });
  });

  it("refuses recorded net and tax amounts with more decimals than the currency", async () => {
    const recorded = (currency: string, net: string, tax: string) =>
      base({
        kind: "bill",
        counterpartyName: "Acme",
        contactId: null,
        number: `S-DEC-${net}-${tax}`,
        currencyCode: currency,
        content: {
          mode: "recorded",
          lines: [
            {
              name: "S",
              quantity: "1",
              unitPrice: "10.00",
              netAmount: net,
              taxes: [{ ...vat24, baseAmount: "10.00", amount: tax }],
            },
          ],
        },
      });
    for (const input of [
      recorded("EUR", "10.005", "2.40"),
      recorded("EUR", "10.00", "2.401"),
      recorded("JPY", "10.50", "2"),
    ]) {
      await expect(make(input)).rejects.toMatchObject({
        code: "too_many_decimals",
      });
    }
    await make(recorded("EUR", "10.00", "2.40"));
  });

  it("U-6: refuses a recorded tax base with more decimals than the currency", async () => {
    await expect(
      make(
        base({
          kind: "bill",
          counterpartyName: "Acme",
          contactId: null,
          number: "S-BASE-1",
          content: {
            mode: "recorded",
            lines: [
              {
                name: "S",
                quantity: "1",
                unitPrice: "10.00",
                netAmount: "10.00",
                taxes: [{ ...vat24, baseAmount: "10.005", amount: "2.40" }],
              },
            ],
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "too_many_decimals" });
  });

  it("rolls back the header when a line is refused", async () => {
    const before = await db.select().from(documents);
    await expect(
      make(
        base({
          content: {
            mode: "computed",
            lines: [{ ...computed.lines[0], unitCode: "XXX" }],
          },
        }),
      ),
    ).rejects.toMatchObject({
      constructor: DocumentConflictError,
      code: "rule",
    });
    expect(await db.select().from(documents)).toHaveLength(before.length);
  });
});

describe("K-13 and K-16 typed refusals", () => {
  it("refuses more than the line limit, whoever writes, and stores nothing", async () => {
    const before = await db.select().from(documents);
    const lines = Array.from({ length: MAX_LINES + 1 }, () => ({
      name: "A",
      quantity: "1",
      unitPrice: "1.00",
      taxes: [],
    }));
    await expect(
      make(base({ content: { mode: "computed", lines } })),
    ).rejects.toMatchObject({ code: "too_many_lines" });
    expect(MAX_LINES).toBe(1000);
    expect(await db.select().from(documents)).toHaveLength(before.length);
  });

  it("two series and none the default is a typed refusal, not a crash", async () => {
    const org = await createOrg(db);
    const contactId = await createContact(db, org);
    await db.insert(documentSeries).values([
      { orgId: org, kind: "invoice", prefix: "A-" },
      { orgId: org, kind: "invoice", prefix: "B-" },
    ]);
    await expect(
      make(base({ orgId: org, contactId, status: "issued", origin: "import" })),
    ).rejects.toMatchObject({ code: "series_required" });
    // The same organisation, naming one of its series, gets a number.
    const [first] = await db
      .select()
      .from(documentSeries)
      .where(eq(documentSeries.orgId, org));
    const { number } = await make(
      base({
        orgId: org,
        contactId,
        status: "issued",
        origin: "import",
        seriesId: first.id,
      }),
    );
    expect(number).toMatch(/^[AB]-/);
  });
});
