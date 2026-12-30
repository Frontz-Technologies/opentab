import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  quotes,
  quoteItems,
  invoiceItems,
  QUOTE_STATUS,
} from "@opentab/db/schema";

// A quote line with an empty, missing or unreadable quantity, price or rate is
// refused and nothing is saved. Zero is a value only when someone sent it.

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
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  createQuote,
  updateQuote,
  convertToInvoice,
} from "@/app/(app)/quotes/actions";

const FIELDS = ["quantity", "unitPrice", "taxRate"] as const;
const BAD: Array<[string, unknown]> = [
  ["missing", undefined],
  ["empty", ""],
  ["blank", " "],
  ["null", null],
  ["text", "abc"],
  ["negative", "-5"],
  ["too many decimals", "0.99751"],
  ["a boolean", false],
];

describe("quote lines are checked strictly", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-q-951", countryCode: "GR" })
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
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: orgId,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
      },
    });
  });

  afterAll(async () => {
    await teardown();
  });

  const line = (over: Record<string, unknown> = {}) => ({
    sortOrder: 0,
    name: "Work",
    quantity: "2",
    unitPrice: "100",
    taxRate: "24",
    ...over,
  });

  function form(items: unknown[], inclusive = false) {
    const fd = new FormData();
    fd.set("usesInclusiveTax", String(inclusive));
    fd.set("contactId", contactId);
    fd.set("issueDate", "2026-04-01");
    fd.set("currencyCode", "EUR");
    fd.set("contactName", "Client");
    fd.set("items", JSON.stringify(items));
    return fd;
  }

  const savedQuotes = async () =>
    (await dbHolder.current.select().from(quotes)).length;

  it.each(FIELDS.flatMap((f) => BAD.map(([why, v]) => [f, why, v] as const)))(
    "createQuote refuses %s %s and saves nothing",
    async (field, _why, value) => {
      const before = await savedQuotes();
      const result = await createQuote(
        form([line(), line({ sortOrder: 1, [field]: value })]),
      );
      expect(result.success).toBe(false);
      expect(JSON.stringify((result as { error: unknown }).error)).toContain(
        "number_invalid",
      );
      expect(await savedQuotes()).toBe(before);
    },
  );

  it.each(FIELDS.flatMap((f) => BAD.map(([why, v]) => [f, why, v] as const)))(
    "updateQuote refuses %s %s and keeps the old lines",
    async (field, _why, value) => {
      const [quote] = await dbHolder.current
        .insert(quotes)
        .values({
          orgId,
          contactId,
          quoteNumber: `QTE-951-U-${crypto.randomUUID().slice(0, 8)}`,
          issueDate: "2026-04-01",
          currencyCode: "EUR",
          contactName: "Client",
        })
        .returning();
      await dbHolder.current.insert(quoteItems).values({
        quoteId: quote.id,
        sortOrder: 0,
        name: "Old",
        unitPrice: "5",
      });
      const result = await updateQuote(
        quote.id,
        form([line({ [field]: value })]),
      );
      expect(result.success).toBe(false);
      const rows = await dbHolder.current
        .select()
        .from(quoteItems)
        .where(eq(quoteItems.quoteId, quote.id));
      expect(rows.map((r) => r.name)).toEqual(["Old"]);
    },
  );

  it("keeps a typed 0 as 0: a 0% line, a free line", async () => {
    const result = await createQuote(
      form([line({ taxRate: "0" }), line({ sortOrder: 1, unitPrice: 0 })]),
    );
    expect(result.success).toBe(true);
    const created = (result as { quote: { id: string; total: string } }).quote;
    expect(created.total).toBe("200.00");
    const rows = await dbHolder.current
      .select()
      .from(quoteItems)
      .where(eq(quoteItems.quoteId, created.id));
    const byOrder = rows.sort((a, b) => a.sortOrder - b.sortOrder);
    expect(byOrder.map((r) => Number(r.taxRate))).toEqual([0, 24]);
    expect(Number(byOrder[1].unitPrice)).toBe(0);
  });

  it("createQuote keeps the prices inclusive of VAT when asked", async () => {
    const result = await createQuote(
      form([line({ quantity: "1", unitPrice: "124" })], true),
    );
    expect(result.success).toBe(true);
    const created = (result as { quote: { id: string } }).quote;
    const [saved] = await dbHolder.current
      .select()
      .from(quotes)
      .where(eq(quotes.id, created.id));
    // 124 already holds 24% VAT: 100 net plus 24 VAT.
    expect(saved.usesInclusiveTax).toBe(true);
    expect(saved.total).toBe("124.00");
    expect(saved.subtotal).toBe("100.00");
    expect(saved.taxAmount).toBe("24.00");
    const [row] = await dbHolder.current
      .select()
      .from(quoteItems)
      .where(eq(quoteItems.quoteId, created.id));
    expect(row.lineTotal).toBe("124.00");
  });

  it("a saved 0% quote converts to an invoice at 0%", async () => {
    const result = await createQuote(form([line({ taxRate: "0" })]));
    const created = (result as { quote: { id: string } }).quote;
    await dbHolder.current
      .update(quotes)
      .set({ status: QUOTE_STATUS.ACCEPTED })
      .where(eq(quotes.id, created.id));
    const converted = await convertToInvoice(created.id);
    expect(converted.success).toBe(true);
    const rows = await dbHolder.current
      .select()
      .from(invoiceItems)
      .where(
        eq(
          invoiceItems.invoiceId,
          (converted as { invoiceId: string }).invoiceId,
        ),
      );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].taxRate)).toBe(0);
    expect(Number(rows[0].quantity)).toBe(2);
    expect(rows[0].lineTotal).toBe("200.00");
  });
});
