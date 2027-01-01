import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentLineTaxes,
  documentLines,
  documents,
  fiscalPeriods,
  organisations,
} from "@opentab/db/schema";
import {
  applyTransition,
  createDocumentOnce,
  numberColumns,
} from "@/lib/books";
import { groupSaleRows } from "@/lib/import/sales/group";
import { saleImportKey } from "@/lib/import/sales/input";
import { loadContactIndex } from "@/lib/import/sales/contacts";
import { loadNumberIndex, writeSale } from "@/lib/import/sales/write";

let teardown: () => Promise<void>;
let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let orgId: string;
let closedOrgId: string;
let orgA12: string;
let orgB12: string;

type Row = {
  invoiceNumber: string;
  issueDate: string;
  dueDate?: string;
  contactName: string;
  currencyCode: string;
  total: string;
  itemName: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
};

const row = (over: Partial<Row> = {}): Row => ({
  invoiceNumber: "",
  issueDate: "2026-03-01",
  contactName: "",
  currencyCode: "EUR",
  total: "0",
  itemName: "Item",
  quantity: "1",
  unitPrice: "0",
  taxRate: "0",
  ...over,
});

interface RunOptions {
  orgId?: string;
  kind?: "invoice" | "credit_note";
  exchangeRate?: string;
  pricesIncludeTax?: boolean;
  createContacts?: boolean;
}

async function run(rows: Row[], options: RunOptions = {}) {
  const org = options.orgId ?? orgId;
  const kind = options.kind ?? "invoice";
  const [group] = groupSaleRows(
    rows.map((data, i) => ({ rowNumber: i + 1, data })),
    "invoiceNumber",
  );
  const key = saleImportKey(org, kind, group, 0);
  const index = await loadContactIndex(db, org);
  const numbers = await loadNumberIndex(db, org, kind);
  return db.transaction((tx) =>
    writeSale(tx, {
      orgId: org,
      kind,
      group,
      key,
      exchangeRate: options.exchangeRate ?? "1",
      pricesIncludeTax: options.pricesIncludeTax ?? false,
      createContacts: options.createContacts ?? true,
      index,
      numbers,
      invoices: new Map(),
    }),
  );
}

const docByNumber = async (org: string, number: string) =>
  (
    await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, org), eq(documents.number, number)))
  )[0];

const linesOf = async (documentId: string) =>
  db
    .select()
    .from(documentLines)
    .where(eq(documentLines.documentId, documentId));

const taxesOf = async (documentId: string) =>
  db
    .select()
    .from(documentLineTaxes)
    .where(eq(documentLineTaxes.documentId, documentId));

const namesOf = async (org: string) =>
  (
    await db
      .select({ name: contacts.displayName })
      .from(contacts)
      .where(eq(contacts.orgId, org))
  ).map((c) => c.name);

describe("writeSale saves an imported sale document", () => {
  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
    const [org] = await db
      .insert(organisations)
      .values({
        name: "Write Main",
        slug: "t-sales-write",
        timeZone: "Europe/Athens",
        countryCode: "GR",
        defaultCurrency: "EUR",
      })
      .returning();
    orgId = org.id;
    const [closed] = await db
      .insert(organisations)
      .values({
        name: "Write Closed",
        slug: "t-sales-write-closed",
        timeZone: "Europe/Athens",
        countryCode: "GR",
        defaultCurrency: "EUR",
      })
      .returning();
    closedOrgId = closed.id;
    await db.insert(fiscalPeriods).values({
      orgId: closedOrgId,
      startsOn: "2026-01-01",
      endsOn: "2026-03-31",
      closedAt: new Date(),
    });
    const [a] = await db
      .insert(organisations)
      .values({
        name: "Write A12",
        slug: "t-sales-write-a12",
        timeZone: "Europe/Athens",
        countryCode: "GR",
        defaultCurrency: "EUR",
      })
      .returning();
    orgA12 = a.id;
    const [b] = await db
      .insert(organisations)
      .values({
        name: "Write B12",
        slug: "t-sales-write-b12",
        timeZone: "Europe/Athens",
        countryCode: "GR",
        defaultCurrency: "EUR",
      })
      .returning();
    orgB12 = b.id;
  });
  afterAll(async () => {
    await teardown();
  });

  it("creates a recorded document with its lines and taxes", async () => {
    const name = "Write One Ltd";
    const made = await run([
      row({
        invoiceNumber: "T1-1",
        contactName: name,
        total: "135.30",
        itemName: "A",
        quantity: "2",
        unitPrice: "50.00",
        taxRate: "24",
      }),
      row({
        invoiceNumber: "T1-1",
        contactName: name,
        total: "135.30",
        itemName: "B",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "13",
      }),
    ]);
    expect(made.outcome).toBe("created");
    const doc = await docByNumber(orgId, "T1-1");
    expect(doc).toMatchObject({
      origin: "import",
      issuer: "external",
      status: "issued",
      amountsMode: "recorded",
      lineNetTotal: "110.00",
      vatTotal: "25.30",
      payableTotal: "135.30",
      counterpartyName: name,
    });
    expect(await linesOf(doc.id)).toHaveLength(2);
    const taxes = await taxesOf(doc.id);
    expect(taxes).toHaveLength(2);
    expect(taxes.map((t) => Number(t.amount)).sort((x, y) => x - y)).toEqual([
      1.3, 24,
    ]);
    expect(await namesOf(orgId)).toContain(name);
  });

  it("refuses a total a cent off and creates nothing", async () => {
    const name = "Write Two Ltd";
    await expect(
      run([
        row({
          invoiceNumber: "T2-1",
          contactName: name,
          total: "135.31",
          itemName: "A",
          quantity: "2",
          unitPrice: "50.00",
          taxRate: "24",
        }),
        row({
          invoiceNumber: "T2-1",
          contactName: name,
          total: "135.31",
          itemName: "B",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "13",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorTotalDiffers",
      values: { fileTotal: "135.31", linesTotal: "135.30" },
    });
    expect(await namesOf(orgId)).not.toContain(name);
    expect(await docByNumber(orgId, "T2-1")).toBeUndefined();
  });

  it("refuses a net total that fits when read as tax-inclusive", async () => {
    await expect(
      run([
        row({
          invoiceNumber: "T3-1",
          contactName: "Write Three Ltd",
          total: "124.00",
          itemName: "A",
          quantity: "1",
          unitPrice: "124.00",
          taxRate: "24",
        }),
      ]),
    ).rejects.toMatchObject({ key: "errorTotalFitsWithVat" });
  });

  it("refuses a gross total that fits when read without VAT", async () => {
    await expect(
      run(
        [
          row({
            invoiceNumber: "T3B-1",
            contactName: "Write Three B Ltd",
            total: "124.00",
            itemName: "A",
            quantity: "1",
            unitPrice: "100.00",
            taxRate: "24",
          }),
        ],
        { pricesIncludeTax: true },
      ),
    ).rejects.toMatchObject({ key: "errorTotalFitsWithoutVat" });
  });

  it("refuses a net total that fits when read with VAT", async () => {
    await expect(
      run(
        [
          row({
            invoiceNumber: "T3D-1",
            contactName: "Write Three D Ltd",
            total: "100.00",
            itemName: "A",
            quantity: "1",
            unitPrice: "100.00",
            taxRate: "24",
          }),
        ],
        { pricesIncludeTax: false },
      ),
    ).rejects.toMatchObject({ key: "errorTotalFitsWithVat" });
  });

  it("refuses a control character in a line cell and creates nothing", async () => {
    const name = "Write Three C Ltd";
    await expect(
      run([
        row({
          invoiceNumber: "T3C-1",
          contactName: name,
          total: "10.00",
          itemName: "a\u0000b",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorTextInvalid",
      values: { field: "itemName" },
    });
    expect(await docByNumber(orgId, "T3C-1")).toBeUndefined();
    expect(await namesOf(orgId)).not.toContain(name);
  });

  it("refuses rows of one number with different totals", async () => {
    await expect(
      run([
        row({
          invoiceNumber: "T4-1",
          contactName: "Write Four Ltd",
          total: "100.00",
          itemName: "A",
          quantity: "1",
          unitPrice: "100.00",
          taxRate: "0",
        }),
        row({
          invoiceNumber: "T4-1",
          contactName: "Write Four Ltd",
          total: "120.00",
          itemName: "B",
          quantity: "1",
          unitPrice: "120.00",
          taxRate: "0",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorHeaderDiffers",
      values: { field: "total" },
    });
  });

  it("rounds tax to the currency and stores the exchange rate", async () => {
    const jpy = await run(
      [
        row({
          invoiceNumber: "T5-JPY",
          contactName: "Write Five JPY Ltd",
          total: "366",
          currencyCode: "JPY",
          itemName: "A",
          quantity: "1",
          unitPrice: "333",
          taxRate: "10",
        }),
      ],
      { exchangeRate: "0.006000" },
    );
    expect(jpy.outcome).toBe("created");
    const jpyDoc = await docByNumber(orgId, "T5-JPY");
    expect(Number(jpyDoc.vatTotal)).toBe(33);
    const usd = await run(
      [
        row({
          invoiceNumber: "T5-USD",
          contactName: "Write Five USD Ltd",
          total: "100.00",
          currencyCode: "USD",
          itemName: "A",
          quantity: "1",
          unitPrice: "100.00",
          taxRate: "0",
        }),
      ],
      { exchangeRate: "0.920000" },
    );
    expect(usd.outcome).toBe("created");
    const usdDoc = await docByNumber(orgId, "T5-USD");
    expect(Number(usdDoc.exchangeRate)).toBe(0.92);
  });

  it("refuses an unknown client without creating when createContacts is false", async () => {
    const name = "Write Six Ltd";
    await expect(
      run(
        [
          row({
            invoiceNumber: "T6-1",
            contactName: name,
            total: "10.00",
            itemName: "A",
            quantity: "1",
            unitPrice: "10.00",
            taxRate: "0",
          }),
        ],
        { createContacts: false },
      ),
    ).rejects.toMatchObject({
      key: "errorContactUnknown",
      values: { name },
    });
    expect(await docByNumber(orgId, "T6-1")).toBeUndefined();
  });

  it("answers exists for the same import, for another spelling, and for a manual document", async () => {
    const rows = [
      row({
        invoiceNumber: "T7-1",
        contactName: "Write Seven Ltd",
        total: "50.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "50.00",
        taxRate: "0",
      }),
    ];
    const first = await run(rows);
    expect(first.outcome).toBe("created");
    const again = await run(rows);
    expect(again).toMatchObject({ outcome: "exists", id: first.id });
    expect(
      await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.orgId, orgId), eq(documents.number, "T7-1"))),
    ).toHaveLength(1);

    await run([
      row({
        invoiceNumber: "INV-T7X",
        contactName: "Write Seven X Ltd",
        total: "60.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "60.00",
        taxRate: "0",
      }),
    ]);
    const spelled = await run([
      row({
        invoiceNumber: "inv-t7x",
        contactName: "Write Seven X Ltd",
        total: "60.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "60.00",
        taxRate: "0",
      }),
    ]);
    expect(spelled.outcome).toBe("exists");

    const [client] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          eq(contacts.displayName, "Write Seven Ltd"),
        ),
      );
    const manual = await createDocumentOnce(db, {
      orgId,
      kind: "invoice",
      origin: "manual",
      issuer: "external",
      status: "issued",
      number: "F-T7",
      contactId: client.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      importIdempotencyKey: "k-form",
      content: {
        mode: "computed",
        lines: [{ name: "A", quantity: "1", unitPrice: "200.00", taxes: [] }],
      },
    });
    const found = await run([
      row({
        invoiceNumber: "F-T7",
        contactName: "Write Seven Unknown Ltd",
        total: "200.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "200.00",
        taxRate: "0",
      }),
    ]);
    expect(found).toMatchObject({ outcome: "exists", id: manual.id });
    expect(await namesOf(orgId)).not.toContain("Write Seven Unknown Ltd");
  });

  it("refuses the same number with another total", async () => {
    await run([
      row({
        invoiceNumber: "T8-1",
        contactName: "Write Eight Ltd",
        total: "124.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "100.00",
        taxRate: "24",
      }),
    ]);
    await expect(
      run([
        row({
          invoiceNumber: "T8-1",
          contactName: "Write Eight Ltd",
          total: "130.20",
          itemName: "A",
          quantity: "1",
          unitPrice: "105.00",
          taxRate: "24",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorNumberTaken",
      values: { number: "T8-1", date: "2026-03-01", total: "124.00" },
    });
  });

  it("lets a void external document's number be imported again", async () => {
    const [client] = await db
      .insert(contacts)
      .values({
        orgId,
        displayName: "Write Nine Ltd",
        type: "client",
        classification: "business",
      })
      .returning();
    const voided = await createDocumentOnce(db, {
      orgId,
      kind: "invoice",
      origin: "manual",
      issuer: "external",
      status: "issued",
      number: "T9-1",
      contactId: client.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      importIdempotencyKey: "k-void",
      content: {
        mode: "computed",
        lines: [{ name: "A", quantity: "1", unitPrice: "10.00", taxes: [] }],
      },
    });
    await applyTransition(db, {
      orgId,
      documentId: voided.id,
      action: "void",
    });
    const again = await run([
      row({
        invoiceNumber: "T9-1",
        contactName: "Write Nine Ltd",
        total: "10.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0",
      }),
    ]);
    expect(again.outcome).toBe("created");
    expect(again.id).not.toBe(voided.id);
  });

  it("saves a row without number as a draft and finds it again", async () => {
    const rows = [
      row({
        contactName: "Write Ten Ltd",
        total: "10.00",
        itemName: "Solo",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0",
      }),
    ];
    const made = await run(rows);
    expect(made.outcome).toBe("created");
    const doc = await db
      .select()
      .from(documents)
      .where(eq(documents.id, made.id));
    expect(doc[0].status).toBe("draft");
    expect(doc[0].number).toBeNull();
    const again = await run(rows);
    expect(again).toMatchObject({ outcome: "exists", id: made.id });
  });

  it("refuses a numbered row in a closed period and saves an unnumbered draft", async () => {
    await expect(
      run(
        [
          row({
            invoiceNumber: "T11-1",
            contactName: "Write Eleven Ltd",
            total: "10.00",
            itemName: "A",
            quantity: "1",
            unitPrice: "10.00",
            taxRate: "0",
          }),
        ],
        { orgId: closedOrgId },
      ),
    ).rejects.toMatchObject({ name: "PeriodClosedError" });
    const made = await run(
      [
        row({
          contactName: "Write Eleven Ltd",
          total: "10.00",
          itemName: "A",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0",
        }),
      ],
      { orgId: closedOrgId },
    );
    expect(made.outcome).toBe("created");
    const doc = await db
      .select()
      .from(documents)
      .where(eq(documents.id, made.id));
    expect(doc[0].status).toBe("draft");
  });

  it("keeps organisations apart: the same number and name elsewhere do not block", async () => {
    const [bContact] = await db
      .insert(contacts)
      .values({
        orgId: orgB12,
        displayName: "Write Shared Ltd",
        type: "client",
        classification: "business",
      })
      .returning();
    await db.insert(documents).values({
      orgId: orgB12,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "manual",
      issuer: "external",
      status: "issued",
      ...numberColumns("T12-1"),
      contactId: bContact.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
    });
    const made = await run(
      [
        row({
          invoiceNumber: "T12-1",
          contactName: "Write Shared Ltd",
          total: "20.00",
          itemName: "A",
          quantity: "1",
          unitPrice: "20.00",
          taxRate: "0",
        }),
      ],
      { orgId: orgA12 },
    );
    expect(made.outcome).toBe("created");
    expect(await namesOf(orgA12)).toContain("Write Shared Ltd");
    const aContact = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgA12),
          eq(contacts.displayName, "Write Shared Ltd"),
        ),
      );
    expect(aContact).toHaveLength(1);
    expect(aContact[0].id).not.toBe(bContact.id);
    expect(
      await db.select().from(contacts).where(eq(contacts.orgId, orgB12)),
    ).toHaveLength(1);
    expect(
      await db.select().from(documents).where(eq(documents.orgId, orgB12)),
    ).toHaveLength(1);
  });

  it("answers exists for a stored number with another case spelling", async () => {
    const first = await run([
      row({
        invoiceNumber: "T13-1",
        contactName: "Write Thirteen Ltd",
        total: "10.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0",
      }),
    ]);
    expect(first.outcome).toBe("created");
    const spelled = await run([
      row({
        invoiceNumber: "t13-1",
        contactName: "Write Thirteen Ltd",
        total: "10.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0",
      }),
    ]);
    expect(spelled).toMatchObject({ outcome: "exists", id: first.id });
    expect(
      await db
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            inArray(documents.number, ["T13-1", "t13-1"]),
          ),
        ),
    ).toHaveLength(1);
  });

  it("prefers the exact spelling when two case variants are stored", async () => {
    const [client] = await db
      .insert(contacts)
      .values({
        orgId,
        displayName: "Write Case Ltd",
        type: "client",
        classification: "business",
      })
      .returning();
    const upper = await createDocumentOnce(db, {
      orgId,
      kind: "invoice",
      origin: "manual",
      issuer: "external",
      status: "issued",
      number: "Inv-1",
      contactId: client.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      importIdempotencyKey: "k-case-upper",
      content: {
        mode: "computed",
        lines: [{ name: "A", quantity: "1", unitPrice: "10.00", taxes: [] }],
      },
    });
    const lower = await createDocumentOnce(db, {
      orgId,
      kind: "invoice",
      origin: "manual",
      issuer: "external",
      status: "issued",
      number: "INV-1",
      contactId: client.id,
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      exchangeRate: "1",
      importIdempotencyKey: "k-case-lower",
      content: {
        mode: "computed",
        lines: [{ name: "A", quantity: "1", unitPrice: "20.00", taxes: [] }],
      },
    });
    const exact = await run([
      row({
        invoiceNumber: "INV-1",
        contactName: "Write Case Ltd",
        total: "20.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "20.00",
        taxRate: "0",
      }),
    ]);
    expect(exact).toMatchObject({ outcome: "exists", id: lower.id });
    const numbers = await loadNumberIndex(db, orgId, "invoice");
    const resolved = numbers.get("inv-1")!;
    const spelled = await run([
      row({
        invoiceNumber: "inv-1",
        contactName: "Write Case Ltd",
        total: resolved.payableTotal,
        itemName: "A",
        quantity: "1",
        unitPrice: resolved.payableTotal,
        taxRate: "0",
      }),
    ]);
    expect(spelled).toMatchObject({ outcome: "exists", id: resolved.id });
    expect([upper.id, lower.id]).toContain(spelled.id);
  });

  it("refuses the same number with another total via the index", async () => {
    await run([
      row({
        invoiceNumber: "T14-1",
        contactName: "Write Fourteen Ltd",
        total: "10.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0",
      }),
    ]);
    await expect(
      run([
        row({
          invoiceNumber: "T14-1",
          contactName: "Write Fourteen Ltd",
          total: "20.00",
          itemName: "A",
          quantity: "1",
          unitPrice: "20.00",
          taxRate: "0",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorNumberTaken",
      values: { number: "T14-1", date: "2026-03-01", total: "10.00" },
    });
  });

  it("refuses a client name of only blanks and saves no contact", async () => {
    const name = "   ";
    await expect(
      run([
        row({
          invoiceNumber: "T15-1",
          contactName: name,
          total: "10.00",
          itemName: "A",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorBlankCell",
      values: { row: "1", field: "contactName" },
    });
    expect(await docByNumber(orgId, "T15-1")).toBeUndefined();
    expect(await namesOf(orgId)).not.toContain(name);
  });

  it("refuses a quantity of zero before the total check", async () => {
    await expect(
      run([
        row({
          invoiceNumber: "T16-1",
          contactName: "Write Sixteen Ltd",
          total: "10.00",
          itemName: "A",
          quantity: "0",
          unitPrice: "10.00",
          taxRate: "0",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorQuantityNotPositive",
      values: { row: "1" },
    });
    expect(await docByNumber(orgId, "T16-1")).toBeUndefined();
  });

  it("refuses a due date before the issue date and names the row", async () => {
    await expect(
      run([
        row({
          invoiceNumber: "T17-1",
          contactName: "Write Seventeen Ltd",
          total: "10.00",
          itemName: "A",
          quantity: "1",
          unitPrice: "5.00",
          taxRate: "0",
        }),
        row({
          invoiceNumber: "T17-1",
          contactName: "Write Seventeen Ltd",
          dueDate: "2026-02-01",
          total: "10.00",
          itemName: "B",
          quantity: "1",
          unitPrice: "5.00",
          taxRate: "0",
        }),
      ]),
    ).rejects.toMatchObject({
      key: "errorDueBeforeIssue",
      values: { row: "2" },
    });
    expect(await docByNumber(orgId, "T17-1")).toBeUndefined();
  });

  it("loadNumberIndex holds nothing of another organisation or kind", async () => {
    await run([
      row({
        invoiceNumber: "T18-1",
        contactName: "Write Eighteen Ltd",
        total: "10.00",
        itemName: "A",
        quantity: "1",
        unitPrice: "10.00",
        taxRate: "0",
      }),
    ]);
    const invoices = await loadNumberIndex(db, orgId, "invoice");
    expect(invoices.get("t18-1")).toMatchObject({
      number: "T18-1",
      issueDate: "2026-03-01",
      currencyCode: "EUR",
      payableTotal: "10.00",
    });
    expect(invoices.get("t12-1")).toBeUndefined();
    const notes = await loadNumberIndex(db, orgId, "credit_note");
    expect(notes.get("t18-1")).toBeUndefined();
    const elsewhere = await loadNumberIndex(db, orgB12, "invoice");
    expect(elsewhere.get("t18-1")).toBeUndefined();
    expect(elsewhere.get("t12-1")).toBeDefined();
  });
});
