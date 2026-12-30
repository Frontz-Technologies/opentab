import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { documentLinks, documents } from "@opentab/db/schema";
import { recordPayment } from "@/lib/books";
import { getOutstanding, OUTSTANDING_BASIS } from "@/lib/reports";
import { runCatalogueTool } from "./helpers/tool-catalogue-db";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addCreditNote,
  addInvoice,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";

const TODAY = "2026-07-15";
const HOSTILE = `[click](https://x.test) ![i](https://x.test/a.png)\n${"x".repeat(200)}`;

// Today is 2026-07-15 (UTC). Unpaid invoices of org A, in due-date order:
//   P5 USD 1000 at 0.9, due 04-01 (105 days late)  -> 900, over_90
//   P4 SENT total 500, balance 150, due 05-01 (75 days) -> 150, 61_90
//   P1 100, due 07-14 (1 day)                      -> 100, 1_30
//   P2 200, due today                              -> not_due
//   P3 300, due 07-16, hostile client name         -> not_due
//   P6 400, no due date                            -> no_due_date
//   P7 PUBLISHED 999, due 01-01 (195 days late)    -> 999, over_90
// Total 3049, overdue 2149 (4 invoices). A published invoice is a real
// receivable (gross, VAT included). Draft, cancelled and paid (balance 0)
// invoices are not unpaid.
describe("list_unpaid_invoices", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let p1: string;
  const run = (input: unknown = {}, org = ORG_A) =>
    runCatalogueTool("list_unpaid_invoices", ctxFor(db, org), input) as Promise<
      Record<string, any>
    >;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    const c = await addContact(db, ORG_A, "Client");
    const cb = await addContact(db, ORG_B, "Other");
    const inv = (
      dueDate: string | null,
      total: string,
      extra: Record<string, unknown> = {},
    ) =>
      addInvoice(db, {
        orgId: ORG_A,
        contactId: c,
        issueDate: "2026-03-01",
        status: S.SENT,
        total,
        dueDate,
        ...extra,
      });
    await inv("2026-04-01", "1000.00", {
      currencyCode: "USD",
      exchangeRate: "0.900000",
    });
    await inv("2026-05-01", "500.00", { status: S.SENT, balance: "150.00" });
    p1 = await inv("2026-07-14", "100.00");
    await inv("2026-07-15", "200.00");
    await inv("2026-07-16", "300.00", { contactName: HOSTILE });
    await inv(null, "400.00");
    await inv("2026-01-01", "999.00", { status: S.DRAFT });
    await inv("2026-01-01", "999.00", { status: S.PUBLISHED });
    await inv("2026-01-01", "999.00", { status: S.CANCELLED });
    await inv("2026-01-01", "999.00", { status: S.PAID, balance: "0.00" });
    await addInvoice(db, {
      orgId: ORG_B,
      contactId: cb,
      contactName: "Secret Client B",
      issueDate: "2026-03-01",
      dueDate: "2026-01-01",
      status: S.SENT,
      total: "7777.00",
    });
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("sums totals and buckets by hand-computed values", async () => {
    const out = await run();
    expect(out.totals).toEqual({
      outstanding: 3049,
      overdue: 2149,
      count: 7,
      overdueCount: 4,
    });
    expect(out.ageing.map((a: any) => [a.bucket, a.total, a.count])).toEqual([
      ["not_due", 500, 2],
      ["overdue_1_30", 100, 1],
      ["overdue_31_60", 0, 0],
      ["overdue_61_90", 150, 1],
      ["overdue_over_90", 1899, 2],
      ["no_due_date", 400, 1],
    ]);
  });

  it("matches getOutstanding and its buckets add up", async () => {
    const out = await run();
    const ref = await getOutstanding(ORG_A, db as never, { today: TODAY });
    const unfiltered = await getOutstanding(ORG_A, db as never);
    expect(out.totals.outstanding).toBe(ref.total);
    expect(out.totals.overdue).toBe(ref.overdueTotal);
    expect(out.totals.outstanding).toBe(unfiltered.total);
    const sum = (names: string[]) =>
      out.ageing
        .filter((a: any) => names.includes(a.bucket))
        .reduce((s: number, a: any) => s + a.total, 0);
    expect(sum(out.ageing.map((a: any) => a.bucket))).toBe(
      out.totals.outstanding,
    );
    expect(
      sum([
        "overdue_1_30",
        "overdue_31_60",
        "overdue_61_90",
        "overdue_over_90",
      ]),
    ).toBe(out.totals.overdue);
  });

  it("lists rows oldest due date first, with converted and original balances", async () => {
    const out = await run();
    expect(out.invoices.map((i: any) => [i.dueDate, i.balance])).toEqual([
      ["2026-01-01", 999],
      ["2026-04-01", 900],
      ["2026-05-01", 150],
      ["2026-07-14", 100],
      ["2026-07-15", 200],
      ["2026-07-16", 300],
      [null, 400],
    ]);
    expect(out.invoices[1]).toMatchObject({
      balanceOriginal: 1000,
      currencyCode: "USD",
      daysOverdue: 105,
    });
    expect(out.invoices[4].daysOverdue).toBe(0); // due today is not overdue
    expect(out.invoices[3].daysOverdue).toBe(1);
  });

  it("takes the basis from the reports module", async () => {
    const out = await run();
    expect(out.meta.basis).toEqual(OUTSTANDING_BASIS);
    expect(out.meta.sourceCount).toBe(7);
    expect(out.meta.sources).toHaveLength(7);
  });

  it("pages without repeating or dropping rows", async () => {
    const seen: string[] = [];
    for (const offset of [0, 2, 4, 6]) {
      const out = await run({ limit: 2, offset });
      seen.push(...out.invoices.map((i: any) => i.id));
      expect(out.page).toEqual({
        total: 7,
        limit: 2,
        offset,
        hasMore: offset < 6,
      });
    }
    expect(new Set(seen).size).toBe(7);
  });

  it("reports the real total when the offset is past the last row", async () => {
    const out = await run({ limit: 2, offset: 100 });
    expect(out.invoices).toEqual([]);
    expect(out.page).toEqual({
      total: 7,
      limit: 2,
      offset: 100,
      hasMore: false,
    });
    expect(out.meta.sourceCount).toBe(7);
    const overdue = await run({ filter: "overdue", offset: 100 });
    expect(overdue.page.total).toBe(4);
  });

  it("filter=overdue narrows the rows but not the totals", async () => {
    const all = await run();
    const out = await run({ filter: "overdue" });
    expect(out.invoices.map((i: any) => i.balance)).toEqual([
      999, 900, 150, 100,
    ]);
    expect(out.page.total).toBe(4);
    expect(out.totals).toEqual(all.totals);
    expect(out.ageing).toEqual(all.ageing);
  });

  it("drops an invoice once it is marked paid", async () => {
    await recordPayment(db as never, {
      orgId: ORG_A,
      direction: "in",
      paidOn: TODAY,
      amount: "100.00",
      currencyCode: "EUR",
      allocations: [{ documentId: p1, amount: "100.00" }],
    });
    const out = await run();
    expect(out.totals.outstanding).toBe(2949);
    expect(out.totals.overdue).toBe(2049);
    expect(out.invoices.some((i: any) => i.id === p1)).toBe(false);
  });

  it("returns a plain client name and keeps other orgs out", async () => {
    const out = await run();
    const hostile = out.invoices.find((i: any) => i.dueDate === "2026-07-16");
    expect(hostile.client.length).toBeLessThanOrEqual(80);
    expect(hostile.client).not.toMatch(/[[\]()\n]|http/);
    expect(JSON.stringify(out)).not.toContain("Secret Client B");
    const b = await run({}, ORG_B);
    expect(b.totals.outstanding).toBe(7777);
    expect(b.invoices).toHaveLength(1);
    expect(JSON.stringify(b)).not.toContain(p1);
  });

  it("enforces the limits", async () => {
    await expect(run({ limit: 51 })).rejects.toThrow(/invalid_input/);
    await expect(run({ limit: 0 })).rejects.toThrow(/invalid_input/);
    await expect(run({ offset: -1 })).rejects.toThrow(/invalid_input/);
    await expect(run({ offset: 5001 })).rejects.toThrow(/invalid_input/);
  });

  it("uses the user's calendar day for overdue", async () => {
    // 22:30 UTC on 07-15 is already 07-16 in Athens: P2 (due 07-15) is late.
    const ctx = ctxFor(db, ORG_A, "2026-07-15T22:30:00Z", "Europe/Athens");
    const out = (await runCatalogueTool(
      "list_unpaid_invoices",
      ctx,
      {},
    )) as Record<string, any>;
    expect(out.meta.asOfDate).toBe("2026-07-16");
    expect(out.totals.overdue).toBe(2049 + 200);
  });

  // Last on purpose: it adds a credit note that the tests above must not see.
  it("lowers the figures by a published credit note, as the dashboard does", async () => {
    const before = await run();
    const target = before.invoices.find((i: any) => i.dueDate === "2026-07-15");
    const [targetDoc] = await db
      .select({ contactId: documents.contactId })
      .from(documents)
      .where(eq(documents.id, target.id));
    await addCreditNote(db, {
      orgId: ORG_A,
      contactId: targetDoc.contactId as string,
      issueDate: "2026-07-10",
      status: CN.PUBLISHED,
      total: "40.00",
      taxAmount: "0.00",
    });
    const [credit] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(eq(documents.orgId, ORG_A), eq(documents.kind, "credit_note")),
      );
    await db.insert(documentLinks).values({
      orgId: ORG_A,
      fromDocumentId: credit.id,
      toDocumentId: target.id,
      type: "credits",
      amount: "40.00",
    });
    const out = await run();
    const ref = await getOutstanding(ORG_A, db as never, { today: TODAY });
    expect(out.totals.outstanding).toBe(ref.total);
    expect(out.totals.outstanding).toBe(before.totals.outstanding - 40);
    expect(out.totals.overdue).toBe(ref.overdueTotal);
    expect(out.invoices.find((i: any) => i.id === target.id).balance).toBe(
      target.balance - 40,
    );
  });
});
