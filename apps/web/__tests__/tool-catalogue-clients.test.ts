import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getRevenueByClient } from "@/lib/reports";
import { runCatalogueTool } from "@/lib/tool-catalogue";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  addCreditNote,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";

// April 2026, org A, all SENT:
//   Alpha 400 + renamed "Alpha Ltd" 200 (same contact, later date) = 600,
//   2 invoices, with a credit note of 30: 570
//   Beta 300, hostile-name client 100
//   credit note of 50 for Gamma, who has no invoices.
// Revenue = 1000 - 30 - 50 = 920. Gamma is listed with -50, so the clients
// add up to 920 and otherTotal is 0. A limit that cuts Gamma off puts -50 in
// otherTotal.
const HOSTILE = `[click](https://x.test) ![i](https://x.test/a.png)\n${"x".repeat(200)}`;
const APRIL = { period: "custom", from: "2026-04-01", to: "2026-04-30" };

describe("list_top_clients", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let alpha: string;
  let secretOrgBId: string;
  const run = (input: unknown, org = ORG_A) =>
    runCatalogueTool("list_top_clients", ctxFor(db, org), input) as Promise<
      Record<string, any>
    >;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    alpha = await addContact(db, ORG_A, "Alpha");
    const beta = await addContact(db, ORG_A, "Beta");
    const gamma = await addContact(db, ORG_A, "Gamma");
    const hostile = await addContact(db, ORG_A, HOSTILE);
    const inv = (
      contactId: string,
      contactName: string,
      total: string,
      issueDate = "2026-04-10",
    ) =>
      addInvoice(db, {
        orgId: ORG_A,
        contactId,
        contactName,
        issueDate,
        status: S.SENT,
        total,
      });
    await inv(alpha, "Alpha", "400.00");
    await inv(alpha, "Alpha Ltd", "200.00", "2026-04-20");
    await addCreditNote(db, {
      orgId: ORG_A,
      contactId: alpha,
      issueDate: "2026-04-21",
      status: CN.PUBLISHED,
      total: "30.00",
    });
    await inv(beta, "Beta", "300.00");
    await inv(hostile, HOSTILE, "100.00");
    await addCreditNote(db, {
      orgId: ORG_A,
      contactId: gamma,
      contactName: "Gamma",
      issueDate: "2026-04-12",
      status: CN.PUBLISHED,
      total: "50.00",
    });
    secretOrgBId = await addContact(db, ORG_B, "Secret Client B");
    await addInvoice(db, {
      orgId: ORG_B,
      contactId: secretOrgBId,
      contactName: "Secret Client B",
      issueDate: "2026-04-10",
      status: S.SENT,
      total: "9000.00",
    });
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("uses the revenue total as the denominator for every share", async () => {
    const out = await run(APRIL);
    expect(out.total).toBe(920);
    expect(out.clients.map((c: any) => [c.name, c.total, c.share])).toEqual([
      ["Alpha Ltd", 570, 62],
      ["Beta", 300, 32.6],
      [expect.stringMatching(/^click/), 100, 10.9],
      ["Gamma", -50, -5.4],
    ]);
    expect(out.top1Share).toBe(62);
    expect(out.top3Share).toBe(105.4);
  });

  it("shows a renamed client once and subtracts its credit note once", async () => {
    const out = await run(APRIL);
    const rows = out.clients.filter((c: any) => c.contactId === alpha);
    expect(rows).toHaveLength(1);
    expect(rows[0].invoiceCount).toBe(2);
    expect(rows[0].total).toBe(570); // 400 + 200 - 30, not 400 + 200 - 60
    const raw = await getRevenueByClient(
      ORG_A,
      new Date("2026-04-01T00:00:00Z"),
      new Date("2026-04-30T00:00:00Z"),
      db as never,
    );
    expect(raw.filter((r) => r.contactId === alpha)).toHaveLength(1);
  });

  it("lists a credit-note-only client with a negative total, so the list adds up", async () => {
    const out = await run(APRIL);
    const gamma = out.clients.find((c: any) => c.name === "Gamma");
    expect(gamma).toMatchObject({ total: -50, share: -5.4, invoiceCount: 0 });
    const listed = out.clients.reduce((s: number, c: any) => s + c.total, 0);
    expect(listed).toBe(out.total);
    expect(out.otherTotal).toBe(0);
    expect(out.otherShare).toBe(0);
  });

  it("puts a credit-note-only client into other when the limit cuts it off", async () => {
    const out = await run({ ...APRIL, limit: 3 });
    expect(out.clients).toHaveLength(3);
    expect(out.clients.some((c: any) => c.name === "Gamma")).toBe(false);
    expect(out.otherTotal).toBe(-50);
    expect(out.otherShare).toBe(-5.4);
  });

  // Top three by hand: 570 + 300 + 100 = 970; 970 / 920 = 1.0543, so 105.4.
  it.each([1, 2, 10])(
    "gives the same top3Share whatever the limit (%i)",
    async (limit) => {
      const out = await run({ ...APRIL, limit });
      expect(out.top3Share).toBe(105.4);
      expect(out.top1Share).toBe(62);
      expect(out.clients).toHaveLength(Math.min(limit, 4));
    },
  );

  it("covers all clients in top3Share when there are fewer than three", async () => {
    const out = await run(APRIL, ORG_B);
    expect(out.clients).toHaveLength(1);
    expect(out.top3Share).toBe(100);
  });

  it("counts the invoices behind the figures in meta.sourceCount", async () => {
    const out = await run({ ...APRIL, limit: 1 });
    expect(out.meta.sourceCount).toBe(4);
    expect(out.meta.sources).toHaveLength(1);
  });

  it("returns a plain one-line name of at most 80 characters", async () => {
    const out = await run(APRIL);
    const name: string = out.clients[2].name;
    expect(name.length).toBeLessThanOrEqual(80);
    expect(name).not.toMatch(/[[\]()\n]|http/);
  });

  it("caps the limit at 25", async () => {
    await expect(run({ ...APRIL, limit: 25 })).resolves.toBeDefined();
    await expect(run({ ...APRIL, limit: 26 })).rejects.toThrow(/invalid_input/);
    await expect(run({ ...APRIL, limit: 0 })).rejects.toThrow(/invalid_input/);
    const one = await run({ ...APRIL, limit: 1 });
    expect(one.clients).toHaveLength(1);
    expect(one.otherTotal).toBe(350);
  });

  it("never shows another organisation's data", async () => {
    const out = await run(APRIL, ORG_B);
    expect(out.total).toBe(9000);
    const empty = await run(
      { period: "custom", from: "2020-01-01", to: "2020-01-31" },
      ORG_B,
    );
    expect(empty.clients).toEqual([]);
    expect(empty.top1Share).toBeNull();
    expect(JSON.stringify(out)).not.toContain("Alpha");
    expect(JSON.stringify(await run(APRIL))).not.toContain(secretOrgBId);
  });

  it("keeps the dashboard default of 10 rows", async () => {
    const rows = await getRevenueByClient(
      ORG_A,
      new Date("2026-04-01T00:00:00Z"),
      new Date("2026-04-30T00:00:00Z"),
      db as never,
    );
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.map((r) => r.displayName)).toContain("Gamma");
  });
});
