import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";
import { validateRows } from "@/lib/import/core/validator";
import { invoicesImporter } from "@/lib/import/importers/invoices";
import { createDocumentOnce } from "@/lib/books";
import { saleAmounts } from "@/lib/import/sales/amounts";
import { groupSaleRows } from "@/lib/import/sales/group";
import { saleDocument } from "@/lib/import/sales/input";
import { saleRefusal } from "@/lib/import/sales/refusal";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async (_d: Date, from: string) => {
    if (from === "USD") return { rate: 0.92 };
    throw new Error("no rate");
  }),
}));

import { resolveRates } from "@/lib/import";

const texts = {
  missing: (field: string) => `${field}: the amount is missing`,
  ambiguous: (field: string, value: string) =>
    `${field}: "${value}" is ambiguous`,
  unreadable: (field: string, value: string) =>
    `${field}: "${value}" is not an amount`,
  tooHigh: (field: string, value: string, max: number) =>
    `${field}: "${value}" is more than ${max}`,
  lineTotalTooHigh: (value: string, max: number) =>
    `lineTotal: "${value}" is more than ${max}`,
  nameTooLong: (max: number) => `name is longer than ${max}`,
  invalidDate: () => "invalid date",
  textTooLong: (max: number) => `longer than ${max}`,
  taxExceedsTotal: () => "tax is more than the total",
};

const goodRow = {
  issueDate: "2026-04-26",
  contactName: "Acme Co",
  itemName: "Hours",
  quantity: "1",
  unitPrice: "10.00",
  taxRate: "24",
  total: "10.00",
};

function mapping(row: Record<string, string>) {
  return Object.fromEntries(Object.keys(row).map((k) => [k, k]));
}

function run(row: Record<string, string>) {
  return validateRows(
    [row],
    mapping(row),
    invoicesImporter,
    "org-1",
    "us",
    texts,
  )[0];
}

describe("the import checks refuse bad values before the new code sees them", () => {
  it("blocks a row with a negative quantity", () => {
    expect(run({ ...goodRow, quantity: "-1" }).kind).toBe("blocked");
  });

  it("blocks a row with a negative unit price", () => {
    expect(run({ ...goodRow, unitPrice: "-5.00" }).kind).toBe("blocked");
  });

  it("blocks a row with an empty taxRate, never reading it as 0", () => {
    const row: Record<string, string> = { ...goodRow, taxRate: "" };
    const r = run(row);
    expect(r.kind).toBe("blocked");
    if (r.kind === "blocked")
      expect(r.messages).toContain(texts.missing("taxRate"));
  });

  it("does not block a good row", () => {
    expect(run({ ...goodRow }).kind).toBe("ok");
  });
});

const noRate = (c: string, b: string, d: string) => `${c} ${b} ${d}`;
const ok = (rowNumber: number, currencyCode?: string) => ({
  kind: "ok" as const,
  rowNumber,
  idempotencyKey: "k",
  data: { issueDate: "2026-04-26", currencyCode } as Record<string, unknown>,
});

describe("resolveRates refuses an unknown currency", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values(testOrg({ name: "T", slug: "t-validation", countryCode: "GR" }))
      .returning();
    orgId = org.id;
  });
  afterAll(async () => teardown());

  it("blocks a row whose currency has no rate, keeping the file values", async () => {
    const [r] = await resolveRates(
      orgId,
      [ok(2, "XXQ")],
      [{ c: "a" }],
      "issueDate",
      noRate,
    );
    expect(r).toMatchObject({ kind: "blocked", raw: { c: "a" } });
  });

  it("does not block a good row", async () => {
    const [r] = await resolveRates(
      orgId,
      [ok(2, "EUR")],
      [{ c: "a" }],
      "issueDate",
      noRate,
    );
    expect(r).toMatchObject({
      kind: "ok",
      data: { currencyCode: "EUR", __exchangeRate: "1.000000" },
    });
  });
});

describe("saleRefusal names the bad date or quantity the writer found", () => {
  let teardown: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let orgId: string;
  let contactId: string;
  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
    const [org] = await db
      .insert(organisations)
      .values(
        testOrg({ name: "T", slug: "t-sales-refusal", countryCode: "GR" }),
      )
      .returning();
    orgId = org.id;
    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Acme Co" })
      .returning();
    contactId = contact.id;
  });
  afterAll(async () => teardown());

  function groupOf(
    rows: Record<string, unknown>[],
    rowNumbers: number[],
  ): ReturnType<typeof groupSaleRows>[number] {
    return groupSaleRows(
      rows.map((data, i) => ({ rowNumber: rowNumbers[i], data })),
      "invoiceNumber",
    )[0];
  }

  function amountsFor(group: ReturnType<typeof groupSaleRows>[number]) {
    const result = saleAmounts(
      group.lines.map((line) => ({
        quantity: String(line.quantity),
        unitPrice: String(line.unitPrice),
        taxRate: String(line.taxRate),
      })),
      String(group.header.total),
      "EUR",
      false,
    );
    if (!result.ok) throw new Error("does not fit");
    return result.lines;
  }

  async function refusalOf(
    group: ReturnType<typeof groupSaleRows>[number],
  ): Promise<ReturnType<typeof saleRefusal>> {
    const input = saleDocument({
      orgId,
      kind: "invoice",
      group,
      amounts: amountsFor(group),
      contactId,
      exchangeRate: "1",
      pricesIncludeTax: false,
      key: `key-${group.rowNumbers.join("-")}`,
    });
    try {
      await createDocumentOnce(db, input);
      throw new Error("expected the writer to refuse");
    } catch (e) {
      return saleRefusal(e, group);
    }
  }

  const HEAD = {
    contactName: "Acme Co",
    issueDate: "2026-04-26",
    currencyCode: "EUR",
    itemName: "Hours",
    quantity: "1",
    unitPrice: "10.00",
    taxRate: "24",
  };

  it("names the row of a numbered group whose due date is before the issue date", async () => {
    const group = groupOf(
      [
        {
          ...HEAD,
          invoiceNumber: "INV-1",
          dueDate: "2026-04-01",
          total: "12.40",
        },
      ],
      [7],
    );
    const refusal = await refusalOf(group);
    expect(refusal?.key).toBe("errorDueBeforeIssue");
    expect(refusal?.values).toEqual({ row: "7" });
  });

  it("names the row of a group without a number whose due date is before the issue date", async () => {
    const group = groupOf(
      [{ ...HEAD, dueDate: "2026-04-01", total: "12.40" }],
      [3],
    );
    const refusal = await refusalOf(group);
    expect(refusal?.key).toBe("errorDueBeforeIssue");
    expect(refusal?.values).toEqual({ row: "3" });
  });

  it("names the file row of the zero-quantity line", async () => {
    const group = groupOf(
      [
        {
          ...HEAD,
          invoiceNumber: "INV-2",
          total: "12.40",
        },
        {
          ...HEAD,
          invoiceNumber: "INV-2",
          itemName: "Extra",
          quantity: "0",
          unitPrice: "10.00",
          total: "12.40",
        },
      ],
      [5, 6],
    );
    const refusal = await refusalOf(group);
    expect(refusal?.key).toBe("errorQuantityNotPositive");
    expect(refusal?.values).toEqual({ row: "6" });
  });
});
