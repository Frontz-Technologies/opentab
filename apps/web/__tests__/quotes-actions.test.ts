import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  quotes,
  quoteItems,
} from "@opentab/db/schema";

// Header + item inserts must be one transaction, so a failed item leaves the
// database untouched. The trigger rejects items named FAIL_NAME.

const FAIL_NAME = "FAIL-INSERT";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createQuote, updateQuote } from "@/app/(app)/quotes/actions";

describe("quotes actions: atomic writes", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    await ctx.db.execute(
      sql.raw(`
        CREATE FUNCTION fail_quote_item() RETURNS trigger AS $$
        BEGIN
          IF NEW.name = '${FAIL_NAME}' THEN
            RAISE EXCEPTION 'injected item insert failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql
      `),
    );
    await ctx.db.execute(
      sql.raw(`
        CREATE TRIGGER fail_quote_item_trg BEFORE INSERT ON quote_item
        FOR EACH ROW EXECUTE FUNCTION fail_quote_item()
      `),
    );

    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-q-348", countryCode: "GR" })
      .returning();
    orgId = org.id;
    const [contact] = await ctx.db
      .insert(contacts)
      .values({
        orgId,
        type: "client",
        classification: "business",
        displayName: "Client",
      })
      .returning();
    contactId = contact.id;
  });

  afterAll(async () => {
    await teardown();
  });

  function ownerSession() {
    return {
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: orgId,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
        fiscalYearStart: 1,
        taxId: null,
        taxAuthority: null,
        addressLine1: null,
        addressLine2: null,
        city: null,
        postalCode: null,
        region: null,
        phone: null,
        setupCompletedSteps: [],
        isDemo: false,
      },
    };
  }

  function item(name: string, sortOrder: number, unitPrice = "10.00") {
    return { sortOrder, name, quantity: "1", unitPrice, taxRate: "0.00" };
  }

  function quoteForm(items: ReturnType<typeof item>[], contactName: string) {
    const fd = new FormData();
    fd.set("contactId", contactId);
    fd.set("issueDate", "2026-04-01");
    fd.set("currencyCode", "EUR");
    fd.set("contactName", contactName);
    fd.set("items", JSON.stringify(items));
    return fd;
  }

  async function seedDraftQuote(number: string) {
    getSessionMock.mockResolvedValue(ownerSession());
    const [quote] = await dbHolder.current
      .insert(quotes)
      .values({
        orgId,
        contactId,
        quoteNumber: number,
        issueDate: "2026-04-01",
        currencyCode: "EUR",
        contactName: "Original Name",
        subtotal: "30.00",
        total: "30.00",
      })
      .returning();
    await dbHolder.current.insert(quoteItems).values([
      {
        quoteId: quote.id,
        sortOrder: 0,
        name: "Original A",
        quantity: "1",
        unitPrice: "10.00",
        lineTotal: "10.00",
      },
      {
        quoteId: quote.id,
        sortOrder: 1,
        name: "Original B",
        quantity: "1",
        unitPrice: "20.00",
        lineTotal: "20.00",
      },
    ]);
    return quote;
  }

  async function itemNames(quoteId: string) {
    const rows = await dbHolder.current
      .select()
      .from(quoteItems)
      .where(eq(quoteItems.quoteId, quoteId));
    return rows.sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.name);
  }

  it("updateQuote replaces header and items on success", async () => {
    const quote = await seedDraftQuote("QTE-348-0001");

    const result = await updateQuote(
      quote.id,
      quoteForm([item("New 1", 0), item("New 2", 1)], "Renamed"),
    );
    expect(result.success).toBe(true);

    const [row] = await dbHolder.current
      .select()
      .from(quotes)
      .where(eq(quotes.id, quote.id));
    expect(row.contactName).toBe("Renamed");
    expect(row.total).toBe("20.00");
    expect(await itemNames(quote.id)).toEqual(["New 1", "New 2"]);
  });

  it("updateQuote leaves header and items untouched when the second item insert fails", async () => {
    const quote = await seedDraftQuote("QTE-348-0002");

    await expect(
      updateQuote(
        quote.id,
        quoteForm([item("New 1", 0), item(FAIL_NAME, 1)], "Renamed"),
      ),
    ).rejects.toThrow();

    const [row] = await dbHolder.current
      .select()
      .from(quotes)
      .where(eq(quotes.id, quote.id));
    expect(row.contactName).toBe("Original Name");
    expect(row.total).toBe("30.00");
    expect(await itemNames(quote.id)).toEqual(["Original A", "Original B"]);
  });

  it("createQuote stores header and items on success", async () => {
    getSessionMock.mockResolvedValue(ownerSession());

    const result = await createQuote(
      quoteForm([item("One", 0), item("Two", 1)], "Created OK"),
    );
    expect(result.success).toBe(true);
    if (!result.success || !result.quote) throw new Error("create failed");
    expect(await itemNames(result.quote.id)).toEqual(["One", "Two"]);
  });

  it("createQuote leaves no header row when the second item insert fails", async () => {
    getSessionMock.mockResolvedValue(ownerSession());

    await expect(
      createQuote(
        quoteForm([item("One", 0), item(FAIL_NAME, 1)], "Created Failing"),
      ),
    ).rejects.toThrow();

    const rows = await dbHolder.current
      .select()
      .from(quotes)
      .where(eq(quotes.contactName, "Created Failing"));
    expect(rows).toHaveLength(0);
  });

  it("createQuote gives its number back when the quote fails", async () => {
    getSessionMock.mockResolvedValue(ownerSession());
    const digits = (r: Awaited<ReturnType<typeof createQuote>>) => {
      if (!r.success || !r.quote) throw new Error("create failed");
      return Number(r.quote.quoteNumber.replace(/\D/g, ""));
    };

    const first = digits(
      await createQuote(quoteForm([item("One", 0)], "Number 1")),
    );
    await expect(
      createQuote(
        quoteForm([item("One", 0), item(FAIL_NAME, 1)], "Number failing"),
      ),
    ).rejects.toThrow();
    const third = digits(
      await createQuote(quoteForm([item("One", 0)], "Number 3")),
    );

    expect(third).toBe(first + 1);
  });

  // Three lines of 0.10 at 24%: one group tax of 0.07 (0.072 rounded), shared
  // as 0.03, 0.02, 0.02 -- the figures a document gets, so total 0.37.
  const small = (n: number) => ({
    sortOrder: n,
    name: `Small ${n}`,
    quantity: "1",
    unitPrice: "0.10",
    taxRate: "24.00",
  });

  async function figuresOf(quoteId: string) {
    const [row] = await dbHolder.current
      .select()
      .from(quotes)
      .where(eq(quotes.id, quoteId));
    const rows = await dbHolder.current
      .select()
      .from(quoteItems)
      .where(eq(quoteItems.quoteId, quoteId));
    rows.sort((a, b) => a.sortOrder - b.sortOrder);
    return {
      header: [row.subtotal, row.taxAmount, row.total],
      lines: rows.map((r) => [r.taxAmount, r.lineTotal]),
    };
  }
  const expected = {
    header: ["0.30", "0.07", "0.37"],
    lines: [
      ["0.03", "0.13"],
      ["0.02", "0.12"],
      ["0.02", "0.12"],
    ],
  };

  it("createQuote stores the totals a document would have", async () => {
    getSessionMock.mockResolvedValue(ownerSession());
    const result = await createQuote(
      quoteForm([small(0), small(1), small(2)], "Figures create"),
    );
    if (!result.success || !result.quote) throw new Error("create failed");
    expect(await figuresOf(result.quote.id)).toEqual(expected);
  });

  it("updateQuote stores the totals a document would have", async () => {
    const quote = await seedDraftQuote("QTE-817-0001");
    const result = await updateQuote(
      quote.id,
      quoteForm([small(0), small(1), small(2)], "Figures update"),
    );
    expect(result.success).toBe(true);
    expect(await figuresOf(quote.id)).toEqual(expected);
  });
});
