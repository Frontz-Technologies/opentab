import { writeBill } from "@/lib/import/bills/write";
import { loadContactIndex } from "@/lib/import/sales/contacts";
import { createBill } from "@/lib/books";
import { asApp } from "../books/writer-fixtures";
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
import { contacts, documents, organisations } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";
import { seedSaleDocument } from "../helpers/sale-document-fixtures";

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
    timeZone: "UTC",
    countryCode: "CH",
    defaultCurrency: "EUR",
  });
});
afterAll(() => teardown());

beforeEach(async () => {
  await db.delete(documents);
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

/** A bill whose rate was looked up while the company used `base`. */
const billPricedIn = (base: string) =>
  asApp(db as never, ORG, (tx) =>
    createBill(tx, {
      document: {
        rateBase: base,
        orgId: ORG,
        kind: "bill",
        origin: "manual",
        counterpartyName: "Acme",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        content: {
          mode: "computed",
          lines: [{ name: "Rent", quantity: "1", unitPrice: "10", taxes: [] }],
        },
      },
    }),
  );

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
    ["one bill", async () => billPricedIn("EUR")],
  ])("refuses a currency change with %s", async (_name, seed) => {
    await seed();
    const r = await save("USD", { phone: "66" });
    expect(r).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [
          { path: "defaultCurrency", message: "company_currency_locked" },
        ],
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

  it("does not save a bill priced in the currency the company had before", async () => {
    await db
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, ORG));
    await expect(billPricedIn("EUR")).rejects.toThrow("currency changed");
    expect(await db.select().from(documents)).toHaveLength(0);
  });

  it.each(["draft", "sent", "deleted"])(
    "a quote alone locks the currency (%s)",
    async (state) => {
      const [client] = await db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Fictional Client" })
        .returning();
      const run = async (name: string, input: unknown) => {
        const r = await execute(name, input, ctxFor(db));
        expect(r.ok, JSON.stringify(r)).toBe(true);
        return (r as { data: { id: string } }).data;
      };
      const quote = await run("create_quote", {
        issueDate: "2026-03-10",
        validUntil: "2026-04-10",
        currencyCode: "EUR",
        // A typed rate: the lookup would open its own tenant scope.
        exchangeRate: "1",
        contactId: client.id,
        lines: [{ name: "Work", quantity: "1", unitPrice: "100", taxes: [] }],
      });
      if (state === "sent") await run("send_quote", { id: quote.id });
      if (state === "deleted") await run("delete_quote", { id: quote.id });

      const [stored] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, quote.id));
      expect(stored).toMatchObject({
        kind: "quote",
        status: state === "sent" ? "sent" : "draft",
        deletedAt: state === "deleted" ? expect.any(Date) : null,
      });
      expect(await save("USD")).toMatchObject({
        ok: false,
        error: { issues: [{ message: "company_currency_locked" }] },
      });
      expect((await row(ORG)).defaultCurrency).toBe("EUR");
    },
  );
});

it("does not import a bill priced in the currency the company had before", async () => {
  await expect(
    asApp(db as never, ORG, async (tx) =>
      writeBill(
        tx,
        ORG,
        {
          expenseDate: "2026-03-10",
          supplierName: "Acme",
          total: "10.00",
          currencyCode: "USD",
          __exchangeRate: "0.9",
          __rateBase: "GBP",
        },
        "row-1",
        await loadContactIndex(tx, ORG),
      ),
    ),
  ).rejects.toThrow("currency changed");
});
