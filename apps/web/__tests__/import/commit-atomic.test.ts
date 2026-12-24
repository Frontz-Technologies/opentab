import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  users,
  contacts,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
  CREDIT_NOTE_STATUS,
  activities,
  countryIntegrationSubmissions,
} from "@opentab/db/schema";

// A document, its lines, its VAT and the expense numbers are saved together or
// not at all, per batch. A trigger makes the database fail at one step, and
// every table is compared with its state before.

const { dbHolder, getSessionMock, fakeFileBuffer, lockCalls, tCalls } =
  vi.hoisted(() => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    fakeFileBuffer: { current: Buffer.from("") },
    lockCalls: [] as string[][],
    tCalls: [] as [string, unknown][],
  }));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string, values?: unknown) => {
    tCalls.push([key, values]);
    return key;
  },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tenancy/lock")>();
  return {
    lockOrgWork: (...args: Parameters<typeof actual.lockOrgWork>) => {
      lockCalls.push([args[1], args[2]]);
      return actual.lockOrgWork(...args);
    },
  };
});
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { ensureCategoriesSeeded } from "@/lib/expenses";
import { commitImport } from "../../app/(app)/import/[entity]/actions";

type Row = Record<string, string>;
type Step = "lines" | "totals" | "numbers" | "activity" | "";

const INVOICE_MAP = {
  invoiceNumber: "invoiceNumber",
  issueDate: "issueDate",
  contactName: "contactName",
  total: "total",
  itemName: "itemName",
  quantity: "quantity",
  unitPrice: "unitPrice",
  taxRate: "taxRate",
};
const CREDIT_MAP = { ...INVOICE_MAP, reason: "reason" } as Record<
  string,
  string
>;
delete CREDIT_MAP.invoiceNumber;
CREDIT_MAP.creditNoteNumber = "creditNoteNumber";

const invoiceRow = (number: string, item = "Hours"): Row => ({
  invoiceNumber: number,
  issueDate: "2026-04-25",
  contactName: "Acme Co",
  total: "124.00",
  itemName: item,
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24",
});
const creditRow = (number: string): Row => ({
  creditNoteNumber: number,
  issueDate: "2026-04-25",
  contactName: "Acme Co",
  total: "124.00",
  reason: "return",
  itemName: "Refund",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24",
});
const expenseRow = (ref: string): Row => ({
  expenseDate: "2026-04-25",
  total: "100.00",
  supplierInvoiceNumber: ref,
});

function commit(entityKey: string, rows: Row[], mapping?: Row) {
  const headers = Object.keys(rows[0]);
  fakeFileBuffer.current = Buffer.from(
    [
      headers.join(","),
      ...rows.map((r) => headers.map((h) => r[h]).join(",")),
    ].join("\n"),
  );
  return commitImport({
    entityKey,
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: mapping ?? Object.fromEntries(headers.map((h) => [h, h])),
    skippedByUser: [],
    autoCreateToggles: {},
  });
}

describe("commitImport saves a batch whole or not at all", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    await ctx.db
      .insert(users)
      .values({ id: "user-1", email: "u1@e.test", name: "User" });
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Test", slug: "t-import-atomic", countryCode: "GR" })
      .returning();
    orgId = org.id;
    await ctx.db.insert(contacts).values({ orgId, displayName: "Acme Co" });
    await ensureCategoriesSeeded(orgId, "GR");
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
    const ddl = [
      `CREATE FUNCTION fail_at(step text) RETURNS boolean AS $$
         SELECT current_setting('test.fail', true) = step $$ LANGUAGE sql`,
      `CREATE FUNCTION fail_line() RETURNS trigger AS $$
         BEGIN
           IF fail_at('lines') OR NEW.name = 'BOOM' THEN
             RAISE EXCEPTION 'injected line failure';
           END IF;
           IF NEW.name = 'BAD' THEN
             RAISE EXCEPTION 'injected line refusal' USING ERRCODE = '23514';
           END IF;
           RETURN NEW;
         END; $$ LANGUAGE plpgsql`,
      `CREATE FUNCTION fail_totals() RETURNS trigger AS $$
         BEGIN
           IF fail_at('totals') AND NEW.tax_amount <> OLD.tax_amount THEN
             RAISE EXCEPTION 'injected totals failure';
           END IF;
           RETURN NEW;
         END; $$ LANGUAGE plpgsql`,
      `CREATE FUNCTION fail_numbers() RETURNS trigger AS $$
         BEGIN
           IF fail_at('numbers') AND NEW.expense_number NOT LIKE 'pending-%' THEN
             RAISE EXCEPTION 'injected number failure';
           END IF;
           RETURN NEW;
         END; $$ LANGUAGE plpgsql`,
      `CREATE FUNCTION fail_activity() RETURNS trigger AS $$
         BEGIN
           IF fail_at('activity') THEN
             RAISE EXCEPTION 'injected activity failure';
           END IF;
           RETURN NEW;
         END; $$ LANGUAGE plpgsql`,
      `CREATE TRIGGER t_line BEFORE INSERT ON invoice_item
         FOR EACH ROW EXECUTE FUNCTION fail_line()`,
      `CREATE TRIGGER t_cn_line BEFORE INSERT ON credit_note_item
         FOR EACH ROW EXECUTE FUNCTION fail_line()`,
      `CREATE TRIGGER t_totals BEFORE UPDATE ON invoice
         FOR EACH ROW EXECUTE FUNCTION fail_totals()`,
      `CREATE TRIGGER t_cn_totals BEFORE UPDATE ON credit_note
         FOR EACH ROW EXECUTE FUNCTION fail_totals()`,
      `CREATE TRIGGER t_numbers BEFORE UPDATE ON expense
         FOR EACH ROW EXECUTE FUNCTION fail_numbers()`,
      `CREATE TRIGGER t_activity BEFORE INSERT ON activities
         FOR EACH ROW EXECUTE FUNCTION fail_activity()`,
    ];
    for (const statement of ddl) await ctx.db.execute(sql.raw(statement));
  });

  afterAll(async () => teardown());

  const failAt = (step: Step) =>
    db().execute(sql.raw(`SET test.fail = '${step}'`));
  beforeEach(() => failAt(""));

  // Every table of the schema, as sorted JSON rows.
  async function snapshot(): Promise<Record<string, string[]>> {
    const list = await db().execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'
          order by 1`,
    );
    const out: Record<string, string[]> = {};
    for (const { tablename } of list.rows) {
      const res = await db().execute<{ r: unknown }>(
        sql.raw(`select to_jsonb(t) as r from "${tablename}" t`),
      );
      out[tablename] = res.rows.map((x) => JSON.stringify(x.r)).sort();
    }
    return out;
  }

  const cases: {
    name: string;
    entity: string;
    rows: () => Row[];
    mapping?: Row;
    step: Step;
  }[] = [
    {
      name: "invoice, fails after the headers (on the first line)",
      entity: "invoices",
      rows: () => [invoiceRow("A-1")],
      mapping: INVOICE_MAP,
      step: "lines",
    },
    {
      name: "invoice, fails after the lines (on the VAT total)",
      entity: "invoices",
      rows: () => [invoiceRow("A-2")],
      mapping: INVOICE_MAP,
      step: "totals",
    },
    {
      name: "invoice, fails on the activity entry",
      entity: "invoices",
      rows: () => [invoiceRow("A-3")],
      mapping: INVOICE_MAP,
      step: "activity",
    },
    {
      name: "credit note, fails after the headers",
      entity: "credit-notes",
      rows: () => [creditRow("C-1")],
      mapping: CREDIT_MAP,
      step: "lines",
    },
    {
      name: "credit note, fails after the lines",
      entity: "credit-notes",
      rows: () => [creditRow("C-2")],
      mapping: CREDIT_MAP,
      step: "totals",
    },
    {
      name: "expense, fails on the number",
      entity: "expenses",
      rows: () => [expenseRow("E-1"), expenseRow("E-2")],
      step: "numbers",
    },
    {
      name: "expense, fails on the activity entry",
      entity: "expenses",
      rows: () => [expenseRow("E-3")],
      step: "activity",
    },
  ];

  it.each(cases)(
    "$name: nothing is left, and the next import completes it",
    async ({ entity, rows, mapping, step }) => {
      const before = await snapshot();
      await failAt(step);
      await expect(commit(entity, rows(), mapping)).rejects.toThrow();
      await failAt("");
      expect(await snapshot()).toEqual(before);

      const again = await commit(entity, rows(), mapping);
      expect(again).toMatchObject({
        success: true,
        created: rows().length,
        failed: 0,
      });
    },
  );

  it("a failed batch leaves the batches before it whole", async () => {
    // 120 one-line invoices: a batch holds about 100 rows, so the 110th sits in
    // the second batch. Its line fails; the first batch stays complete.
    const rows = Array.from({ length: 120 }, (_, i) =>
      invoiceRow(`B-${i}`, i === 110 ? "BOOM" : "Hours"),
    );
    expect(await commit("invoices", rows, INVOICE_MAP)).toMatchObject({
      ok: false,
    });

    const headers = await db().select().from(invoices);
    const lines = await db().select().from(invoiceItems);
    expect(
      headers.filter((h) => h.invoiceNumber?.startsWith("B-")),
    ).toHaveLength(100);
    for (const h of headers.filter((x) => x.invoiceNumber?.startsWith("B-"))) {
      expect(h.taxAmount, h.invoiceNumber ?? "").toBe("24.00");
      expect(lines.filter((l) => l.invoiceId === h.id)).toHaveLength(1);
    }

    const fixed = rows.map((r) => ({ ...r, itemName: "Hours" }));
    const again = await commit("invoices", fixed, INVOICE_MAP);
    expect(again).toMatchObject({ created: 20, skippedDup: 100, failed: 0 });
  });

  it("a crash in a later batch tells the user what was saved and leaves a run entry", async () => {
    const rows = Array.from({ length: 120 }, (_, i) =>
      invoiceRow(`K-${i}`, i === 110 ? "BOOM" : "Hours"),
    );
    const entries = async () =>
      (await db().select().from(activities)).filter(
        (a) => a.type === "import.run_completed",
      );
    const prior = (await entries()).length;
    const result = await commit("invoices", rows, INVOICE_MAP);
    expect(result).toMatchObject({
      ok: false,
      error: "errorInterrupted",
    });
    expect(tCalls).toContainEqual(["errorInterrupted", { count: 100 }]);
    const now = await entries();
    expect(now).toHaveLength(prior + 1);
    expect(now.at(-1)?.payload).toMatchObject({
      created: 100,
      interrupted: true,
    });
  });

  it("a crash that also stops the run entry still tells the user what was saved", async () => {
    const rows = Array.from({ length: 120 }, (_, i) =>
      invoiceRow(`W-${i}`, i === 110 ? "BOOM" : "Hours"),
    );
    const entries = async () =>
      (await db().select().from(activities)).filter(
        (a) => a.type === "import.run_completed",
      );
    const prior = (await entries()).length;
    // The entry is refused too, as when the database goes away after batch 1.
    await failAt("activity");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let result;
    try {
      result = await commit("invoices", rows, INVOICE_MAP);
    } finally {
      spy.mockRestore();
      await failAt("");
    }
    expect(result).toMatchObject({ ok: false, error: "errorInterrupted" });
    expect(tCalls).toContainEqual(["errorInterrupted", { count: 100 }]);
    expect(await entries()).toHaveLength(prior);
  });

  it("a document the database refuses on a line leaves no header and no line", async () => {
    const before = await snapshot();
    const result = await commit(
      "invoices",
      [invoiceRow("R-1", "BAD"), invoiceRow("R-2")],
      INVOICE_MAP,
    );
    expect(result).toMatchObject({ created: 1, failed: 1 });
    const entry = (await db().select().from(activities))
      .filter((a) => a.type === "import.run_completed")
      .at(-1);
    expect(entry?.payload).toMatchObject({ created: 1, failed: 1 });
    const headers = await db().select().from(invoices);
    expect(headers.map((h) => h.invoiceNumber)).not.toContain("R-1");
    expect(headers.map((h) => h.invoiceNumber)).toContain("R-2");
    const after = await snapshot();
    // Only R-2 (header, line) and the run entry are new.
    expect(after.invoice.length - before.invoice.length).toBe(1);
    expect(after.invoice_item.length - before.invoice_item.length).toBe(1);
  });

  it("a batch retried by document is saved whole: a later failure undoes the documents saved before it", async () => {
    const before = await snapshot();
    // The first document is refused, so the batch is retried one document at
    // a time; the third fails for another reason and takes the second with it.
    await expect(
      commit(
        "invoices",
        [
          invoiceRow("S-1", "BAD"),
          invoiceRow("S-2"),
          invoiceRow("S-3", "BOOM"),
        ],
        INVOICE_MAP,
      ),
    ).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });

  it("logs the counts of an import and no row of the file", async () => {
    const lines: string[] = [];
    const spies = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((m) => void lines.push(m)),
    );
    try {
      const result = await commit(
        "invoices",
        [invoiceRow("G-1", "BAD"), invoiceRow("G-2")],
        INVOICE_MAP,
      );
      expect(result.failed).toBe(1);
      expect(result.errorCsv).toContain("Acme Co");
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    const entry = lines.find((l) => l.includes('"import committed"'));
    expect(JSON.parse(entry!)).toMatchObject({ created: 1, failed: 1 });
    expect(lines.join("\n")).not.toContain("Acme Co");
  });

  it("a second import of the same file changes nothing but the run entry", async () => {
    const rows = [invoiceRow("T-1"), invoiceRow("T-2")];
    await commit("invoices", rows, INVOICE_MAP);
    const before = await snapshot();
    const again = await commit("invoices", rows, INVOICE_MAP);
    expect(again).toMatchObject({ created: 0, skippedDup: 2, failed: 0 });
    const after = await snapshot();
    expect(after.activities).toHaveLength(before.activities.length + 1);
    expect({ ...after, activities: [] }).toEqual({
      ...before,
      activities: [],
    });
  });

  describe("a second import of the same file", () => {
    const seedLegacy = async (
      number: string,
      opts: {
        lines: boolean;
        tax: string;
        extra?: Partial<typeof invoices.$inferInsert>;
      },
    ) => {
      const [contact] = await db().select().from(contacts);
      const key = await legacyKey("invoices", number);
      const [h] = await db()
        .insert(invoices)
        .values({
          orgId,
          contactId: contact.id,
          status: 2,
          invoiceNumber: number,
          issueDate: "2026-04-25",
          currencyCode: "EUR",
          exchangeRate: "1.000000",
          subtotal: "124.00",
          taxAmount: opts.tax,
          total: "124.00",
          balance: "124.00",
          contactName: "Acme Co",
          importIdempotencyKey: key,
          ...opts.extra,
        })
        .returning();
      if (opts.lines) {
        await db().insert(invoiceItems).values({
          invoiceId: h.id,
          sortOrder: 0,
          name: "Hours",
          quantity: "1",
          unitPrice: "100.00",
          taxRate: "24.00",
          taxAmount: "24.00",
          lineTotal: "124.00",
        });
      }
      return h.id;
    };
    async function legacyKey(entity: "invoices", number: string) {
      const { getImporter } = await import("@/lib/import/importers");
      const { computeIdempotencyKey } =
        await import("@/lib/import/core/idempotency");
      return computeIdempotencyKey(
        getImporter(entity).idempotencyKeyParts(
          { invoiceNumber: number } as never,
          orgId,
        ),
      );
    }

    it("adds the lines and the VAT to a header the old import left alone", async () => {
      const id = await seedLegacy("L-1", { lines: false, tax: "0.00" });
      const result = await commit("invoices", [invoiceRow("L-1")], INVOICE_MAP);
      expect(result).toMatchObject({ created: 0, skippedDup: 1, failed: 0 });
      const [h] = await db()
        .select()
        .from(invoices)
        .where(sql`id = ${id}`);
      const lines = await db()
        .select()
        .from(invoiceItems)
        .where(sql`invoice_id = ${id}`);
      expect(lines).toHaveLength(1);
      expect([h.taxAmount, h.subtotal]).toEqual(["24.00", "100.00"]);
    });

    it("repairs a VAT total of 0 that has lines with VAT, and nothing else", async () => {
      const id = await seedLegacy("L-2", { lines: true, tax: "0.00" });
      // A cent off the sum of its lines: only a header at 0 is repaired.
      const sound = await seedLegacy("L-3", { lines: true, tax: "24.01" });
      const before = await snapshot();
      await commit(
        "invoices",
        [invoiceRow("L-2"), invoiceRow("L-3")],
        INVOICE_MAP,
      );
      const [fixed] = await db()
        .select()
        .from(invoices)
        .where(sql`id = ${id}`);
      expect(fixed.taxAmount).toBe("24.00");
      const after = await snapshot();
      expect(after.invoice_item).toEqual(before.invoice_item);
      const untouched = (await db().select().from(invoices)).find(
        (h) => h.id === sound,
      );
      expect(untouched?.taxAmount).toBe("24.01");
      // A third run changes nothing at all but the run entry.
      const settled = await snapshot();
      await commit(
        "invoices",
        [invoiceRow("L-2"), invoiceRow("L-3")],
        INVOICE_MAP,
      );
      const last = await snapshot();
      expect(last.activities).toHaveLength(settled.activities.length + 1);
      expect({ ...last, activities: [] }).toEqual({
        ...settled,
        activities: [],
      });
    });

    const runEntries = async () =>
      (await db().select().from(activities))
        .filter((a) => a.type === "import.run_completed")
        .map((a) => a.payload);
    const updates = async () =>
      (await db().select().from(activities)).filter(
        (a) => a.type === "invoice.updated",
      );

    it("repairs a sent and a paid invoice, each with an activity and a count", async () => {
      const old = new Date("2026-01-01T00:00:00Z");
      const sent = await seedLegacy("M-1", {
        lines: true,
        tax: "0.00",
        extra: { status: 2, updatedAt: old },
      });
      const paid = await seedLegacy("M-2", {
        lines: true,
        tax: "0.00",
        extra: { status: 4, updatedAt: old, balance: "0.00" },
      });
      const prior = (await updates()).length;
      const rows = [invoiceRow("M-1"), invoiceRow("M-2")];
      const result = await commit("invoices", rows, INVOICE_MAP);
      expect(result).toMatchObject({ completed: 2, skippedDup: 2, failed: 0 });
      for (const id of [sent, paid]) {
        const [h] = await db()
          .select()
          .from(invoices)
          .where(sql`id = ${id}`);
        expect([h.taxAmount, h.subtotal, h.total]).toEqual([
          "24.00",
          "100.00",
          "124.00",
        ]);
        expect(h.updatedAt.getTime()).toBeGreaterThan(old.getTime());
        const mine = (await updates()).filter((a) => a.entityId === id);
        expect(mine).toHaveLength(1);
        expect(mine[0].userId).toBe("user-1");
        expect(mine[0].payload).toMatchObject({
          source: "import",
          linesAdded: 0,
          oldTaxAmount: "0.00",
          newTaxAmount: "24.00",
          oldSubtotal: "124.00",
          newSubtotal: "100.00",
        });
      }
      expect((await runEntries()).at(-1)).toMatchObject({
        completed: 2,
        skippedDup: 2,
        created: 0,
        failed: 0,
      });
      // A second run completes nothing and writes no further update.
      const again = await commit("invoices", rows, INVOICE_MAP);
      expect((again as { completed?: number }).completed).toBe(0);
      expect(await updates()).toHaveLength(prior + 2);
    });

    it("counts a new document as created, not as completed, and writes no update", async () => {
      const prior = (await updates()).length;
      const result = await commit("invoices", [invoiceRow("N-1")], INVOICE_MAP);
      expect(result).toMatchObject({ created: 1, failed: 0 });
      expect((result as { completed?: number }).completed).toBe(0);
      expect(await updates()).toHaveLength(prior);
    });

    it("does not repair a header without lines whose total differs from the file", async () => {
      await seedLegacy("D-1", {
        lines: false,
        tax: "0.00",
        extra: { total: "10.00", subtotal: "10.00", balance: "10.00" },
      });
      const before = await snapshot();
      const result = await commit("invoices", [invoiceRow("D-1")], INVOICE_MAP);
      expect(result).toMatchObject({ created: 0, completed: 0, failed: 1 });
      expect(result.errorCsv).toContain("D-1");
      const after = await snapshot();
      expect({ ...after, activities: [] }).toEqual({
        ...before,
        activities: [],
      });
    });

    it.each([
      ["cancelled", { status: 5 }],
      ["external", { origin: "external" }],
      ["a different issue date", { issueDate: "2026-05-01" }],
      ["a different currency", { currencyCode: "USD" }],
      ["a different contact", "contact"],
    ] as const)(
      "does not complete a header without lines that is %s",
      async (name, extra) => {
        const number = `X-${name.replace(/\W/g, "")}`;
        let fields: Partial<typeof invoices.$inferInsert> = {};
        if (extra === "contact") {
          const [c] = await db()
            .insert(contacts)
            .values({ orgId, displayName: "Other Co" })
            .returning();
          fields = { contactId: c.id };
        } else fields = extra as typeof fields;
        await seedLegacy(number, { lines: false, tax: "0.00", extra: fields });
        const before = await snapshot();
        const result = await commit(
          "invoices",
          [invoiceRow(number)],
          INVOICE_MAP,
        );
        expect(result).toMatchObject({ completed: 0, failed: 1 });
        const after = await snapshot();
        expect(after.invoice).toEqual(before.invoice);
        expect(after.invoice_item).toEqual(before.invoice_item);
      },
    );

    it("does not complete a header that was reported to a tax authority", async () => {
      const id = await seedLegacy("X-reported", { lines: false, tax: "0.00" });
      await db().insert(countryIntegrationSubmissions).values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        invoiceId: id,
      });
      const before = await snapshot();
      const result = await commit(
        "invoices",
        [invoiceRow("X-reported")],
        INVOICE_MAP,
      );
      expect(result).toMatchObject({ completed: 0, failed: 1 });
      const after = await snapshot();
      expect(after.invoice).toEqual(before.invoice);
      expect(after.invoice_item).toEqual(before.invoice_item);
    });

    it("does not repair the VAT of a cancelled invoice that has lines", async () => {
      await seedLegacy("X-cancelledvat", {
        lines: true,
        tax: "0.00",
        extra: { status: 5 },
      });
      const before = await snapshot();
      const result = await commit(
        "invoices",
        [invoiceRow("X-cancelledvat")],
        INVOICE_MAP,
      );
      expect(result).toMatchObject({ completed: 0, failed: 1 });
      expect((await snapshot()).invoice).toEqual(before.invoice);
    });

    it("counts the lines it adds, not the documents", async () => {
      const id = await seedLegacy("LA-1", { lines: false, tax: "0.00" });
      const two = [
        { ...invoiceRow("LA-1", "A"), unitPrice: "50.00" },
        { ...invoiceRow("LA-1", "B"), unitPrice: "50.00" },
      ];
      await commit("invoices", two, INVOICE_MAP);
      const mine = (await updates()).filter((a) => a.entityId === id);
      expect(mine).toHaveLength(1);
      expect(mine[0].payload).toMatchObject({ linesAdded: 2 });
    });

    it.each([
      ["external", { origin: "external" }],
      ["reported to a tax authority", "reported"],
    ] as const)(
      "does not repair the VAT of an invoice that has lines and is %s",
      async (name, extra) => {
        const number = `X-${name.replace(/\W/g, "")}vat`;
        const id = await seedLegacy(number, {
          lines: true,
          tax: "0.00",
          extra: extra === "reported" ? {} : extra,
        });
        if (extra === "reported") {
          await db().insert(countryIntegrationSubmissions).values({
            orgId,
            countryCode: "GR",
            kind: "mydata",
            invoiceId: id,
          });
        }
        const before = await snapshot();
        const result = await commit(
          "invoices",
          [invoiceRow(number)],
          INVOICE_MAP,
        );
        expect(result).toMatchObject({ completed: 0, failed: 1 });
        expect((await snapshot()).invoice).toEqual(before.invoice);
      },
    );

    it("does not repair a header with lines whose stored total differs from the file", async () => {
      await seedLegacy("D-2", {
        lines: true,
        tax: "0.00",
        extra: { total: "10.00", subtotal: "10.00", balance: "10.00" },
      });
      const before = await snapshot();
      const result = await commit("invoices", [invoiceRow("D-2")], INVOICE_MAP);
      expect(result).toMatchObject({ completed: 0, failed: 1 });
      expect((await snapshot()).invoice).toEqual(before.invoice);
    });

    // Rows that share one key are one document whose lines do not add up to
    // its total: refused whole and written nowhere. Telling the twins apart
    // is a later change.
    describe("a document that the file lists twice", () => {
      const twice = async (rows: Row[]) => {
        const result = await commit("invoices", rows, INVOICE_MAP);
        const made = (await db().select().from(invoices)).filter((h) =>
          rows.some(
            (r) =>
              r.invoiceNumber.toLowerCase() ===
              (h.invoiceNumber ?? "").toLowerCase(),
          ),
        );
        return { result, made };
      };

      it("is refused when its rows name the contact in another case", async () => {
        const { result, made } = await twice([
          { ...invoiceRow("ZQ-1"), contactName: "Acme Co" },
          { ...invoiceRow("zq-1"), contactName: "ACME CO" },
        ]);
        expect(result).toMatchObject({ created: 0, failed: 2 });
        expect(result.errorCsv).toContain("errorDocumentTotalDiffers");
        expect(made).toHaveLength(0);
      });

      it("is refused when its numbers differ in case and its second row has another total", async () => {
        const { result, made } = await twice([
          invoiceRow("ZQ-2"),
          { ...invoiceRow("zq-2"), total: "62.00", unitPrice: "50.00" },
        ]);
        expect(result).toMatchObject({ created: 0, failed: 2 });
        expect(made).toHaveLength(0);
      });

      it("is refused when its rows have no number and name the contact in another case", async () => {
        const rows = [
          { ...invoiceRow(""), contactName: "Acme Co" },
          { ...invoiceRow(""), contactName: "ACME CO" },
        ];
        const result = await commit("invoices", rows, INVOICE_MAP);
        expect(result).toMatchObject({ created: 0, failed: 2 });
      });
    });

    it("leaves a real zero VAT alone", async () => {
      const zero = { ...invoiceRow("L-4"), total: "100.00", taxRate: "0" };
      await commit("invoices", [zero], INVOICE_MAP);
      const [h] = await db()
        .select()
        .from(invoices)
        .where(sql`invoice_number = 'L-4'`);
      const before = JSON.stringify(h);
      await commit("invoices", [zero], INVOICE_MAP);
      const [again] = await db()
        .select()
        .from(invoices)
        .where(sql`invoice_number = 'L-4'`);
      expect(JSON.stringify(again)).toBe(before);
      expect(h.taxAmount).toBe("0.00");
    });

    it("completes credit notes the same way", async () => {
      const [contact] = await db().select().from(contacts);
      const { getImporter } = await import("@/lib/import/importers");
      const { computeIdempotencyKey } =
        await import("@/lib/import/core/idempotency");
      const key = computeIdempotencyKey(
        getImporter("credit-notes").idempotencyKeyParts(
          { creditNoteNumber: "C-9" } as never,
          orgId,
        ),
      );
      const [h] = await db()
        .insert(creditNotes)
        .values({
          orgId,
          contactId: contact.id,
          status: 3,
          creditNoteNumber: "C-9",
          issueDate: "2026-04-25",
          currencyCode: "EUR",
          exchangeRate: "1.000000",
          subtotal: "124.00",
          taxAmount: "0.00",
          total: "124.00",
          contactName: "Acme Co",
          reason: "return",
          importIdempotencyKey: key,
        })
        .returning();
      await commit("credit-notes", [creditRow("C-9")], CREDIT_MAP);
      const lines = await db()
        .select()
        .from(creditNoteItems)
        .where(sql`credit_note_id = ${h.id}`);
      const [fixed] = await db()
        .select()
        .from(creditNotes)
        .where(sql`id = ${h.id}`);
      expect(lines).toHaveLength(1);
      expect(fixed.taxAmount).toBe("24.00");
    });

    describe("credit notes", () => {
      const seedCredit = async (
        number: string,
        extra: Partial<typeof creditNotes.$inferInsert> = {},
        lines = false,
      ) => {
        const [contact] = await db().select().from(contacts);
        const { getImporter } = await import("@/lib/import/importers");
        const { computeIdempotencyKey } =
          await import("@/lib/import/core/idempotency");
        const [h] = await db()
          .insert(creditNotes)
          .values({
            orgId,
            contactId: contact.id,
            status: 3,
            creditNoteNumber: number,
            issueDate: "2026-04-25",
            currencyCode: "EUR",
            exchangeRate: "1.000000",
            subtotal: "124.00",
            taxAmount: "0.00",
            total: "124.00",
            contactName: "Acme Co",
            reason: "return",
            importIdempotencyKey: computeIdempotencyKey(
              getImporter("credit-notes").idempotencyKeyParts(
                { creditNoteNumber: number } as never,
                orgId,
              ),
            ),
            ...extra,
          })
          .returning();
        if (lines) {
          await db().insert(creditNoteItems).values({
            creditNoteId: h.id,
            sortOrder: 0,
            name: "Refund",
            quantity: "1",
            unitPrice: "100.00",
            taxRate: "24.00",
            taxAmount: "24.00",
            lineTotal: "124.00",
          });
        }
        return h.id;
      };

      it("records the completion as a credit note update, by the user", async () => {
        const id = await seedCredit("CA-1");
        await commit("credit-notes", [creditRow("CA-1")], CREDIT_MAP);
        const mine = (await db().select().from(activities)).filter(
          (a) => a.entityId === id,
        );
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({
          entityType: "credit_note",
          type: "credit_note.updated",
          userId: "user-1",
        });
        expect(mine[0].payload).toMatchObject({
          source: "import",
          linesAdded: 1,
        });
      });

      it("does not complete a cancelled credit note", async () => {
        await seedCredit("CA-2", { status: CREDIT_NOTE_STATUS.CANCELLED });
        const before = await snapshot();
        const result = await commit(
          "credit-notes",
          [creditRow("CA-2")],
          CREDIT_MAP,
        );
        expect(result).toMatchObject({ completed: 0, failed: 1 });
        const after = await snapshot();
        expect(after.credit_note).toEqual(before.credit_note);
        expect(after.credit_note_item).toEqual(before.credit_note_item);
      });

      it("does not complete a credit note that was reported to a tax authority", async () => {
        const id = await seedCredit("CA-3");
        await db().insert(countryIntegrationSubmissions).values({
          orgId,
          countryCode: "GR",
          kind: "mydata",
          creditNoteId: id,
        });
        const before = await snapshot();
        const result = await commit(
          "credit-notes",
          [creditRow("CA-3")],
          CREDIT_MAP,
        );
        expect(result).toMatchObject({ completed: 0, failed: 1 });
        const after = await snapshot();
        expect(after.credit_note).toEqual(before.credit_note);
        expect(after.credit_note_item).toEqual(before.credit_note_item);
      });
    });
  });

  it("takes the shared organisation lock for the table before each batch", async () => {
    lockCalls.length = 0;
    await commit("invoices", [invoiceRow("L-1")], INVOICE_MAP);
    await commit("expenses", [expenseRow("L-E1")]);
    expect(lockCalls).toContainEqual(["import:invoice", orgId]);
    expect(lockCalls).toContainEqual(["import:expense", orgId]);
  });
});
