import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import { validateRows } from "@/lib/import/core/validator";
import { invoicesImporter } from "@/lib/import/importers/invoices";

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
      .values({ name: "T", slug: "t-validation", countryCode: "GR" })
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
