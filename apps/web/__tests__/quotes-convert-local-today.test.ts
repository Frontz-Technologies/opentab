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
  invoices,
  QUOTE_STATUS,
} from "@opentab/db/schema";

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

import { convertToInvoice } from "@/app/(app)/quotes/actions";

describe("convertToInvoice issue date", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-local-today", countryCode: "GR" })
      .returning();
    orgId = org.id;
  });

  afterAll(async () => {
    vi.useRealTimers();
    await teardown();
  });

  it("at 00:30 Athens on 1 Jan the draft gets 1 Jan, not 31 Dec", async () => {
    const [contact] = await dbHolder.current
      .insert(contacts)
      .values({
        orgId,
        type: "client",
        classification: "business",
        displayName: "Client",
      })
      .returning();
    const [quote] = await dbHolder.current
      .insert(quotes)
      .values({
        orgId,
        contactId: contact.id,
        quoteNumber: "QTE-0001",
        status: QUOTE_STATUS.ACCEPTED,
        issueDate: "2026-12-01",
        currencyCode: "EUR",
        contactName: "Client",
      })
      .returning();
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

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
    const result = await convertToInvoice(quote.id);
    vi.useRealTimers();

    expect(result.success).toBe(true);
    const [row] = await dbHolder.current
      .select()
      .from(invoices)
      .where(eq(invoices.quoteId, quote.id));
    expect(row.issueDate).toBe("2027-01-01");
  });
});
