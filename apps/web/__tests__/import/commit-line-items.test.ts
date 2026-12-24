import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
} from "@opentab/db/schema";
import { computeDocument, sumAmounts } from "@/lib/books";
import { completeDocuments } from "@/lib/import";
import { computeIdempotencyKey } from "@/lib/import/core/idempotency";

// Guards against header-only imports: line items silently dropped by
// idempotency dedup. Commits a 2-line CSV through the real pipeline.

const { dbHolder, getSessionMock, fakeFileBuffer } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivityInTx: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// Commit reads the raw CSV from storage; stub it with a per-test buffer so
// row-shape tests skip a real upload.
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { commitImport } from "../../app/(app)/import/[entity]/actions";

function rowsToCsv(rows: Record<string, string>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => row[h] ?? "").join(","));
  }
  return lines.join("\n");
}

async function commitFromRows(
  rows: Record<string, string>[],
  args: {
    entityKey: string;
    mapping: Record<string, string | null>;
    skippedByUser?: number[];
    autoCreateToggles?: Record<string, boolean>;
  },
) {
  fakeFileBuffer.current = Buffer.from(rowsToCsv(rows));
  return commitImport({
    entityKey: args.entityKey,
    // Valid uuid-v4-shaped importId — passes the action's input validator.
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: args.mapping,
    skippedByUser: args.skippedByUser ?? [],
    autoCreateToggles: args.autoCreateToggles ?? {},
  });
}

describe("commitImport line-item insertion", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Test",
        slug: "t-import-items",
        countryCode: "GR",
      })
      .returning();
    orgId = org.id;

    const [c] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Acme Co" })
      .returning();
    contactId = c.id;

    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });

  afterAll(async () => {
    await teardown();
  });

  it("invoice import: 2-row CSV lands 1 invoice + 2 invoice_items", async () => {
    const result = await commitFromRows(
      [
        {
          invoiceNumber: "INV-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "150.00",
          itemName: "Hours",
          quantity: "10",
          unitPrice: "10.00",
          taxRate: "0",
        },
        {
          invoiceNumber: "INV-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "150.00",
          itemName: "Setup fee",
          quantity: "1",
          unitPrice: "50.00",
          taxRate: "0",
        },
      ],
      {
        entityKey: "invoices",
        mapping: {
          invoiceNumber: "invoiceNumber",
          issueDate: "issueDate",
          contactName: "contactName",
          total: "total",
          itemName: "itemName",
          quantity: "quantity",
          unitPrice: "unitPrice",
          taxRate: "taxRate",
        },
      },
    );

    expect(result).toMatchObject({ success: true });
    // The second row's idempotency hash collides on invoiceNumber, so dedup
    // inserts 1 header; the post-pass then inserts 2 items keyed on it.
    const headers = await dbHolder.current
      .select()
      .from(invoices)
      .where(eq(invoices.invoiceNumber, "INV-2001"));
    expect(headers).toHaveLength(1);
    expect(headers[0].contactId).toBe(contactId);

    const items = await dbHolder.current
      .select()
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, headers[0].id));
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.name).sort()).toEqual(["Hours", "Setup fee"]);
  });

  it("credit-note import: 2-row CSV lands 1 credit_note + 2 credit_note_items", async () => {
    const result = await commitFromRows(
      [
        {
          creditNoteNumber: "CN-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "100.00",
          reason: "return",
          itemName: "Refund line A",
          quantity: "1",
          unitPrice: "50.00",
          taxRate: "0",
        },
        {
          creditNoteNumber: "CN-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "100.00",
          reason: "return",
          itemName: "Refund line B",
          quantity: "1",
          unitPrice: "50.00",
          taxRate: "0",
        },
      ],
      {
        entityKey: "credit-notes",
        mapping: {
          creditNoteNumber: "creditNoteNumber",
          issueDate: "issueDate",
          contactName: "contactName",
          total: "total",
          reason: "reason",
          itemName: "itemName",
          quantity: "quantity",
          unitPrice: "unitPrice",
          taxRate: "taxRate",
        },
      },
    );

    expect(result).toMatchObject({ success: true });
    const headers = await dbHolder.current
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.creditNoteNumber, "CN-2001"));
    expect(headers).toHaveLength(1);

    const items = await dbHolder.current
      .select()
      .from(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, headers[0].id));
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.name).sort()).toEqual([
      "Refund line A",
      "Refund line B",
    ]);
  });

  const MAP = {
    invoiceNumber: "invoiceNumber",
    issueDate: "issueDate",
    contactName: "contactName",
    total: "total",
    itemName: "itemName",
    quantity: "quantity",
    unitPrice: "unitPrice",
    taxRate: "taxRate",
  };
  const doc = (
    number: string,
    total: string,
    lines: [string, string][],
    contactName = "Acme Co",
  ) =>
    lines.map(([unitPrice, taxRate], i) => ({
      invoiceNumber: number,
      issueDate: "2026-04-26",
      contactName,
      total,
      itemName: `Line ${i + 1}`,
      quantity: "1",
      unitPrice,
      taxRate,
    }));
  const saved = async (number: string) => {
    const [header] = await dbHolder.current
      .select()
      .from(invoices)
      .where(eq(invoices.invoiceNumber, number));
    const items = header
      ? await dbHolder.current
          .select()
          .from(invoiceItems)
          .where(eq(invoiceItems.invoiceId, header.id))
      : [];
    return { header, items };
  };

  it("VAT rounded once per document is accepted; the lines add up to the total", async () => {
    // Per line 0.024 rounds to 0.02 twice (0.24); per document 0.048 is 0.05.
    const result = await commitFromRows(
      doc("INV-3001", "0.25", [
        ["0.10", "24"],
        ["0.10", "24"],
      ]),
      { entityKey: "invoices", mapping: MAP },
    );
    expect(result).toMatchObject({ created: 1, failed: 0 });
    const { header, items } = await saved("INV-3001");
    expect(header).toMatchObject({
      total: "0.25",
      taxAmount: "0.05",
      subtotal: "0.20",
    });
    expect(sumAmounts(items.map((i) => i.lineTotal))).toBe("0.25");
    expect(sumAmounts(items.map((i) => i.taxAmount))).toBe("0.05");
  });

  it("a total that differs from the lines writes nothing and names the reason", async () => {
    const result = await commitFromRows(
      doc(
        "INV-3002",
        "99.00",
        [
          ["60.00", "0"],
          ["40.00", "0"],
        ],
        "Brand New Ltd",
      ),
      { entityKey: "invoices", mapping: MAP },
    );
    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect(result.errorCsv).toContain("errorDocumentTotalDiffers");
    expect((await saved("INV-3002")).header).toBeUndefined();
    const found = await dbHolder.current
      .select()
      .from(contacts)
      .where(eq(contacts.displayName, "Brand New Ltd"));
    expect(found).toHaveLength(0);
  });

  it("a document already saved and complete is not checked again", async () => {
    const lines: [string, string][] = [
      ["60.00", "0"],
      ["40.00", "0"],
    ];
    await commitFromRows(doc("INV-3003", "100.00", lines), {
      entityKey: "invoices",
      mapping: MAP,
    });
    // The same invoice again with a total after a discount.
    const again = await commitFromRows(doc("INV-3003", "90.00", lines), {
      entityKey: "invoices",
      mapping: MAP,
    });
    expect(again).toMatchObject({ created: 0, failed: 0 });
    expect(again.skippedDup).toBeGreaterThan(0);
    expect((await saved("INV-3003")).header.total).toBe("100.00");
  });

  it("whole yen: VAT rounded per document, lines add up in the organisation currency", async () => {
    const [yenOrg] = await dbHolder.current
      .insert(organisations)
      .values({
        name: "Yen",
        slug: "t-import-yen",
        countryCode: "GR",
        defaultCurrency: "JPY",
      })
      .returning();
    getSessionMock.mockResolvedValue({
      org: { id: yenOrg.id },
      user: { id: "user-1" },
      role: "owner",
    });
    try {
      // Per line 16.50 + 15.40 = 31.90; per document 29 + 2.90 rounds to 32.
      const result = await commitFromRows(
        doc("INV-3004", "32", [
          ["15", "10"],
          ["14", "10"],
        ]),
        { entityKey: "invoices", mapping: MAP },
      );
      expect(result).toMatchObject({ created: 1, failed: 0 });
      const { header, items } = await saved("INV-3004");
      expect(header).toMatchObject({ total: "32.00", taxAmount: "3.00" });
      expect(sumAmounts(items.map((i) => i.lineTotal))).toBe("32.00");
    } finally {
      getSessionMock.mockResolvedValue({
        org: { id: orgId },
        user: { id: "user-1" },
        role: "owner",
      });
    }
  });

  it("credit notes follow the same rule: rounded per document is accepted, a wrong total refused", async () => {
    const cn = (number: string, total: string) =>
      [0, 1].map((i) => ({
        creditNoteNumber: number,
        issueDate: "2026-04-26",
        contactName: "Acme Co",
        total,
        reason: "return",
        itemName: `Line ${i + 1}`,
        quantity: "1",
        unitPrice: "0.10",
        taxRate: "24",
      }));
    const map = {
      creditNoteNumber: "creditNoteNumber",
      issueDate: "issueDate",
      contactName: "contactName",
      total: "total",
      reason: "reason",
      itemName: "itemName",
      quantity: "quantity",
      unitPrice: "unitPrice",
      taxRate: "taxRate",
    };
    const ok = await commitFromRows(cn("CN-3001", "0.25"), {
      entityKey: "credit-notes",
      mapping: map,
    });
    expect(ok).toMatchObject({ created: 1, failed: 0 });
    const [header] = await dbHolder.current
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.creditNoteNumber, "CN-3001"));
    const items = await dbHolder.current
      .select()
      .from(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, header.id));
    expect(header).toMatchObject({ total: "0.25", taxAmount: "0.05" });
    expect(sumAmounts(items.map((i) => i.lineTotal))).toBe("0.25");

    const bad = await commitFromRows(cn("CN-3002", "0.30"), {
      entityKey: "credit-notes",
      mapping: map,
    });
    expect(bad).toMatchObject({ created: 0, failed: 2 });
  });

  // Rows with one idempotency key can fall into two groups (the numbers differ
  // in case). Only the first group is saved, so only it is checked.
  const twoGroups = (number: string, total: string) => [
    ...doc(number, total, [["100.00", "24"]]),
    ...doc(number.toLowerCase(), total, [["100.00", "24"]]),
  ];

  it("checks the lines that are saved: a key with two groups, the first adds up", async () => {
    const result = await commitFromRows(twoGroups("ZG-1", "124.00"), {
      entityKey: "invoices",
      mapping: MAP,
    });
    expect(result).toMatchObject({ created: 1, skippedDup: 1, failed: 0 });
    const { header, items } = await saved("ZG-1");
    expect(header).toMatchObject({
      total: "124.00",
      taxAmount: "24.00",
      subtotal: "100.00",
    });
    expect(items).toHaveLength(1);
    expect(sumAmounts(items.map((i) => i.lineTotal))).toBe(header.total);
  });

  it("checks the lines that are saved: a key with two groups, the total fits both together", async () => {
    // 248.00 is the sum of both groups, but only one line of 124.00 is saved.
    const result = await commitFromRows(twoGroups("ZG-2", "248.00"), {
      entityKey: "invoices",
      mapping: MAP,
    });
    expect(result).toMatchObject({ created: 0, failed: 2 });
    expect((await saved("ZG-2")).header).toBeUndefined();
  });

  it("saving lines that do not add up to the header total is refused there too", async () => {
    const key = computeIdempotencyKey([orgId, "num", "direct-1"]);
    const [header] = await dbHolder.current
      .insert(invoices)
      .values({
        orgId,
        contactId,
        status: 1,
        issueDate: "2026-04-26",
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: "248.00",
        taxAmount: "0.00",
        total: "248.00",
        balance: "248.00",
        contactName: "Acme Co",
        importIdempotencyKey: key,
      })
      .returning();
    const rows = doc("DIRECT-1", "248.00", [["100.00", "24"]]);
    await expect(
      completeDocuments(
        dbHolder.current,
        "invoices",
        orgId,
        null,
        [{ idempotencyKey: key, rows: rows as never[] }],
        [header.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const items = await dbHolder.current
      .select()
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, header.id));
    expect(items).toHaveLength(0);
  });

  it("invented files of 1 to 5 lines: saved total, net and VAT equal the lines and the file", async () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const rates = ["0", "6", "13", "24", "25.5"];
    for (const [currency, orgName] of [
      ["EUR", "Eur Files"],
      ["JPY", "Yen Files"],
    ]) {
      const [o] = await dbHolder.current
        .insert(organisations)
        .values({
          name: orgName,
          slug: `t-files-${currency}`,
          countryCode: "GR",
          defaultCurrency: currency,
        })
        .returning();
      getSessionMock.mockResolvedValue({
        org: { id: o.id },
        user: { id: "user-1" },
        role: "owner",
      });
      for (let f = 0; f < 12; f++) {
        const lines = Array.from({ length: 1 + next(5) }, () => ({
          quantity: (1 + next(90000) / 10000).toFixed(4),
          unitPrice: (1 + next(9000) / (currency === "JPY" ? 10 : 100)).toFixed(
            currency === "JPY" ? 0 : 2,
          ),
          taxRate: rates[next(rates.length)],
        }));
        const total = computeDocument({
          currency,
          pricesIncludeTax: false,
          lines: lines.map((l, i) => ({
            position: i + 1,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxes: [{ taxType: "vat", categoryCode: null, rate: l.taxRate }],
          })),
        }).totals.taxInclusiveTotal;
        const number = `F-${currency}-${f}`;
        const rows = lines.map((l, i) => ({
          invoiceNumber: number,
          issueDate: "2026-04-26",
          contactName: "Acme Co",
          total,
          itemName: `Line ${i + 1}`,
          ...l,
        }));
        const result = await commitFromRows(rows, {
          entityKey: "invoices",
          mapping: MAP,
        });
        const label = `${number} ${JSON.stringify(lines)} ${total}`;
        expect(result, label).toMatchObject({ created: 1, failed: 0 });
        const { header, items } = await saved(number);
        expect(sumAmounts(items.map((i) => i.lineTotal)), label).toBe(total);
        expect(header.total, label).toBe(total);
        expect(header.taxAmount, label).toBe(
          sumAmounts(items.map((i) => i.taxAmount)),
        );
        expect(sumAmounts([header.subtotal, header.taxAmount]), label).toBe(
          total,
        );
      }
    }
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });
});
