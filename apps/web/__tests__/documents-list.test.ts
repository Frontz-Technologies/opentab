import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { allDocuments } from "./helpers/all-documents";
import { createTestDb } from "@opentab/db/test-utils";
import { contacts, inboxItems } from "@opentab/db/schema";
import { insertInvoices } from "./helpers/sale-rows";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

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

describe("document list paging", () => {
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
    for (let n = 0; n < 60; n += 1) {
      await seedBill(ctx.db, orgId, {
        expenseDate: dates[n % 3],
        supplierInvoiceNumber: `EXP-${n}`,
      });
    }
    await insertInvoices(
      ctx.db,
      Array.from({ length: 60 }, (_, n) => ({
        orgId,
        contactId: contact.id,
        contactName: "Client",
        issueDate: dates[n % 3],
      })),
    );
    await ctx.db.insert(inboxItems).values([
      ...Array.from({ length: 40 }, (_, n) => ({
        direction: "purchase" as const,
        source: "mydata_received" as const,
        orgId,
        kind: "bill" as const,
        externalRef: `S-${n}`,
        amount: "10.00",
        issueDate: dates[n % 3],
      })),
      // Source rows with no issue date count on the day they were fetched (old here), so they sort last, still once each.
      ...Array.from({ length: 10 }, (_, n) => ({
        direction: "purchase" as const,
        orgId,
        kind: "bill" as const,
        externalRef: `S-NODATE-${n}`,
        source: "mailbox" as const,
        amount: "10.00",
        issueDate: null,
        fetchedAt: new Date("2020-01-01T10:00:00Z"),
      })),
    ]);
    await seedBill(ctx.db, otherOrgId, {
      supplierInvoiceNumber: "EXP-OTHER",
    });
  });

  afterAll(async () => {
    await teardown();
  });

  const keys = async (limit: number) =>
    (await allDocuments(orgId, undefined, limit)).map(
      (r) => `${r.type}:${r.id}`,
    );

  it("gives every row exactly once across pages of 25", async () => {
    const ids = await keys(25);

    expect(ids).toHaveLength(170);
    expect(new Set(ids).size).toBe(170);
  });

  it("sorts by date descending with rows that have no issue date by their fetch day", async () => {
    const rows = await allDocuments(orgId);
    const dates = rows.map((r) => r.date);

    expect(dates.slice(0, 160)).toEqual(
      [...dates.slice(0, 160)].sort().reverse(),
    );
    expect(dates.slice(160)).toEqual(Array(10).fill("2020-01-01"));
  });

  it("never shows another organisation's rows", async () => {
    const rows = await allDocuments(orgId);

    expect(rows.some((r) => r.number === "EXP-OTHER")).toBe(false);
    expect(await allDocuments(otherOrgId)).toHaveLength(1);
  });
});
