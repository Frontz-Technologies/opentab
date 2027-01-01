import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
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

import { type SearchOptions } from "@/lib/inbox";
import { searchDocuments } from "./helpers/inbox-readers";

const DATES = ["2026-03-10", "2026-03-09", "2026-03-08"];
const record = {
  direction: "purchase" as const,
  source: "mydata_received" as const,
  kind: "bill" as const,
  amount: "10.00",
};

describe("search paging over records with and without a date", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "paging");

    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    for (let n = 0; n < 60; n += 1) {
      await seedBill(ctx.db, orgId, {
        expenseDate: DATES[n % 3],
        supplierInvoiceNumber: `EXP-${n}`,
      });
    }
    await insertInvoices(
      ctx.db,
      Array.from({ length: 60 }, (_, n) => ({
        orgId,
        contactId: contact.id,
        contactName: "Client",
        issueDate: DATES[n % 3],
      })),
    );
    const numbered = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, n) => ({
        ...record,
        orgId,
        externalRef: `${prefix}-${n}`,
        documentNumber: `${prefix}-${n}`,
      }));
    await ctx.db.insert(inboxItems).values([
      ...numbered(30, "DATED").map((r, n) => ({
        ...r,
        issueDate: DATES[n % 3],
      })),
      // No document date: these count on the day of their mail.
      ...numbered(10, "MAILED").map((r) => ({
        ...r,
        source: "mailbox" as const,
        issueDate: null,
        rawPayloadJson: { mail: { date: "2025-06-15" } },
        fetchedAt: new Date("2026-03-09T10:00:00Z"),
      })),
      // A tax office record without a date counts on its fetch day too.
      ...numbered(10, "OFFICE").map((r) => ({
        ...r,
        source: "mydata_received" as const,
        issueDate: null,
        fetchedAt: new Date("2019-05-05T10:00:00Z"),
      })),
      // No document or mail date: these count on the day they were fetched.
      ...numbered(10, "FETCHED").map((r) => ({
        ...r,
        source: "mailbox" as const,
        issueDate: null,
        fetchedAt: new Date("2020-01-01T10:00:00Z"),
      })),
    ]);
  });

  afterAll(async () => {
    await teardown();
  });

  /** Every page to the end; a cursor that comes twice fails instead of looping. */
  async function all(options: SearchOptions) {
    const rows: { key: string; number: string | null; day: string }[] = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (;;) {
      const page = await searchDocuments(orgId, { ...options, cursor });
      if (!page.ok) throw new Error(page.reason);
      rows.push(
        ...page.documents.map((d) => ({
          key: `${d.type}:${d.id}`,
          number: d.number,
          day: `${d.date} ${d.dateBasis}`,
        })),
      );
      if (!page.nextCursor) return rows;
      if (seen.has(page.nextCursor)) throw new Error("a cursor came twice");
      seen.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }

  const prefixes = (rows: { number: string | null }[]) =>
    rows.map((r) => r.number?.split("-")[0]);

  it("returns every document exactly once, then ends", async () => {
    const keys = (await all({ limit: 7 })).map((r) => r.key);

    expect(keys).toHaveLength(180);
    expect(new Set(keys).size).toBe(180);
  });

  it("returns the same order whatever the page size", async () => {
    const whole = await all({ limit: 200 });

    for (const limit of [1, 3, 7, 25]) {
      expect(await all({ limit })).toEqual(whole);
    }
  });

  it("orders a record without a date by the day of its mail, else its fetch", async () => {
    const rows = prefixes(await all({ limit: 200 }));

    expect(rows.slice(150, 160)).toEqual(Array(10).fill("MAILED"));
    expect(rows.slice(160, 170)).toEqual(Array(10).fill("FETCHED"));
    expect(rows.slice(170)).toEqual(Array(10).fill("OFFICE"));
  });

  it("filters a record without a date on the same day it is ordered by", async () => {
    const mailed = await all({
      limit: 3,
      from: "2025-06-15",
      to: "2025-06-15",
    });
    const fetched = await all({
      limit: 3,
      from: "2020-01-01",
      to: "2020-01-01",
    });
    const office = await all({ limit: 3, to: "2019-05-05" });
    expect(prefixes(office)).toEqual(Array(10).fill("OFFICE"));
    // Each row says what its day is.
    const days = (rows: { day: string }[]) => [
      ...new Set(rows.map((r) => r.day)),
    ];
    expect(days(mailed)).toEqual(["2025-06-15 mail"]);
    expect(days(fetched)).toEqual(["2020-01-01 fetched"]);
    expect(days(office)).toEqual(["2019-05-05 fetched"]);
    // MAILED was fetched on the 9th, but its mail is from 2025.
    const march = await all({ limit: 7, from: "2026-03-08", to: "2026-03-10" });

    expect(prefixes(mailed)).toEqual(Array(10).fill("MAILED"));
    expect(prefixes(fetched)).toEqual(Array(10).fill("FETCHED"));
    expect(march).toHaveLength(150);
    expect(prefixes(march)).not.toContain("MAILED");
    expect(await all({ limit: 3, from: "2027-01-01" })).toEqual([]);
  });
});
