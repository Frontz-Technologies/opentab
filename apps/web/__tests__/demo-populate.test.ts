import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
import { eq, and } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  products,
  expenses,
  expenseCategories,
  contactIdentifiers,
  documents,
  documentLinks,
  payments,
} from "@opentab/db/schema";
import { clearOrgData, populateOrgDemo } from "../lib/demo/populate";
import { seedDemoPurchases } from "../lib/demo/populate-purchases";
import { CLIENTS, DEMO_ORG, SUPPLIERS } from "../lib/demo/data-pool";

describe("populateOrgDemo count invariant", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;
  });

  afterAll(async () => {
    await teardown();
  });

  it("actual row counts match declared PopulateResult for every seeded entity", async () => {
    const [org] = await db
      .insert(organisations)
      .values({
        name: DEMO_ORG.name,
        slug: `${DEMO_ORG.slug}-count-invariant`,
        countryCode: DEMO_ORG.countryCode,
        defaultCurrency: DEMO_ORG.defaultCurrency,
      })
      .returning();

    const result = await populateOrgDemo(db, org.id);

    const contactRows = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.orgId, org.id));
    const productRows = await db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.orgId, org.id));
    const invoiceRows = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.orgId, org.id), eq(documents.kind, "invoice")));
    const purchases = await db
      .select()
      .from(documents)
      .where(
        and(eq(documents.orgId, org.id), eq(documents.direction, "purchase")),
      );
    expect(contactRows.length).toBe(result.contactCount);
    // Every demo contact that has a tax ID has it as an identifier row.
    const taxIds = await db
      .select({ id: contactIdentifiers.id })
      .from(contactIdentifiers)
      .where(eq(contactIdentifiers.orgId, org.id));
    expect(taxIds.length).toBe(
      [...CLIENTS, ...SUPPLIERS].filter((c) => c.vat).length,
    );
    expect(taxIds.length).toBeGreaterThan(0);
    expect(productRows.length).toBe(result.productCount);
    expect(invoiceRows.length).toBe(result.invoiceCount);
    const bills = purchases.filter((d) => d.kind === "bill");
    const credits = purchases.filter((d) => d.kind === "supplier_credit");
    expect(bills.length).toBe(result.billCount);
    expect(bills.length).toBeGreaterThan(0);
    expect(credits.length).toBe(1);
    expect(purchases.every((d) => d.status === "booked")).toBe(true);
    expect(purchases.every((d) => d.categoryId)).toBe(true);
    expect(await db.select().from(expenses)).toEqual([]);

    const today = new Date().toISOString().slice(0, 10);
    const paid = bills.filter((d) => Number(d.paidTotal) > 0);
    expect(paid.length).toBeGreaterThan(0);
    expect(paid.every((d) => d.paidTotal === d.payableTotal)).toBe(true);
    expect(
      bills.some(
        (d) =>
          d.paidTotal === "0.00" && d.dueDate !== null && d.dueDate < today,
      ),
    ).toBe(true);
    expect(bills.some((d) => d.currencyCode === "USD")).toBe(true);

    const [link] = await db
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.fromDocumentId, credits[0].id));
    expect(link).toMatchObject({ type: "credits" });
    expect(link.amount).not.toBeNull();

    // A reset leaves nothing of it.
    await clearOrgData(db, org.id);
    for (const table of [documents, payments, documentLinks]) {
      expect(
        await db.select().from(table).where(eq(table.orgId, org.id)),
      ).toEqual([]);
    }
  });

  it.each([
    ["suppliers", [], [{ id: "c", code: "c", groupCode: "g" }]],
    ["categories", [{ id: "s" }], []],
  ])("fails loudly with no %s", async (name, suppliers, categories) => {
    await expect(
      seedDemoPurchases(db, "org", suppliers as never, categories, {
        rng: null as never,
        today: new Date(),
      }),
    ).rejects.toThrow(name);
  });

  it("seeds expense categories as a side effect (fixes zero-expenses bug)", async () => {
    const [org] = await db
      .insert(organisations)
      .values({
        name: DEMO_ORG.name,
        slug: `${DEMO_ORG.slug}-cat-seed`,
        countryCode: DEMO_ORG.countryCode,
        defaultCurrency: DEMO_ORG.defaultCurrency,
      })
      .returning();

    await populateOrgDemo(db, org.id);

    const cats = await db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.orgId, org.id));
    // GR pack defines 20 categories (see apps/web/lib/expenses/category-seed.ts).
    expect(cats.length).toBeGreaterThanOrEqual(20);
  });
});
