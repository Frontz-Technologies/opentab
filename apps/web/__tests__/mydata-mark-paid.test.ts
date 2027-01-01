import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  activities,
  contacts,
  countryIntegrationCredentials,
  documentLineTaxes,
  documentLines,
  documents,
  organisations,
  paymentAllocations,
  payments,
  users,
} from "@opentab/db/schema";
import { recordPayment, numberColumns } from "@/lib/books";
import { seedOrg } from "./helpers/documents-fixtures";
import { credits } from "./reports/doc-put";

// Bulk "mark imported invoices before a date as paid": scope, one transaction,
// stale previews, roles. Matches single mark-paid; never calls the tax authority.
// Sales issued elsewhere: issuer external, origin integration, integration mydata.

const { dbHolder, m, saved } = vi.hoisted(() => ({
  saved: { timeZone: "UTC" },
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

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/country/submit-document", () => ({ submitDocument: m.submit }));
vi.mock("@/lib/country/cancel-document", () => ({ cancelDocument: m.cancel }));
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  MyDataClient: m.client,
}));

const queries = await import("../lib/reports/queries");
const lib = await import("../lib/country/providers/gr/integrations/mydata");
const bulk =
  await import("../app/(app)/settings/integrations/mydata/sync-actions");

const db = () => dbHolder.current;
const CUTOFF = "2026-03-01";
const TODAY = "2026-12-25";

describe("mark imported invoices as paid", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let n = 0;

  // draft = draft; sent, published, paid, partially paid = issued with
  // paid_total = what was paid; cancelled = void.
  const STATUS: Record<number, string> = { 1: "draft", 5: "void" };

  async function seed(
    values: {
      total?: string;
      balance?: string;
      amountPaid?: string;
      status?: number;
      origin?: string;
      issueDate?: string;
      dueDate?: string;
      currencyCode?: string;
      exchangeRate?: string;
    } = {},
    org = orgId,
  ) {
    const total = values.total ?? "100.00";
    const paid =
      values.amountPaid ??
      (Number(total) - Number(values.balance ?? total)).toFixed(2);
    const own = values.origin !== "opentab";
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId: org, displayName: "Client" })
      .returning();
    const [row] = await db()
      .insert(documents)
      .values({
        orgId: org,
        kind: "invoice",
        direction: "sale",
        typeCode: "380",
        origin: own ? "integration" : "manual",
        integration: own ? "mydata" : null,
        issuer: own ? "external" : "opentab",
        status: STATUS[values.status ?? 2] ?? "issued",
        ...numberColumns(`INV-${++n}`),
        contactId: contact.id,
        issueDate: values.issueDate ?? "2026-02-10",
        dueDate: values.dueDate ?? null,
        currencyCode: values.currencyCode ?? "EUR",
        exchangeRate: values.exchangeRate ?? "1",
        amountsMode: "recorded",
        lineNetTotal: total,
        taxExclusiveTotal: total,
        vatTotal: "0.00",
        taxInclusiveTotal: total,
        payableTotal: total,
        paidTotal: paid,
      })
      .returning();
    return row;
  }
  const row = async (id: string) =>
    (await db().select().from(documents).where(eq(documents.id, id)))[0];
  const activityRows = () =>
    db().select().from(activities).where(eq(activities.orgId, orgId));
  const fingerprint = async () =>
    (await lib.previewMarkPaid(db(), orgId, CUTOFF)).fingerprint;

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
    await db().insert(countryIntegrationCredentials).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      configJson: {},
    });
    for (const f of Object.values(m)) f.mockReset();
    m.getSession.mockResolvedValue({
      role: "owner",
      org: {
        id: orgId,
        countryCode: "GR",
        get timeZone() {
          return saved.timeZone;
        },
      },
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
      expect(await lib.previewMarkPaid(db(), orgId, CUTOFF)).toEqual({
        count: 3,
        total: "220.00",
        oldest: "2026-01-05",
        newest: "2026-02-10",
        fingerprint: expect.any(String),
      });
    });

    it("uses the balance left after credit notes and skips a fully credited invoice", async () => {
      const credit = async (
        invoiceId: string,
        total: string,
        cents: number,
      ) => {
        const [cn] = await db()
          .insert(documents)
          .values({
            orgId,
            kind: "credit_note",
            direction: "sale",
            typeCode: "381",
            origin: "integration",
            integration: "mydata",
            issuer: "external",
            status: "issued",
            ...numberColumns(`CN-${++n}`),
            issueDate: "2026-02-20",
            currencyCode: "EUR",
            exchangeRate: "1",
            amountsMode: "recorded",
            reason: "return",
            lineNetTotal: total,
            taxExclusiveTotal: total,
            vatTotal: "0.00",
            taxInclusiveTotal: total,
            payableTotal: total,
          })
          .returning();
        await credits(db(), orgId, cn.id, invoiceId, cents);
      };
      const partlyCredited = await seed({ balance: "100.00" });
      await credit(partlyCredited.id, "40.00", 4000);
      const fullyCredited = await seed({
        total: "1250.00",
        balance: "1250.00",
      });
      await credit(fullyCredited.id, "1249.99", 124999);
      expect(await lib.previewMarkPaid(db(), orgId, CUTOFF)).toMatchObject({
        count: 1,
        total: "60.00",
      });
      const result = await lib.confirmMarkPaid(
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "60.00",
          fingerprint: await fingerprint(),
        },
        { today: TODAY },
      );
      expect(result).toMatchObject({ status: "done", count: 1 });
      expect((await row(fullyCredited.id)).status).toBe("issued");
      expect((await row(fullyCredited.id)).paidTotal).toBe("0.00");
      expect(await row(partlyCredited.id)).toMatchObject({
        status: "issued",
        paidTotal: "60.00",
      });
    });

    it("converts a foreign balance to the organisation currency", async () => {
      await seed({
        currencyCode: "USD",
        exchangeRate: "0.500000",
        balance: "100.00",
      });
      expect((await lib.previewMarkPaid(db(), orgId, CUTOFF)).total).toBe(
        "50.00",
      );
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
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "60.00",
          fingerprint: await fingerprint(),
        },
        { today: TODAY },
      );
      expect(result).toMatchObject({ status: "done", count: 1 });
      expect(await row(partial.id)).toMatchObject({
        status: "issued",
        paidTotal: "100.00",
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
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 2,
          total: "180.00",
          fingerprint: await fingerprint(),
        },
        { today: TODAY },
      );
      expect(result).toMatchObject({ status: "done", count: 2 });

      for (const id of [plain.id, withheld.id]) {
        expect(await row(id)).toMatchObject({
          status: "issued",
          paidTotal: "100.00",
        });
      }
      const paidRows = await db()
        .select()
        .from(payments)
        .where(eq(payments.orgId, orgId));
      expect(paidRows.map((p) => p.paidOn)).toEqual([TODAY, TODAY]);
      expect(await row(untouched.id)).toMatchObject({
        status: "issued",
        paidTotal: "0.00",
      });

      const rows = await activityRows();
      const paid = rows.filter((r) => r.type === "document.paid");
      expect(paid).toHaveLength(2);
      const w = paid.find((r) => r.entityId === withheld.id)!;
      expect(w.userId).toBe("u1");
      expect(w.payload).toMatchObject({
        kind: "invoice",
        amount: "80.00",
        currency: "EUR",
        bulk: true,
        cutoff: CUTOFF,
      });
      expect(paidRows.map((p) => p.id)).toContain(w.payload?.paymentId);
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
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "100.00",
          fingerprint: await fingerprint(),
        },
        { today: TODAY },
      );
      const [summary] = (await activityRows()).filter(
        (r) => r.type === "mydata.bulk_paid",
      );
      expect(summary.payload).toMatchObject({ currency: "GBP" });
    });

    it("writes the same payment state as the single-invoice action", async () => {
      const a = await seed({ amountPaid: "20.00", balance: "80.00" });
      const b = await seed({ amountPaid: "20.00", balance: "80.00" });
      const single = await recordPayment(db(), {
        orgId,
        direction: "in",
        paidOn: TODAY,
        amount: "80.00",
        currencyCode: "EUR",
        allocations: [{ documentId: a.id, amount: "80.00" }],
      });
      expect(single.paymentId).toBeTruthy();
      await lib.confirmMarkPaid(
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "80.00",
          fingerprint: await fingerprint(),
        },
        { today: TODAY },
      );
      const payOf = async (id: string) => {
        const [alloc] = await db()
          .select()
          .from(paymentAllocations)
          .where(eq(paymentAllocations.documentId, id));
        if (!alloc) return null;
        const [p] = await db()
          .select()
          .from(payments)
          .where(eq(payments.id, alloc.paymentId));
        return p.paidOn;
      };
      const pick = async (r: typeof a) => ({
        status: r.status,
        paidTotal: r.paidTotal,
        paidOn: await payOf(r.id),
      });
      expect(await pick(await row(b.id))).toEqual(await pick(await row(a.id)));
    });

    it("a second run changes nothing", async () => {
      await seed();
      const expected = {
        count: 1,
        total: "100.00",
        fingerprint: await fingerprint(),
      };
      expect(
        (
          await lib.confirmMarkPaid(db(), orgId, "u1", CUTOFF, expected, {
            today: TODAY,
          })
        ).status,
      ).toBe("done");
      const before = (await activityRows()).length;
      expect(
        await lib.confirmMarkPaid(db(), orgId, "u1", CUTOFF, expected, {
          today: TODAY,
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
      const expected = {
        count: 1,
        total: "100.00",
        fingerprint: await fingerprint(),
      };
      const results = await Promise.all([
        lib.confirmMarkPaid(db(), orgId, "u1", CUTOFF, expected, {
          today: TODAY,
        }),
        lib.confirmMarkPaid(db(), orgId, "u1", CUTOFF, expected, {
          today: TODAY,
        }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(["done", "nothing"]);
      const paid = (await activityRows()).filter(
        (r) => r.type === "document.paid",
      );
      expect(paid).toHaveLength(1);
    });

    it("writes nothing when the set changed since the preview", async () => {
      const first = await seed();
      await seed();
      const result = await lib.confirmMarkPaid(
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "100.00",
        },
        { today: TODAY },
      );
      expect(result).toEqual({
        status: "changed",
        preview: {
          count: 2,
          total: "200.00",
          oldest: "2026-02-10",
          newest: "2026-02-10",
          fingerprint: expect.any(String),
        },
      });
      expect((await row(first.id)).paidTotal).toBe("0.00");
      expect(await activityRows()).toHaveLength(0);
    });

    it("writes nothing when only the total changed", async () => {
      await seed({ balance: "100.00" });
      const result = await lib.confirmMarkPaid(
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "99.00",
        },
        { today: TODAY },
      );
      expect(result.status).toBe("changed");
    });

    it("rolls everything back when the log cannot be written", async () => {
      const a = await seed();
      await seed();
      await expect(
        lib.confirmMarkPaid(
          db(),
          orgId,
          "missing-user",
          CUTOFF,
          {
            count: 2,
            total: "200.00",
            fingerprint: await fingerprint(),
          },
          { today: TODAY },
        ),
      ).rejects.toThrow();
      expect((await row(a.id)).paidTotal).toBe("0.00");
      expect(await activityRows()).toHaveLength(0);
    });

    it("never touches another organisation", async () => {
      const foreign = await seed({}, otherOrgId);
      await seed();
      await lib.confirmMarkPaid(
        db(),
        orgId,
        "u1",
        CUTOFF,
        {
          count: 1,
          total: "100.00",
          fingerprint: await fingerprint(),
        },
        { today: TODAY },
      );
      expect((await row(foreign.id)).paidTotal).toBe("0.00");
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
      for (const doc of [a, b]) {
        const [line] = await db()
          .insert(documentLines)
          .values({
            orgId,
            documentId: doc.id,
            position: 1,
            name: "Service",
            quantity: "1",
            unitPrice: doc.payableTotal,
            netAmount: (Number(doc.payableTotal) - 10).toFixed(2),
          })
          .returning();
        await db()
          .insert(documentLineTaxes)
          .values({
            orgId,
            documentId: doc.id,
            lineId: line.id,
            taxType: "vat",
            categoryCode: "S",
            rate: "24.0000",
            baseAmount: (Number(doc.payableTotal) - 10).toFixed(2),
            amount: "10.00",
          });
      }
      const range = [new Date("2026-01-01"), new Date("2026-12-31")] as const;
      const snapshot = async () => ({
        out: await queries.getOutstanding(orgId, db(), {
          today: "2026-06-01",
        }),
        revenue: await queries.getRevenue(orgId, ...range, db()),
        vat: await queries.getOutputVat(orgId, ...range, db()),
      });
      const before = await snapshot();
      const preview = await lib.previewMarkPaid(db(), orgId, CUTOFF);
      await lib.confirmMarkPaid(db(), orgId, "u1", CUTOFF, preview, {
        today: TODAY,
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
        org: {
          id: orgId,
          countryCode: "GR",
          get timeZone() {
            return saved.timeZone;
          },
        },
        user: { id: "u1" },
      });
      expect(await bulk.previewMarkImportedPaid(CUTOFF)).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
      expect(
        await bulk.confirmMarkImportedPaid({
          date: CUTOFF,
          count: 1,
          total: "100.00",
        }),
      ).toMatchObject({ ok: false, error: { code: "forbidden" } });
      expect(
        (
          await db().select().from(documents).where(eq(documents.orgId, orgId))
        )[0].paidTotal,
      ).toBe("0.00");
    });

    it.each(["2999-01-01", "2026-02-30", "2026-13-01", "yesterday", ""])(
      "refuses the date %j",
      async (date) => {
        expect(await bulk.previewMarkImportedPaid(date)).toMatchObject({
          ok: false,
          error: {
            code: "invalid_input",
            issues: [{ path: "reason", message: "invalid_date" }],
          },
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
        expect(await bulk.confirmMarkImportedPaid(input)).toMatchObject({
          ok: false,
          error: { code: "invalid_input" },
        });
      }
    });

    it("owner previews, confirms, and a repeat says nothing to change", async () => {
      await seed();
      const first = await bulk.previewMarkImportedPaid(CUTOFF);
      expect(first).toEqual({
        ok: true,
        data: {
          count: 1,
          total: "100.00",
          oldest: "2026-02-10",
          newest: "2026-02-10",
          fingerprint: expect.any(String),
        },
      });
      const input = {
        date: CUTOFF,
        count: 1,
        total: "100.00",
        fingerprint: first.ok ? first.data.fingerprint : undefined,
      };
      expect(await bulk.confirmMarkImportedPaid(input)).toMatchObject({
        ok: true,
        data: { kind: "done", count: 1 },
      });
      expect(await bulk.confirmMarkImportedPaid(input)).toEqual({
        ok: true,
        data: { kind: "nothing" },
      });
    });

    it("uses the calendar of the user's time zone for today", async () => {
      saved.timeZone = "Pacific/Kiritimati";
      const tomorrowUtc = new Date(Date.now() + 86_400_000)
        .toISOString()
        .slice(0, 10);
      // Kiritimati is UTC+14: its calendar day can already be tomorrow in UTC.
      const result = await bulk.previewMarkImportedPaid(tomorrowUtc);
      const kiritimatiToday = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Pacific/Kiritimati",
      }).format(new Date());
      expect(result.ok).toBe(tomorrowUtc <= kiritimatiToday);
      saved.timeZone = "UTC";
    });

    it("is refused when myDATA is not connected", async () => {
      await db()
        .delete(countryIntegrationCredentials)
        .where(eq(countryIntegrationCredentials.orgId, orgId));
      expect(await bulk.previewMarkImportedPaid(CUTOFF)).toMatchObject({
        ok: false,
        error: {
          code: "invalid_state",
          issues: [{ path: "reason", message: "no_credentials" }],
        },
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
