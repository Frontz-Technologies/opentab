import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { contacts, expenses, inboundDocuments } from "@opentab/db/schema";
import { insertInvoices } from "./helpers/sale-rows";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { listDocuments } from "@/lib/documents";

describe("listDocuments paging", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "list-a");
    otherOrgId = await seedOrg(ctx.db, "list-b");

    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    // Few distinct dates on purpose: most rows tie on date, so only the
    // tie-break (type, then id) keeps the pages apart.
    const dates = ["2026-03-10", "2026-03-09", "2026-03-08"];
    await ctx.db.insert(expenses).values(
      Array.from({ length: 60 }, (_, n) => ({
        orgId,
        expenseNumber: `EXP-${n}`,
        expenseDate: dates[n % 3],
      })),
    );
    await insertInvoices(
      ctx.db,
      Array.from({ length: 60 }, (_, n) => ({
        orgId,
        contactId: contact.id,
        contactName: "Client",
        issueDate: dates[n % 3],
      })),
    );
    await ctx.db.insert(inboundDocuments).values([
      ...Array.from({ length: 40 }, (_, n) => ({
        direction: "purchase" as const,
        orgId,
        countryCode: "GR",
        kind: "invoice",
        externalRef: `S-${n}`,
        amount: "10.00",
        issueDate: dates[n % 3],
      })),
      // Source rows with no issue date count on the day they were fetched (old here), so they sort last, still once each.
      ...Array.from({ length: 10 }, (_, n) => ({
        direction: "purchase" as const,
        orgId,
        countryCode: "GR",
        kind: "invoice",
        externalRef: `S-NODATE-${n}`,
        source: "mailbox",
        amount: "10.00",
        issueDate: null,
        fetchedAt: new Date("2020-01-01T10:00:00Z"),
      })),
    ]);
    await ctx.db.insert(expenses).values({
      orgId: otherOrgId,
      expenseNumber: "EXP-OTHER",
      expenseDate: "2026-03-10",
    });
  });

  afterAll(async () => {
    await teardown();
  });

  async function allPages(size: number) {
    const ids: string[] = [];
    for (let offset = 0; ; offset += size) {
      const page = await listDocuments(orgId, { limit: size, offset });
      ids.push(...page.map((r) => `${r.type}:${r.id}`));
      if (page.length < size) return ids;
    }
  }

  it("gives every row exactly once across pages of 25", async () => {
    const ids = await allPages(25);

    expect(ids).toHaveLength(170);
    expect(new Set(ids).size).toBe(170);
  });

  it("returns the same order whatever the page size", async () => {
    const whole = await listDocuments(orgId, { limit: 200 });

    expect(whole.map((r) => `${r.type}:${r.id}`)).toEqual(await allPages(7));
  });

  it("sorts by date descending with rows that have no issue date by their fetch day", async () => {
    const rows = await listDocuments(orgId, { limit: 200 });
    const dates = rows.map((r) => r.date);

    expect(dates.slice(0, 160)).toEqual(
      [...dates.slice(0, 160)].sort().reverse(),
    );
    expect(dates.slice(160)).toEqual(Array(10).fill("2020-01-01"));
  });

  it("never shows another organisation's rows", async () => {
    const rows = await listDocuments(orgId, { limit: 200 });

    expect(rows.some((r) => r.number === "EXP-OTHER")).toBe(false);
    expect(await listDocuments(otherOrgId)).toHaveLength(1);
  });

  it("treats bad paging options as the defaults", async () => {
    expect(await listDocuments(orgId, { limit: -5, offset: -1 })).toHaveLength(
      50,
    );
    expect(await listDocuments(orgId, { limit: 0 })).toEqual([]);
    expect(
      await listDocuments(orgId, { limit: Number.NaN, offset: Number.NaN }),
    ).toHaveLength(50);
  });
});
