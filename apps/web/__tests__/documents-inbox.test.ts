import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, inboxItems } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { listExceptions, listInbox } from "./helpers/inbox-readers";

describe("listInbox", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "inbox-a", "GR");
    otherOrgId = await seedOrg(ctx.db, "inbox-b", "GR");
  });

  afterAll(async () => {
    await teardown();
  });

  const record = async (
    org: string,
    externalRef: string,
    extra: Partial<typeof inboxItems.$inferInsert> = {},
  ) => {
    const [doc] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        source: "mydata_received",
        orgId: org,
        kind: "bill",
        externalRef,
        ...extra,
      })
      .returning();
    return doc;
  };

  it("leaves out a booked bill with no receipt, category or VAT", async () => {
    const expense = await seedBill(dbHolder.current, orgId, {
      expenseDate: "2031-01-10",
    });
    expect(
      (await listExceptions(orgId)).some((r) => r.documentId === expense.id),
    ).toBe(true);
    expect(
      (await listInbox(orgId)).some((r) => r.documentId === expense.id),
    ).toBe(false);
  });

  it("lists flags before records, and a record with an open flag once, as the flag", async () => {
    const plain = await record(orgId, "INBOX-PLAIN");
    const flagged = await record(orgId, "INBOX-FLAGGED");
    const expense = await seedBill(dbHolder.current, orgId);
    await dbHolder.current.insert(documentFlags).values({
      orgId,
      kind: "possible_duplicate",
      documentId: expense.id,
      inboxItemId: flagged.id,
    });

    const rows = await listInbox(orgId);
    const kinds = rows.map((r) => r.kind);
    expect(kinds.indexOf("open_flag")).toBeLessThan(
      kinds.indexOf("unprocessed_source_record"),
    );
    const forFlagged = rows.filter((r) => r.inboxItemId === flagged.id);
    expect(forFlagged.map((r) => r.kind)).toEqual(["open_flag"]);
    expect(
      rows.filter((r) => r.inboxItemId === plain.id).map((r) => r.kind),
    ).toEqual(["unprocessed_source_record"]);
  });

  it("filters records by period", async () => {
    const doc = await record(orgId, "INBOX-PERIOD", {
      issueDate: "2031-05-10",
    });
    const ids = async (period: { from?: string; to?: string }) =>
      (await listInbox(orgId, { period })).map((r) => r.inboxItemId);
    expect(await ids({ from: "2031-05-01", to: "2031-05-31" })).toContain(
      doc.id,
    );
    expect(await ids({ from: "2031-06-01" })).not.toContain(doc.id);
  });

  it("keeps a record with no real date listed when a period is set", async () => {
    // No document date and no mail date: its day is only the fetch day.
    const undated = await record(orgId, "INBOX-UNDATED", {
      fetchedAt: new Date("2020-01-15T10:00:00Z"),
    });
    const ids = async (period: { from?: string; to?: string }) =>
      (await listInbox(orgId, { period })).map((r) => r.inboxItemId);
    expect(await ids({ from: "2031-05-01", to: "2031-05-31" })).toContain(
      undated.id,
    );
    // The same period still hides a record that has a date outside it.
    const dated = await record(orgId, "INBOX-DATED", {
      issueDate: "2030-01-10",
    });
    expect(await ids({ from: "2031-05-01", to: "2031-05-31" })).not.toContain(
      dated.id,
    );
  });

  it("lists a mail file with an impossible date like one with no date", async () => {
    const mail = (date: string) => ({
      rawPayloadJson: { mail: { date } },
      fetchedAt: new Date("2020-01-15T10:00:00Z"),
    });
    const bad = await record(orgId, "INBOX-BAD-DATE", mail("2026-02-31"));
    const notLeap = await record(orgId, "INBOX-NOT-LEAP", mail("2027-02-29"));
    const leap = await record(orgId, "INBOX-LEAP", mail("2028-02-29"));
    const period = { from: "2031-05-01", to: "2031-05-31" };
    const ids = (await listInbox(orgId, { period })).map((r) => r.inboxItemId);
    // Undated files stay listed in any period; the real leap day is dated.
    expect(ids).toContain(bad.id);
    expect(ids).toContain(notLeap.id);
    expect(ids).not.toContain(leap.id);
    expect((await listInbox(orgId)).map((r) => r.inboxItemId)).toContain(
      bad.id,
    );
  });

  it("never shows another organisation's items", async () => {
    const theirs = await record(otherOrgId, "INBOX-THEIRS");
    const mine = (await listInbox(orgId)).map((r) => r.inboxItemId);
    expect(mine).not.toContain(theirs.id);
    const theirRows = await listInbox(otherOrgId);
    expect(theirRows.map((r) => r.inboxItemId)).toEqual([theirs.id]);
  });
});
