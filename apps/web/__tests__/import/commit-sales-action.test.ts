import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import {
  organisations,
  contacts,
  invoices,
  documents,
  documentLines,
  documentLinks,
} from "@opentab/db/schema";
import { creditedAmount } from "@/lib/books";

// Commit through importSales: the documents table takes invoices and credit
// notes once DOCUMENT_READ_KINDS names their kinds.

const {
  dbHolder,
  poolHolder,
  getSessionMock,
  recordActivityMock,
  revalidatePathMock,
  fakeFileBuffer,
} = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  // The sales transactions open on the app pool; a run can make transaction
  // number `failAt` fail with a connection code, to stop the run.
  poolHolder: { failAt: null as number | null, calls: 0 },
  getSessionMock: vi.fn(),
  recordActivityMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// inOrg opens its transaction on the app pool (lib/tenancy/scope.ts default).
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    const real = dbHolder.current;
    if (poolHolder.failAt === null) return real;
    return {
      transaction: (fn: unknown, opts?: unknown) => {
        poolHolder.calls += 1;
        if (poolHolder.calls === poolHolder.failAt)
          return Promise.reject(
            Object.assign(new Error("connection failure"), {
              code: "08006",
            }),
          );
        return real.transaction(fn as never, opts as never);
      },
    };
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: recordActivityMock,
}));
vi.mock("next/cache", () => ({ revalidatePath: revalidatePathMock }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));
// 1 USD = 0.92 EUR; a rate for anything else is "not available".
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async (_date: Date, from: string) => {
    if (from === "USD") return { rate: 0.92 };
    throw new Error("no rate");
  }),
}));
vi.mock("@/lib/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/documents")>();
  return { ...actual, DOCUMENT_READ_KINDS: ["invoice", "credit_note"] };
});

import { commitImport } from "../../app/(app)/import/[entity]/actions";

type CommitResult = {
  created: number;
  failed: number;
  skippedByUser: number;
  skippedDup?: number;
  errorCsv: string | null;
  stoppedAtRow?: number | null;
  existingDraftRows?: number[];
  success?: boolean;
  ok?: boolean;
  error?: string;
};

function rowsToCsv(rows: Record<string, string>[]): string {
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  for (const row of rows) lines.push(headers.map((h) => row[h]).join(","));
  return lines.join("\n");
}

async function commit(
  entityKey: string,
  rows: Record<string, string>[],
  skippedByUser: number[] = [],
  extra: Record<string, unknown> = {},
): Promise<CommitResult> {
  fakeFileBuffer.current = Buffer.from(rowsToCsv(rows));
  const mapping = Object.fromEntries(
    Object.keys(rows[0]).map((h) => [h, h]),
  ) as Record<string, string>;
  return (await commitImport({
    entityKey,
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping,
    skippedByUser,
    autoCreateToggles: {},
    ...extra,
  })) as CommitResult;
}

// One line: 1 x 100.00 at 24% adds up to the 124.00 total.
const line = (extra: Record<string, string>) => ({
  issueDate: "2026-04-25",
  contactName: "Acme Co",
  total: "124.00",
  itemName: "Hours",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24",
  ...extra,
});

describe("commitImport through importSales", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  const db = () => dbHolder.current;
  const docByNumber = async (n: string) =>
    (await db().select().from(documents).where(eq(documents.number, n)))[0];
  const docCount = async () => (await db().select().from(documents)).length;
  const contactCount = async (name: string) =>
    (await db().select().from(contacts).where(eq(contacts.displayName, name)))
      .length;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Test",
        slug: "t-import-sales",
        countryCode: "GR",
        defaultCurrency: "EUR",
      })
      .returning();
    orgId = org.id;
    await ctx.db
      .insert(contacts)
      .values({ orgId: org.id, displayName: "Acme Co" });
  });
  afterAll(async () => teardown());

  beforeEach(() => {
    poolHolder.failAt = null;
    poolHolder.calls = 0;
    recordActivityMock.mockReset();
    recordActivityMock.mockResolvedValue(undefined);
    revalidatePathMock.mockReset();
    getSessionMock.mockReset();
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });

  it("an accountant is refused and nothing is written", async () => {
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "accountant",
    });
    const result = await commit("invoices", [
      line({ invoiceNumber: "SA-ACC" }),
    ]);
    expect(result).toMatchObject({ ok: false, error: "forbidden" });
    expect(await docCount()).toBe(0);
  });

  it("two invoices, one wrong: 1 created, 1 failed", async () => {
    const result = await commit("invoices", [
      line({ invoiceNumber: "SA-OK" }),
      line({ invoiceNumber: "SA-BAD", itemName: "Bad Row", total: "105.00" }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 1 });
    expect(result.errorCsv).toContain("Bad Row");
    expect(result.errorCsv).toContain("errorTotalDiffers");
    expect(await docByNumber("SA-OK")).toBeDefined();
    expect(await docByNumber("SA-BAD")).toBeUndefined();
    expect(await docCount()).toBe(1);
    expect((await db().select().from(invoices)).length).toBe(0);
  });

  it('rows "INV-1 " and "INV-1" are one document with two lines', async () => {
    await commit("invoices", [
      line({ invoiceNumber: "INV-1 ", itemName: "A", total: "248.00" }),
      line({ invoiceNumber: "INV-1", itemName: "B", total: "248.00" }),
    ]);
    const doc = await docByNumber("INV-1");
    expect(doc).toBeDefined();
    const lines = await db()
      .select()
      .from(documentLines)
      .where(eq(documentLines.documentId, doc!.id));
    expect(lines).toHaveLength(2);
  });

  it("';' file, decimal comma, BOM, Greek headers: total 1234.56", async () => {
    const csv =
      "\ufeff" +
      [
        "Αριθμός;Ημερομηνία;Πελάτης;Σύνολο;Νομίσμα;Περιγραφή;Ποσότητα;Τιμή;ΦΠΑ",
        "SA-EU;2026-04-25;Acme Co;1.234,56;EUR;Work;1;1.234,56;0",
      ].join("\n");
    fakeFileBuffer.current = Buffer.from(csv, "utf8");
    const result = (await commitImport({
      entityKey: "invoices",
      importId: "tmp_00000000-0000-4000-8000-000000000000",
      mapping: {
        Αριθμός: "invoiceNumber",
        Ημερομηνία: "issueDate",
        Πελάτης: "contactName",
        Σύνολο: "total",
        Νομίσμα: "currencyCode",
        Περιγραφή: "itemName",
        Ποσότητα: "quantity",
        Τιμή: "unitPrice",
        ΦΠΑ: "taxRate",
      },
      skippedByUser: [],
      autoCreateToggles: {},
    })) as CommitResult;
    expect(result).toMatchObject({ created: 1, failed: 0 });
    expect(Number((await docByNumber("SA-EU"))!.payableTotal)).toBe(1234.56);
  });

  it("USD stores rate 0.92; XXQ is refused, no contact created", async () => {
    await commit("invoices", [
      line({ invoiceNumber: "SA-USD", currencyCode: "USD" }),
    ]);
    expect(Number((await docByNumber("SA-USD"))!.exchangeRate)).toBe(0.92);
    const result = await commit("invoices", [
      line({
        invoiceNumber: "SA-XXQ",
        currencyCode: "XXQ",
        contactName: "Never Seen Ltd",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(result.errorCsv).toContain("errorNoRate");
    expect(await contactCount("Never Seen Ltd")).toBe(0);
  });

  it("an unticked row counts as skippedByUser", async () => {
    const result = await commit(
      "invoices",
      [line({ invoiceNumber: "SA-UN" })],
      [2],
    );
    expect(result).toMatchObject({ created: 0, failed: 0, skippedByUser: 1 });
  });

  it('pricesIncludeTax: net 100.00 saved; "true" not set', async () => {
    await commit(
      "invoices",
      [line({ invoiceNumber: "SA-INCL", unitPrice: "124.00" })],
      [],
      { pricesIncludeTax: true },
    );
    const doc = await docByNumber("SA-INCL");
    expect(Number(doc!.lineNetTotal)).toBe(100);
    expect(Number(doc!.vatTotal)).toBe(24);
    const plain = await commit("invoices", [
      line({ invoiceNumber: "SA-PLAIN", unitPrice: "124.00" }),
    ]);
    expect(plain).toMatchObject({ created: 0, failed: 1 });
    expect(plain.errorCsv).toContain("errorTotalFitsWithVat");
    expect(await docByNumber("SA-PLAIN")).toBeUndefined();
    const str = await commit(
      "invoices",
      [line({ invoiceNumber: "SA-STR", unitPrice: "124.00" })],
      [],
      { pricesIncludeTax: "true" },
    );
    expect(str).toMatchObject({ created: 0, failed: 1 });
    expect(await docByNumber("SA-STR")).toBeUndefined();
  });

  it("a credit note links its parent; both paths revalidate", async () => {
    await commit("invoices", [line({ invoiceNumber: "SA-PINV" })]);
    const result = await commit("credit-notes", [
      line({
        creditNoteNumber: "SA-CN",
        total: "50.00",
        unitPrice: "50.00",
        taxRate: "0",
        reason: "return",
        parentInvoiceNumber: "SA-PINV",
      }),
    ]);
    expect(result).toMatchObject({ created: 1, failed: 0 });
    const invoice = await docByNumber("SA-PINV");
    const credit = await docByNumber("SA-CN");
    const links = await db()
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.fromDocumentId, credit!.id));
    expect(links).toHaveLength(1);
    expect(links[0].type).toBe("credits");
    expect(links[0].amount).toBe("50.00");
    expect(await creditedAmount(db(), orgId, invoice!.id)).toBe("50.00");
    expect(revalidatePathMock).toHaveBeenCalledWith("/invoices", "layout");
    expect(revalidatePathMock).toHaveBeenCalledWith("/credit-notes", "layout");
  });

  it("contact creation off: an unknown contact refuses the row, no contact added", async () => {
    const before = (await db().select().from(contacts)).length;
    const result = await commit(
      "invoices",
      [line({ invoiceNumber: "SA-NOCREATE", contactName: "Never Created Co" })],
      [],
      { autoCreateToggles: { contact: false } },
    );
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(result.errorCsv).toContain("errorContactUnknown");
    expect((await db().select().from(contacts)).length).toBe(before);
  });

  it("the same unnumbered file twice: the second run names the draft rows", async () => {
    const data = [line({ itemName: "A" }), line({ itemName: "B" })];
    const first = await commit("invoices", data);
    expect(first).toMatchObject({ created: 2, failed: 0 });
    const second = await commit("invoices", data);
    expect(second).toMatchObject({
      created: 0,
      skippedDup: 2,
      failed: 0,
    });
    expect(second.existingDraftRows).toEqual([2, 3]);
  });

  it("two equal unnumbered rows make two drafts, the rerun creates none", async () => {
    const data = [line({}), line({})];
    const first = await commit("invoices", data);
    expect(first).toMatchObject({ created: 2, failed: 0 });
    const second = await commit("invoices", data);
    expect(second).toMatchObject({ created: 0, skippedDup: 2, failed: 0 });
  });

  it("a credit note of 150.00 on an invoice of 124.00 links 124.00, a second one none", async () => {
    await commit("invoices", [line({ invoiceNumber: "SA-CAP" })]);
    const big = (over: Record<string, string>) =>
      line({
        unitPrice: "150.00",
        taxRate: "0",
        total: "150.00",
        reason: "return",
        ...over,
      });
    const first = await commit("credit-notes", [
      big({ creditNoteNumber: "SA-CAP-1", parentInvoiceNumber: "SA-CAP" }),
    ]);
    expect(first).toMatchObject({ created: 1, failed: 0 });
    const c1 = await docByNumber("SA-CAP-1");
    const links1 = await db()
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.fromDocumentId, c1!.id));
    expect(links1[0].amount).toBe("124.00");
    const second = await commit("credit-notes", [
      big({ creditNoteNumber: "SA-CAP-2", parentInvoiceNumber: "SA-CAP" }),
    ]);
    expect(second).toMatchObject({ created: 1, failed: 0 });
    const c2 = await docByNumber("SA-CAP-2");
    const links2 = await db()
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.fromDocumentId, c2!.id));
    expect(links2[0].amount).toBeNull();
  });

  it("a credit note naming a void invoice is refused", async () => {
    await commit("invoices", [line({ invoiceNumber: "SA-VOID2" })]);
    await db()
      .update(documents)
      .set({ status: "void" })
      .where(eq(documents.number, "SA-VOID2"));
    const result = await commit("credit-notes", [
      line({
        creditNoteNumber: "SA-VOID2-CN",
        parentInvoiceNumber: "SA-VOID2",
        reason: "return",
      }),
    ]);
    expect(result).toMatchObject({ created: 0, failed: 1 });
    expect(result.errorCsv).toContain("errorCreditInvoice");
  });

  it("a failing recordActivity is logged for sales and thrown for the old tables", async () => {
    recordActivityMock.mockRejectedValue(new Error("connection lost"));
    poolHolder.failAt = 2;
    const stopped = await commit("invoices", [
      line({ invoiceNumber: "SA-STOP" }),
    ]);
    expect(stopped).toMatchObject({ success: true, stoppedAtRow: 2 });
    poolHolder.failAt = null;
    const fine = await commit("invoices", [line({ invoiceNumber: "SA-FINE" })]);
    expect(fine).toMatchObject({ success: true, created: 1 });
    expect(recordActivityMock).toHaveBeenCalled();
    await expect(
      commit("contacts", [{ company: "Activity Co" }]),
    ).rejects.toThrow("connection lost");
  });
});
