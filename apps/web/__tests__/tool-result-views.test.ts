import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { expenseCategories, organisations } from "@opentab/db/schema";
import { seedBill } from "./helpers/purchase-view";
import { seedMailboxSync } from "./helpers/mailbox-sync";
import { catalogueTools, runCatalogueTool } from "./helpers/tool-catalogue-db";
import { TOOL_CARDS } from "@/components/ai/tool-results";
import { registry } from "@/lib/capabilities";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  ORG_A,
  type TestDb,
} from "./helpers/tool-catalogue-db";

// Some tools read the global db; point it at the same PGlite database.
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

// A tool that renames or drops a field fails here, not in a user's chat.
/** A report that takes a period gets one; a report without one gets nothing. */
const inputFor = (name: string) =>
  "period" in registry.get(name)!.input.shape ? { period: "this_year" } : {};

describe("result card contract", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    dbHolder.current = db;
    const c = await addContact(db, ORG_A, "Client");
    await addInvoice(db, {
      orgId: ORG_A,
      contactId: c,
      issueDate: "2026-07-01",
      status: S.SENT,
      total: "120.00",
      dueDate: "2026-07-10",
    });
    // Rows for the list fields of the cards: a categorised expense, an
    // expense with a problem (no receipt), a connector, a registered business.
    await db
      .update(organisations)
      .set({
        countryCode: "GR",
        vatRegistered: true,
        taxSettings: {
          entityType: "freelancer",
          efkaCategory: 3,
        },
      })
      .where(eq(organisations.id, ORG_A));
    const [category] = await db
      .insert(expenseCategories)
      .values({
        orgId: ORG_A,
        groupCode: "software",
        code: "sw",
        name: "Software",
      })
      .returning();
    await seedBill(db, ORG_A, { categoryId: category.id });
    await seedBill(db, ORG_A, {});
    // A bill whose paper has no number: the outputs carry null.
    await seedBill(db, ORG_A, { supplierInvoiceNumber: "" });
    await seedMailboxSync(db, ORG_A, {
      lastSuccessAt: new Date("2026-07-14T12:00:00Z"),
    });
  });

  afterAll(async () => {
    await teardown();
  });

  it("only names tools that exist", () => {
    const names = new Set(catalogueTools.map((t) => t.name));
    for (const name of Object.keys(TOOL_CARDS)) expect(names).toContain(name);
  });

  const withCard = catalogueTools.map((t) => t.name);

  it("has a card view for every tool in the catalogue", () => {
    const missing = withCard.filter((name) => !Object.hasOwn(TOOL_CARDS, name));
    expect(missing).toEqual([]);
  });

  it.each([
    ["get_expense_breakdown", "categories"],
    ["list_expense_exceptions", "expenses"],
    ["get_sync_status", "connectors"],
  ])(
    "%s has rows in %s, so the card reads real row fields",
    async (name, key) => {
      const output = await runCatalogueTool(
        name,
        ctxFor(db, ORG_A),
        inputFor(name),
      );
      expect((output as Record<string, unknown[]>)[key].length).toBeGreaterThan(
        0,
      );
      expect(TOOL_CARDS[name].view.safeParse(output).success).toBe(true);
    },
  );

  it.each([
    ["get_vat_position", "figures"],
    ["get_tax_set_aside", "scenarios"],
  ])(
    "%s has %s, so the card reads the real figure fields",
    async (name, key) => {
      const output = await runCatalogueTool(
        name,
        ctxFor(db, ORG_A),
        inputFor(name),
      );
      expect((output as Record<string, unknown>)[key]).not.toBeNull();
      expect(TOOL_CARDS[name].view.safeParse(output).success).toBe(true);
    },
  );

  it.each(withCard)("%s output parses with its card view", async (name) => {
    const output = await runCatalogueTool(
      name,
      ctxFor(db, ORG_A),
      inputFor(name),
    );
    expect(TOOL_CARDS[name].view.safeParse(output).success).toBe(true);
  });
});
