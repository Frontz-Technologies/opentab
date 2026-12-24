import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  creditNotes,
  creditNoteItems,
} from "@opentab/db/schema";

// A credit note line with an empty, missing or unreadable quantity, price or
// rate is refused and nothing is saved. Zero is a value only when sent.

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
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// Nothing here may reach a tax system.
vi.mock("@/lib/country/submit-credit-note", () => ({
  submitCreditNoteThroughPlugins: vi.fn(),
}));

import {
  createCreditNote,
  updateCreditNote,
} from "@/app/(app)/credit-notes/actions";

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

describe("credit note lines are checked strictly", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-cn-951", countryCode: "GR" })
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
        taxId: null,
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

  function form(items: unknown[], issueDate = "2026-04-01") {
    const fd = new FormData();
    fd.set("contactId", contactId);
    fd.set("issueDate", issueDate);
    fd.set("currencyCode", "EUR");
    fd.set("contactName", "Client");
    fd.set("reason", "return");
    fd.set("items", JSON.stringify(items));
    return fd;
  }

  const saved = async () =>
    (await dbHolder.current.select().from(creditNotes)).length;

  it.each(FIELDS.flatMap((f) => BAD.map(([why, v]) => [f, why, v] as const)))(
    "createCreditNote refuses %s %s and saves nothing",
    async (field, _why, value) => {
      const before = await saved();
      const result = await createCreditNote(
        form([line(), line({ sortOrder: 1, [field]: value })]),
      );
      expect(result.success).toBe(false);
      expect(JSON.stringify((result as { error: unknown }).error)).toContain(
        "number_invalid",
      );
      expect(await saved()).toBe(before);
    },
  );

  it("refuses a blank date and saves nothing", async () => {
    const before = await saved();
    const result = await createCreditNote(form([line()], ""));
    expect(result.success).toBe(false);
    expect(JSON.stringify((result as { error: unknown }).error)).toContain(
      "issueDate",
    );
    expect(await saved()).toBe(before);
  });

  it("updateCreditNote refuses an empty rate and keeps the old lines", async () => {
    const [cn] = await dbHolder.current
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        issueDate: "2026-04-01",
        currencyCode: "EUR",
        contactName: "Client",
        reason: "return",
      })
      .returning();
    await dbHolder.current.insert(creditNoteItems).values({
      creditNoteId: cn.id,
      sortOrder: 0,
      name: "Old",
      unitPrice: "5",
    });
    const result = await updateCreditNote(cn.id, form([line({ taxRate: "" })]));
    expect(result.success).toBe(false);
    const rows = await dbHolder.current
      .select()
      .from(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, cn.id));
    expect(rows.map((r) => r.name)).toEqual(["Old"]);
  });

  it("keeps a typed 0 as 0: a 0% line, a free line", async () => {
    const result = await createCreditNote(
      form([line({ taxRate: "0" }), line({ sortOrder: 1, unitPrice: 0 })]),
    );
    expect(result.success).toBe(true);
    const created = (result as { creditNote: { id: string; total: string } })
      .creditNote;
    expect(created.total).toBe("200.00");
    const rows = await dbHolder.current
      .select()
      .from(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, created.id));
    const byOrder = rows.sort((a, b) => a.sortOrder - b.sortOrder);
    expect(byOrder.map((r) => Number(r.taxRate))).toEqual([0, 24]);
    expect(Number(byOrder[1].unitPrice)).toBe(0);
  });
});
