import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  activities,
  contacts,
  creditNotes,
  CREDIT_NOTE_REASON,
  countryIntegrationCredentials,
  invoiceItems,
  invoices,
  organisations,
  users,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

// Bulk "mark imported invoices before a date as paid": scope, one transaction,
// stale previews, roles. Matches single mark-paid; never calls the tax authority.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    getSession: vi.fn(),
    submit: vi.fn(),
    cancel: vi.fn(),
    client: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/country/submit-invoice", () => ({
  submitInvoiceThroughPlugins: m.submit,
  cancelInvoiceOnPlugins: m.cancel,
}));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: m.client,
}));

const queries = await import("../lib/reports/queries");
const lib = await import("../lib/country/providers/gr/integrations/mydata");
const bulk =
  await import("../app/(app)/settings/integrations/mydata/sync-actions");
const single = await import("../app/(app)/invoices/actions");

const db = () => dbHolder.current;
const CUTOFF = "2026-03-01";

describe("mark imported invoices as paid", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let contactId: string;
  let n = 0;

  async function seed(
    values: Partial<typeof invoices.$inferInsert> = {},
    org = orgId,
  ) {
    const [contact] =
      org === orgId
        ? [{ id: contactId }]
        : await db()
            .insert(contacts)
            .values({ orgId: org, displayName: "Other client" })
            .returning();
    const [row] = await db()
      .insert(invoices)
      .values({
        orgId: org,
        contactId: contact.id,
        contactName: "Client",
        invoiceNumber: `INV-${++n}`,
        issueDate: "2026-02-10",
        status: 2,
        origin: "external",
        total: "100.00",
        balance: "100.00",
        ...values,
      })
      .returning();
    return row;
  }
  const row = async (id: string) =>
    (await db().select().from(invoices).where(eq(invoices.id, id)))[0];
  const activityRows = () =>
    db().select().from(activities).where(eq(activities.orgId, orgId));

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    await db()
      .insert(users)
      .values({ id: "u1", email: "u1@example.test", name: "Owner" });
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    orgId = await seedOrg(db(), `mark-paid-${++n}`);
    otherOrgId = await seedOrg(db(), `mark-paid-other-${n}`);
    [{ id: contactId }] = await db()
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    await db().insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: {},
    });
    for (const f of Object.values(m)) f.mockReset();
    m.getSession.mockResolvedValue({
      role: "owner",
      org: { id: orgId, countryCode: "GR" },
      user: { id: "u1" },
    });
  });

  describe("scope", () => {
    it("counts only unpaid (sent) imported sales invoices of this org before the date", async () => {
      await seed({ balance: "100.00" });
      await seed({
        total: "50.00",
        balance: "30.00",
        amountPaid: "20.00",
        issueDate: "2026-01-05",
      });
      await seed({ origin: "opentab" });
      await seed({ status: 1 });
      await seed({ status: 5 });
      await seed({ status: 2, amountPaid: "10.00", balance: "90.00" });
      await seed({ status: 4, balance: "0.00", amountPaid: "100.00" });
      await seed({ issueDate: CUTOFF });
      await seed({ issueDate: "2026-04-01" });
      await seed({}, otherOrgId);
      expect(await lib.previewMarkPaid(orgId, CUTOFF)).toEqual({
        count: 3,
        total: "220.00",
        oldest: "2026-01-05",
        newest: "2026-02-10",
      });
    });

    it("uses the balance left after credit notes and skips a fully credited invoice", async () => {
      const credit = (invoiceId: string, total: string) =>
        db().insert(creditNotes).values({
          orgId,
          contactId,
          invoiceId,
          contactName: "Client",
          issueDate: "2026-02-20",
          status: 3,
          origin: "external",
          subtotal: total,
          taxAmount: "0.00",
          total,
          reason: CREDIT_NOTE_REASON.RETURN,
        });
      const partlyCredited = await seed({ balance: "100.00" });
      await credit(partlyCredited.id, "40.00");
      const fullyCredited = await seed({
        total: "1250.00",
        balance: "1250.00",
      });
      await credit(fullyCredited.id, "1249.99");
      expect(await lib.previewMarkPaid(orgId, CUTOFF)).toMatchObject({
        count: 1,
        total: "60.00",
      });
      const result = await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "60.00",
        },
        { today: "2026-12-25" },
      );
      expect(result).toMatchObject({ status: "done", count: 1 });
      expect((await row(fullyCredited.id)).status).toBe(2);
      expect((await row(partlyCredited.id)).status).toBe(4);
    });

    it("converts a foreign balance to the organisation currency", async () => {
      await seed({
        currencyCode: "USD",
        exchangeRate: "0.500000",
        balance: "100.00",
      });
      expect((await lib.previewMarkPaid(orgId, CUTOFF)).total).toBe("50.00");
    });
  });

  describe("confirm", () => {
    it("also pays a sent imported invoice with a part payment, to the full total", async () => {
      // total 100.00, 40.00 paid, 60.00 still owed
      const partial = await seed({
        status: 2,
        amountPaid: "40.00",
        balance: "60.00",
      });
      const result = await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "60.00",
        },
        { today: "2026-12-25" },
      );
      expect(result).toMatchObject({ status: "done", count: 1 });
      expect(await row(partial.id)).toMatchObject({
        status: 4,
        amountPaid: "100.00",
        balance: "0.00",
      });
    });

    it("pays the previewed invoices, keeps withheld amounts right and logs each one", async () => {
      const plain = await seed();
      const withheld = await seed({
        total: "100.00",
        amountPaid: "20.00",
        balance: "80.00",
      });
      const untouched = await seed({ origin: "opentab" });
      const result = await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 2,
          total: "180.00",
        },
        { today: "2026-12-25" },
      );
      expect(result).toMatchObject({ status: "done", count: 2 });

      for (const id of [plain.id, withheld.id]) {
        expect(await row(id)).toMatchObject({
          status: 4,
          amountPaid: "100.00",
          balance: "0.00",
        });
        expect((await row(id)).paidAt).toBeInstanceOf(Date);
      }
      expect(await row(untouched.id)).toMatchObject({
        status: 2,
        balance: "100.00",
      });

      const rows = await activityRows();
      const paid = rows.filter((r) => r.type === "invoice.paid");
      expect(paid).toHaveLength(2);
      const w = paid.find((r) => r.entityId === withheld.id)!;
      expect(w.userId).toBe("u1");
      expect(w.payload).toMatchObject({
        from: 2,
        to: 4,
        amount: "100.00",
        currency: "EUR",
        previousAmountPaid: "20.00",
        bulk: true,
        cutoff: CUTOFF,
      });
      const summary = rows.filter((r) => r.type === "mydata.bulk_paid");
      expect(summary).toHaveLength(1);
      expect(summary[0].payload).toMatchObject({
        count: 2,
        total: "180.00",
        currency: "EUR",
        cutoff: CUTOFF,
      });
      expect(summary[0].entityId).toBe((result as { batchId: string }).batchId);
      expect(w.payload).toMatchObject({
        batchId: (result as { batchId: string }).batchId,
      });
    });

    it("stores the organisation's currency on the batch, so a later change of currency does not relabel it", async () => {
      await db()
        .update(organisations)
        .set({ defaultCurrency: "GBP" })
        .where(eq(organisations.id, orgId));
      await seed();
      await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "100.00",
        },
        { today: "2026-12-25" },
      );
      const [summary] = (await activityRows()).filter(
        (r) => r.type === "mydata.bulk_paid",
      );
      expect(summary.payload).toMatchObject({ currency: "GBP" });
    });

    it("writes the same payment state as the single-invoice action", async () => {
      const a = await seed({ amountPaid: "20.00", balance: "80.00" });
      const b = await seed({ amountPaid: "20.00", balance: "80.00" });
      expect(await single.markAsPaid(a.id)).toEqual({ success: true });
      await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "80.00",
        },
        { today: "2026-12-25" },
      );
      const pick = (r: typeof a) => ({
        status: r.status,
        amountPaid: r.amountPaid,
        balance: r.balance,
        hasPaidAt: r.paidAt instanceof Date,
      });
      expect(pick(await row(b.id))).toEqual(pick(await row(a.id)));
      const rows = await activityRows();
      const payload = (id: string) =>
        rows.find((r) => r.entityId === id && r.type === "invoice.paid")!
          .payload!;
      const { amount, currency, from, to } = payload(a.id);
      expect(payload(b.id)).toMatchObject({ amount, currency, from, to });
    });

    it("a second run changes nothing", async () => {
      await seed();
      const expected = { count: 1, total: "100.00" };
      expect(
        (
          await lib.confirmMarkPaid(orgId, "u1", CUTOFF, expected, {
            today: "2026-12-25",
          })
        ).status,
      ).toBe("done");
      const before = (await activityRows()).length;
      expect(
        await lib.confirmMarkPaid(orgId, "u1", CUTOFF, expected, {
          today: "2026-12-25",
        }),
      ).toEqual({
        status: "nothing",
      });
      expect(await activityRows()).toHaveLength(before);
    });

    // PGlite has one connection, so the calls are serialised: this checks the
    // result of overlapping calls, not the row lock. The lock needs real Postgres.
    it("two overlapping calls pay and log once", async () => {
      await seed();
      const expected = { count: 1, total: "100.00" };
      const results = await Promise.all([
        lib.confirmMarkPaid(orgId, "u1", CUTOFF, expected, {
          today: "2026-12-25",
        }),
        lib.confirmMarkPaid(orgId, "u1", CUTOFF, expected, {
          today: "2026-12-25",
        }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(["done", "nothing"]);
      const paid = (await activityRows()).filter(
        (r) => r.type === "invoice.paid",
      );
      expect(paid).toHaveLength(1);
    });

    it("writes nothing when the set changed since the preview", async () => {
      const first = await seed();
      await seed();
      const result = await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "100.00",
        },
        { today: "2026-12-25" },
      );
      expect(result).toEqual({
        status: "changed",
        preview: {
          count: 2,
          total: "200.00",
          oldest: "2026-02-10",
          newest: "2026-02-10",
        },
      });
      expect((await row(first.id)).status).toBe(2);
      expect(await activityRows()).toHaveLength(0);
    });

    it("writes nothing when only the total changed", async () => {
      await seed({ balance: "100.00" });
      const result = await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "99.00",
        },
        { today: "2026-12-25" },
      );
      expect(result.status).toBe("changed");
    });

    it("rolls everything back when the log cannot be written", async () => {
      const a = await seed();
      await seed();
      await expect(
        lib.confirmMarkPaid(
          orgId,
          "missing-user",
          CUTOFF,
          {
            count: 2,
            total: "200.00",
          },
          { today: "2026-12-25" },
        ),
      ).rejects.toThrow();
      expect((await row(a.id)).status).toBe(2);
      expect(await activityRows()).toHaveLength(0);
    });

    it("never touches another organisation", async () => {
      const foreign = await seed({}, otherOrgId);
      await seed();
      await lib.confirmMarkPaid(
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "100.00",
        },
        { today: "2026-12-25" },
      );
      expect((await row(foreign.id)).status).toBe(2);
      expect(
        await db()
          .select()
          .from(activities)
          .where(and(eq(activities.orgId, otherOrgId))),
      ).toHaveLength(0);
    });
  });

  describe("reports", () => {
    it("Outstanding and Overdue fall by the previewed total; revenue and VAT stay", async () => {
      const a = await seed({ dueDate: "2026-03-12" });
      const b = await seed({
        total: "50.00",
        balance: "30.00",
        amountPaid: "20.00",
        dueDate: "2999-01-01",
      });
      for (const inv of [a, b]) {
        await db().insert(invoiceItems).values({
          invoiceId: inv.id,
          name: "Service",
          unitPrice: inv.total,
          taxRate: "24.00",
          taxAmount: "10.00",
          lineTotal: inv.total,
        });
      }
      const range = [new Date("2026-01-01"), new Date("2026-12-31")] as const;
      const snapshot = async () => ({
        out: await queries.getOutstanding(orgId, undefined, {
          today: "2026-06-01",
        }),
        revenue: await queries.getRevenue(orgId, ...range),
        vat: await queries.getOutputVat(orgId, ...range),
      });
      const before = await snapshot();
      const preview = await lib.previewMarkPaid(orgId, CUTOFF);
      await lib.confirmMarkPaid(orgId, "u1", CUTOFF, preview, {
        today: "2026-12-25",
      });
      const after = await snapshot();

      expect(before.out.total - after.out.total).toBeCloseTo(
        Number(preview.total),
        2,
      );
      expect(before.out.total).toBeCloseTo(130, 2);
      expect(after.out.total).toBe(0);
      expect(before.out.overdueTotal).toBeCloseTo(100, 2);
      expect(after.out.overdueTotal).toBe(0);
      expect(after.revenue).toEqual(before.revenue);
      expect(after.vat).toEqual(before.vat);
    });
  });

  describe("actions", () => {
    it.each(["member", "viewer"])("%s is refused", async (role) => {
      await seed();
      m.getSession.mockResolvedValue({
        role,
        org: { id: orgId, countryCode: "GR" },
        user: { id: "u1" },
      });
      expect(await bulk.previewMarkImportedPaid(CUTOFF)).toEqual({
        ok: false,
        error: "forbidden",
      });
      expect(
        await bulk.confirmMarkImportedPaid({
          date: CUTOFF,
          count: 1,
          total: "100.00",
        }),
      ).toEqual({ ok: false, error: "forbidden" });
      expect(
        (await db().select().from(invoices).where(eq(invoices.orgId, orgId)))[0]
          .status,
      ).toBe(2);
    });

    it.each(["2999-01-01", "2026-02-30", "2026-13-01", "yesterday", ""])(
      "refuses the date %j",
      async (date) => {
        expect(await bulk.previewMarkImportedPaid(date)).toEqual({
          ok: false,
          error: "invalidDate",
        });
        const result = await bulk.confirmMarkImportedPaid({
          date,
          count: 1,
          total: "1.00",
        });
        expect(result.ok).toBe(false);
      },
    );

    it("refuses a confirm without the previewed numbers", async () => {
      await seed();
      for (const input of [
        { date: CUTOFF },
        { date: CUTOFF, count: 0, total: "0.00" },
        { date: CUTOFF, count: 1, total: "100" },
        null,
      ]) {
        expect(await bulk.confirmMarkImportedPaid(input)).toEqual({
          ok: false,
          error: "invalidInput",
        });
      }
    });

    it("owner previews, confirms, and a repeat says nothing to change", async () => {
      await seed();
      expect(await bulk.previewMarkImportedPaid(CUTOFF)).toEqual({
        ok: true,
        preview: {
          count: 1,
          total: "100.00",
          oldest: "2026-02-10",
          newest: "2026-02-10",
        },
      });
      const input = { date: CUTOFF, count: 1, total: "100.00" };
      expect(await bulk.confirmMarkImportedPaid(input)).toEqual({
        ok: true,
        count: 1,
      });
      expect(await bulk.confirmMarkImportedPaid(input)).toEqual({
        ok: false,
        error: "nothing",
      });
    });

    it("uses the calendar of the user's time zone for today", async () => {
      await db()
        .update(users)
        .set({ timezone: "Pacific/Kiritimati" })
        .where(eq(users.id, "u1"));
      const tomorrowUtc = new Date(Date.now() + 86_400_000)
        .toISOString()
        .slice(0, 10);
      // Kiritimati is UTC+14: its calendar day can already be tomorrow in UTC.
      const result = await bulk.previewMarkImportedPaid(tomorrowUtc);
      const kiritimatiToday = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Pacific/Kiritimati",
      }).format(new Date());
      expect(result.ok).toBe(tomorrowUtc <= kiritimatiToday);
      await db()
        .update(users)
        .set({ timezone: "UTC" })
        .where(eq(users.id, "u1"));
    });

    it("is refused when myDATA is not connected", async () => {
      await db()
        .delete(countryIntegrationCredentials)
        .where(eq(countryIntegrationCredentials.orgId, orgId));
      expect(await bulk.previewMarkImportedPaid(CUTOFF)).toEqual({
        ok: false,
        error: "noCredentials",
      });
    });

    it("never calls the tax authority", async () => {
      await seed();
      await bulk.previewMarkImportedPaid(CUTOFF);
      await bulk.confirmMarkImportedPaid({
        date: CUTOFF,
        count: 1,
        total: "100.00",
      });
      expect(m.submit).not.toHaveBeenCalled();
      expect(m.cancel).not.toHaveBeenCalled();
      expect(m.client).not.toHaveBeenCalled();
    });
  });
});
