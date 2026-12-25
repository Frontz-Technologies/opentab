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
} from "@opentab/db/schema";

// A document, its lines, its VAT and the expense numbers are saved together or
// not at all, per batch. A trigger makes the database fail at one step, and
// every table is compared with its state before.

const { dbHolder, getSessionMock, fakeFileBuffer, lockCalls } = vi.hoisted(
  () => ({
    dbHolder: {
      current: null as unknown as Awaited<
        ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
      >["db"],
    },
    getSessionMock: vi.fn(),
    fakeFileBuffer: { current: Buffer.from("") },
    lockCalls: [] as string[][],
  }),
);

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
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
    await expect(commit("invoices", rows, INVOICE_MAP)).rejects.toThrow();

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

  it("a document the database refuses on a line leaves no header and no line", async () => {
    const before = await snapshot();
    const result = await commit(
      "invoices",
      [invoiceRow("R-1", "BAD"), invoiceRow("R-2")],
      INVOICE_MAP,
    );
    expect(result).toMatchObject({ created: 1, failed: 1 });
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

  it("takes the shared organisation lock for the table before each batch", async () => {
    lockCalls.length = 0;
    await commit("invoices", [invoiceRow("L-1")], INVOICE_MAP);
    await commit("expenses", [expenseRow("L-E1")]);
    expect(lockCalls).toContainEqual(["import:invoice", orgId]);
    expect(lockCalls).toContainEqual(["import:expense", orgId]);
  });
});
