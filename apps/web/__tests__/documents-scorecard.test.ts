import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentAttachments,
  documentFlags,
  documents,
  files,
} from "@opentab/db/schema";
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

import { getScorecard, listExceptions } from "./helpers/inbox-readers";
import { computeStreak, monthWindow } from "@/lib/inbox/scorecard";
import type { ScorecardMonth } from "@/lib/inbox";

const TODAY = "2026-12-15";

describe("monthWindow", () => {
  it.each([
    [
      "2026-01-15",
      ["2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01"],
      "2026-01-31",
    ],
    [
      "2026-03-31",
      ["2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03"],
      "2026-03-31",
    ],
    [
      "2026-12-01",
      ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"],
      "2026-12-31",
    ],
  ])("%s", (today, months, lastDay) => {
    const w = monthWindow(today);
    expect(w.map((m) => m.month)).toEqual(months);
    expect(w[5].to).toBe(lastDay);
    expect(w[5].inProgress).toBe(true);
    expect(w.slice(0, 5).some((m) => m.inProgress)).toBe(false);
  });

  it("knows the last day of February", () => {
    const feb = monthWindow("2028-03-10").find((m) => m.month === "2028-02");
    expect(feb).toMatchObject({ from: "2028-02-01", to: "2028-02-29" });
  });
});

describe("computeStreak", () => {
  const month = (
    arrived: number,
    receivedMissingPdf = 0,
    inProgress = false,
  ): ScorecardMonth => ({
    month: "2026-01",
    total: arrived,
    arrived,
    share: arrived ? 1 : null,
    open: 0,
    receivedMissingPdf,
    inProgress,
  });

  it("counts completed months newest first and skips the month in progress", () => {
    expect(
      computeStreak([month(1), month(2), month(1), month(0, 0, true)]),
    ).toBe(3);
  });

  it("stops at a month with nothing arrived", () => {
    expect(computeStreak([month(1), month(0), month(1), month(1)])).toBe(2);
  });

  it("stops at a month with a received document missing its file", () => {
    expect(computeStreak([month(1), month(1, 1), month(1), month(1)])).toBe(2);
  });

  it("is 0 with no completed month", () => {
    expect(computeStreak([month(1, 0, true)])).toBe(0);
  });
});

describe("getScorecard", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  let orgC: string;
  let n = 0;

  const add = async (
    orgId: string,
    source: string,
    expenseDate: string,
    withFile = true,
  ) => {
    n += 1;
    const e = await seedBill(dbHolder.current, orgId, {
      expenseDate,
      supplierInvoiceNumber: `S${n}`,
      fromTaxOffice: source === "mydata",
      fromMail: source === "mailbox",
    });
    if (withFile) {
      const [file] = await dbHolder.current
        .insert(files)
        .values({
          storedAt: new Date(),
          orgId,
          storageKey: `${orgId}/bills/${e.id}.pdf`,
          originalName: "r.pdf",
          mimeType: "application/pdf",
          size: 1,
          sha256: String(n).padStart(64, "f"),
        })
        .returning();
      await dbHolder.current.insert(documentAttachments).values({
        orgId,
        documentId: e.id,
        fileId: file.id,
        provenance: "manual",
      });
    }
    return e;
  };

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await seedOrg(ctx.db, "scorecard-a");
    orgB = await seedOrg(ctx.db, "scorecard-b");
    orgC = await seedOrg(ctx.db, "scorecard-c");

    // December: two arrived (one on the last day, one without a file),
    // one mailbox, two entered.
    await add(orgA, "mydata", "2026-12-31");
    await add(orgA, "mydata", "2026-12-02", false);
    await add(orgA, "mailbox", "2026-12-15");
    await add(orgA, "manual", "2026-12-10");
    await add(orgA, "ai_extract", "2026-12-11");
    // November: one arrived on the last day, one entered on the first.
    await add(orgA, "mydata", "2026-11-30");
    await add(orgA, "mailbox", "2026-11-01");
    // October: entered only.
    await add(orgA, "manual", "2026-10-20");
    // First day of the window, and the day before it.
    await add(orgA, "manual", "2026-07-01");
    await add(orgA, "mydata", "2026-06-30");
    // One open flag each: no month, shown once, and not shared across orgs.
    const flagged = await add(orgA, "manual", "2026-09-05");
    await ctx.db.insert(documentFlags).values({
      orgId: orgA,
      kind: "possible_duplicate",
      documentId: flagged.id,
    });
    const flaggedB = await add(orgB, "manual", "2026-09-06");
    await ctx.db.insert(documentFlags).values({
      orgId: orgB,
      kind: "possible_duplicate",
      documentId: flaggedB.id,
    });
    // Another organisation must change nothing.
    await add(orgB, "mydata", "2026-12-05", false);
    await add(orgB, "mydata", "2026-11-05", false);

    // orgC: arrived documents with a missing file in the newest completed
    // month, a clean month before it.
    await add(orgC, "mailbox", "2026-11-10", false);
    await add(orgC, "mailbox", "2026-10-10");
  });

  afterAll(async () => {
    await teardown();
  });

  /** Plain SQL, independent of the function under test. */
  async function sqlCounts(orgId: string) {
    const rows = (await dbHolder.current.execute(sql`
      select to_char(issue_date, 'YYYY-MM') as month,
             count(*)::int as total,
             count(*) filter (where origin in ('integration', 'mailbox'))::int as arrived
      from ${documents}
      where org_id = ${orgId}
        and issue_date between '2026-07-01' and '2026-12-31'
      group by 1
    `)) as unknown as { rows?: unknown[] } & Record<string, unknown>[];
    const list = (rows.rows ?? rows) as {
      month: string;
      total: number;
      arrived: number;
    }[];
    return new Map(list.map((r) => [r.month, r]));
  }

  it("arrived, total and share equal a plain SQL count", async () => {
    const card = await getScorecard(orgA, TODAY);
    const expected = await sqlCounts(orgA);

    expect(card.months.map((m) => m.month)).toEqual([
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ]);
    for (const m of card.months) {
      const e = expected.get(m.month);
      expect(m.total).toBe(e?.total ?? 0);
      expect(m.arrived).toBe(e?.arrived ?? 0);
      expect(m.share).toBe(e && e.total > 0 ? e.arrived / e.total : null);
    }
    const dec = card.months[5];
    expect([dec.arrived, dec.total]).toEqual([3, 5]);
    expect(dec.share).toBeCloseTo(0.6);
    expect(dec.inProgress).toBe(true);
  });

  it("shows no share for an empty month", async () => {
    const card = await getScorecard(orgA, TODAY);

    expect(card.months[5].total).toBe(5);
    expect(card.months[1]).toMatchObject({ total: 0, arrived: 0, share: null });
  });

  it("counts the first day of the window and not the day before it", async () => {
    const card = await getScorecard(orgA, TODAY);

    expect(card.months[0]).toMatchObject({
      month: "2026-07",
      total: 1,
      arrived: 0,
    });
  });

  it("still open equals the dated exception rows of the month", async () => {
    const card = await getScorecard(orgA, TODAY);
    const rows = await listExceptions(orgA, {
      period: { from: "2026-07-01", to: "2026-12-31" },
    });

    for (const m of card.months) {
      expect(m.open).toBe(
        rows.filter((r) => r.date?.startsWith(m.month)).length,
      );
    }
    expect(card.months[5].open).toBeGreaterThan(0);
    expect(card.openFlagsWithoutMonth).toBe(1);
    expect(rows.filter((r) => r.date === null).length).toBe(1);
  });

  it("streak counts completed months and ignores the month in progress", async () => {
    // November passes (arrived, with a file); October has nothing arrived.
    expect((await getScorecard(orgA, TODAY)).streak).toBe(1);
  });

  it("a received document without a file ends the streak", async () => {
    const card = await getScorecard(orgC, TODAY);

    expect(card.months[4].receivedMissingPdf).toBe(1);
    expect(card.streak).toBe(0);
  });

  it("never reads another organisation", async () => {
    const card = await getScorecard(orgB, TODAY);
    const expected = await sqlCounts(orgB);

    expect(card.months[5]).toMatchObject({ total: 1, arrived: 1 });
    expect(expected.get("2026-12")?.total).toBe(1);
    expect(card.months[0].total).toBe(0);
  });

  it("an organisation with no expenses gets zeros, null shares and no streak", async () => {
    const empty = await seedOrg(dbHolder.current, "scorecard-empty");
    const card = await getScorecard(empty, TODAY);

    expect(card.months.every((m) => m.total === 0 && m.share === null)).toBe(
      true,
    );
    expect(card.streak).toBe(0);
    expect(card.openFlagsWithoutMonth).toBe(0);
  });
});
