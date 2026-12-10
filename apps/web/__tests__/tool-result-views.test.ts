import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  connectorSyncStates,
  expenseCategories,
  mailboxAccounts,
  organisations,
} from "@opentab/db/schema";
import { seedExpense } from "./helpers/documents-fixtures";
import { catalogueTools, runCatalogueTool } from "@/lib/tool-catalogue";
import { TOOL_CARDS } from "@/components/ai/tool-results";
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
          isFirstYear: false,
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
    await seedExpense(db, ORG_A, { categoryId: category.id });
    await seedExpense(db, ORG_A, {});
    const [mailbox] = await db
      .insert(mailboxAccounts)
      .values({
        orgId: ORG_A,
        preset: "custom",
        host: "imap.example.test",
        port: 993,
        username: "box-user",
        passwordEncrypted: "encrypted-secret",
      })
      .returning({ id: mailboxAccounts.id });
    await db.insert(connectorSyncStates).values({
      orgId: ORG_A,
      connector: `mailbox:${mailbox.id}`,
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
      const output = await runCatalogueTool(name, ctxFor(db, ORG_A), {
        period: "this_year",
      });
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
      const output = await runCatalogueTool(name, ctxFor(db, ORG_A), {
        period: "this_year",
      });
      expect((output as Record<string, unknown>)[key]).not.toBeNull();
      expect(TOOL_CARDS[name].view.safeParse(output).success).toBe(true);
    },
  );

  it.each(withCard)("%s output parses with its card view", async (name) => {
    const output = await runCatalogueTool(name, ctxFor(db, ORG_A), {
      period: "this_year",
    });
    expect(TOOL_CARDS[name].view.safeParse(output).success).toBe(true);
  });
});
