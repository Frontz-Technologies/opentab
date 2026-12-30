import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { documents, expenses, organisations } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";
import { seedSaleDocument } from "../helpers/sale-document-fixtures";
import { insertDraftExpense, prepareDraftExpense } from "@/lib/expenses";

const OTHER = "22222222-2222-4222-8222-222222222222";
const execute = createExecutor(registry);

let db: Db;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db.insert(organisations).values({
    id: OTHER,
    name: "Other",
    slug: "other",
    defaultCurrency: "EUR",
  });
});
afterAll(() => teardown());

beforeEach(async () => {
  await db.delete(documents);
  await db.delete(expenses);
  for (const id of [ORG, OTHER]) {
    await db
      .update(organisations)
      .set({ name: "Acme", defaultCurrency: "EUR", phone: null })
      .where(eq(organisations.id, id));
  }
});

const save = (currency: string, extra = {}) =>
  execute(
    "update_organisation_settings",
    { name: "Acme", defaultCurrency: currency, ...extra },
    ctxFor(db),
  );

const row = async (id: string) =>
  (await db.select().from(organisations).where(eq(organisations.id, id)))[0];

const addExpense = () =>
  db.insert(expenses).values({
    orgId: ORG,
    expenseNumber: "E-1",
    expenseDate: "2026-03-10",
    total: "10.00",
    subtotal: "10.00",
    taxAmount: "0.00",
  });

describe("default currency lock", () => {
  it.each([
    ["one issued invoice", async () => seedSaleDocument(db as never, ORG)],
    [
      "one draft invoice",
      async () =>
        seedSaleDocument(db as never, ORG, { status: "draft", number: null }),
    ],
    [
      "one deleted draft",
      async () =>
        seedSaleDocument(db as never, ORG, {
          status: "draft",
          number: null,
          deletedAt: new Date(),
        }),
    ],
    ["one expense", async () => addExpense()],
  ])("refuses a currency change with %s", async (_name, seed) => {
    await seed();
    const r = await save("USD", { phone: "66" });
    expect(r).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: "defaultCurrency", message: "currency_locked" }],
      },
    });
    expect(await row(ORG)).toMatchObject({
      defaultCurrency: "EUR",
      phone: null,
    });
  });

  it("changes the currency when there are no records", async () => {
    const r = await save("USD");
    expect(r.ok).toBe(true);
    expect((await row(ORG)).defaultCurrency).toBe("USD");
  });

  it("saves other fields with the same currency when records exist", async () => {
    await seedSaleDocument(db as never, ORG);
    const r = await save("EUR", { phone: "66" });
    expect(r.ok).toBe(true);
    expect((await row(ORG)).phone).toBe("66");
  });

  it("accepts a call without defaultCurrency when records exist", async () => {
    await seedSaleDocument(db as never, ORG);
    const r = await execute(
      "update_organisation_settings",
      { phone: "77" },
      ctxFor(db),
    );
    expect(r.ok).toBe(true);
    expect((await row(ORG)).phone).toBe("77");
  });

  it("changes the currency when only other-org records exist", async () => {
    await seedSaleDocument(db as never, OTHER);
    const r = await save("USD");
    expect(r.ok).toBe(true);
    expect((await row(ORG)).defaultCurrency).toBe("USD");
  });

  it("does not insert an expense priced in the currency the company had before", async () => {
    const input = {
      expenseDate: "2026-03-10",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      supplierInvoiceNumber: "",
      contactName: "",
      contactVatNumber: "",
      description: "",
      notes: "",
      items: [
        {
          name: "Item",
          description: "",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0",
          sortOrder: 0,
        },
      ],
    };
    const prepared = await prepareDraftExpense(db, ORG, input);
    await db
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, ORG));
    await expect(insertDraftExpense(db, ORG, prepared)).rejects.toThrow(
      "currency changed",
    );
    expect(await db.select().from(expenses)).toHaveLength(0);
  });
});
