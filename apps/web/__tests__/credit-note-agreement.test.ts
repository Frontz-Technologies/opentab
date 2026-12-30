import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import {
  creditNoteItems,
  creditNotes,
  expenseItems,
  invoiceItems,
  organisations,
  CREDIT_NOTE_STATUS as CN,
  INVOICE_STATUS as S,
} from "@opentab/db/schema";
import {
  seedCreditNote,
  seedInvoice,
  seedOrgWithUser,
  seedReceived,
} from "./helpers/accountant-package-fixture";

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

import {
  getExpenseTotal,
  getExpensesByCategory,
  getInputVat,
  getOutputVat,
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
} from "@/lib/reports/queries";
import { resolveReclaimsVat } from "@/lib/reports/vat-status";
import { collectPackageDocuments } from "@/lib/accountant-package/collect-documents";
import { getMonthChecklist } from "@/lib/accountant-package";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
const MARCH = [
  new Date("2026-03-01T00:00:00Z"),
  new Date("2026-03-31T00:00:00Z"),
] as const;
const APRIL = [
  new Date("2026-04-01T00:00:00Z"),
  new Date("2026-04-30T00:00:00Z"),
] as const;

/** One 24% line: net, VAT and gross as decimal strings (may be negative). */
const line = (net: string, vat: string) => ({
  name: "Line",
  quantity: "1",
  unitPrice: net,
  taxRate: "24.00",
  taxAmount: vat,
  lineTotal: (Number(net) + Number(vat)).toFixed(2),
});
const header = (net: string, vat: string) => ({
  subtotal: net,
  taxAmount: vat,
  total: (Number(net) + Number(vat)).toFixed(2),
});

describe("credit notes: every reader agrees (AC-7)", () => {
  let teardown: () => Promise<void>;
  let db: Db;
  let org: Awaited<ReturnType<typeof seedOrgWithUser>>;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    db = ctx.db;
    teardown = ctx.teardown;
    org = await seedOrgWithUser(db, "agree");
    await db.update(organisations).set({ vatRegistered: true });

    const invoice = async (net: string, vat: string, f = {}) => {
      const inv = await seedInvoice(db, org, {
        origin: "external",
        ...header(net, vat),
        ...f,
      });
      await db
        .insert(invoiceItems)
        .values({ invoiceId: inv.id, ...line(net, vat) });
      return inv;
    };
    const credit = async (net: string, vat: string, f = {}) => {
      const note = await seedCreditNote(db, org, {
        origin: "external",
        status: CN.SENT,
        ...header(net, vat),
        ...f,
      });
      await db
        .insert(creditNoteItems)
        .values({ creditNoteId: note.id, ...line(net, vat) });
      return note;
    };
    // March: a 1,000 sale, a 100 credit of it, a 50 credit that falls in April,
    // a cancelled credit, and a cancelled sale whose 500 credit must count as nothing.
    await invoice("1000.00", "240.00");
    await credit("100.00", "24.00");
    await credit("50.00", "12.00", { issueDate: "2026-04-05" });
    await credit("999.00", "239.76", { status: CN.CANCELLED });
    const cancelled = await invoice("500.00", "120.00", {
      status: S.CANCELLED,
    });
    await credit("200.00", "48.00", { invoiceId: cancelled.id });
    // Purchases: a 400 expense and a supplier credit stored as a negative expense.
    const expense = async (net: string, vat: string) => {
      const e = await seedReceived(db, org.orgId, header(net, vat));
      await db
        .insert(expenseItems)
        .values({ expenseId: e.id, ...line(net, vat) });
    };
    await expense("400.00", "96.00");
    await expense("-100.00", "-24.00");
  }, 60_000);

  afterAll(async () => {
    await teardown();
  });

  it("revenue, VAT collected and by-client/by-period agree", async () => {
    const rev = await getRevenue(org.orgId, ...MARCH, db);
    expect(rev).toEqual({ total: 900, count: 1 });
    const [out] = await getOutputVat(org.orgId, ...MARCH, db);
    expect([out.taxableBase, out.vatAmount]).toEqual([900, 216]);
    const sum = (rows: { total: number }[]) =>
      rows.reduce((s, r) => s + r.total, 0);
    expect(sum(await getRevenueByClient(org.orgId, ...MARCH, db))).toBe(900);
    expect(
      sum(await getRevenueByPeriod(org.orgId, ...MARCH, "month", db)),
    ).toBe(900);
    // The April credit nets only April.
    expect((await getRevenue(org.orgId, ...APRIL, db)).total).toBe(-50);
  });

  it("expenses, category totals and VAT to reclaim agree", async () => {
    const exp = await getExpenseTotal(org.orgId, ...MARCH, db);
    expect(exp).toEqual({ total: 300, count: 2 });
    const cats = await getExpensesByCategory(org.orgId, ...MARCH, db);
    expect(cats.reduce((s, c) => s + c.total, 0)).toBe(300);
    const [inp] = await getInputVat(org.orgId, ...MARCH, db);
    expect([inp.taxableBase, inp.vatAmount]).toEqual([300, 72]);
  });

  it("VAT status stays on: the credit note does not change who reclaims VAT", async () => {
    await db.update(organisations).set({ vatRegistered: null });
    expect(await resolveReclaimsVat(org.orgId, db)).toBe(true);
    await db.update(organisations).set({ vatRegistered: true });
  });

  it("the accountant package and checklist list what the reports count", async () => {
    const entries = await collectPackageDocuments(org.orgId, "2026-03");
    const issued = entries.filter((e) => e.section === "issued");
    // Document set, wider than totals: lists the cancelled sale's credit and
    // every credit the reports subtract, but never the cancelled credit.
    expect(issued.map((e) => e.documentType).sort()).toEqual([
      "credit-note",
      "credit-note",
      "invoice",
    ]);
    const checklist = await getMonthChecklist(org.orgId, "2026-03");
    expect(checklist.counts.issued).toBe(3);
    // All come from the tax office: no file to add.
    expect(checklist.counts.unavailable).toBe(3);
    expect(await db.select().from(creditNotes)).toHaveLength(4);
  });
});
