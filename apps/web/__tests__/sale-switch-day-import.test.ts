import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import {
  contacts,
  documents,
  expenses,
  inboundDocuments,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import {
  getOutstanding,
  getVatPosition,
  listOutstandingInvoices,
} from "@/lib/reports";
import { nextNumber } from "@/lib/books";
import { salePdfData } from "@/lib/invoicing/sale-pdf-data";
import { collectPackageDocuments } from "@/lib/accountant-package/collect-documents";
import { storeImportTempFile } from "@/lib/expenses/file-storage";
import {
  buildToolContext,
  runCatalogueTool,
} from "./helpers/tool-catalogue-db";
import { ctxFor, ORG, USER, setupDb } from "./helpers/capability-fixtures";
import {
  END,
  figures,
  oldSaleTableCounts,
  START,
  TODAY,
} from "./helpers/sale-day";
import { setSharedDb } from "./helpers/shared-db-mock";
import { asApp } from "./books/writer-fixtures";
import { invoice as mydataInvoice } from "./helpers/mydata-sync-fixtures";

const h = vi.hoisted(() => ({ db: undefined as unknown }));
const { getSessionMock } = vi.hoisted(() => ({ getSessionMock: vi.fn() }));

// Only the connection, the session and the org lock are mocked: the import and
// the sync run through the real code, on the test database, with the real
// books, reports, numbering and local file storage.
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
// inOrg opens its transaction on the app pool; the test db stands in for it.
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return h.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));

import { commitImport } from "../app/(app)/import/[entity]/actions";

const mydata = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${mydata}/record-dispatch`);
const { emptyCounts } = await import(`${mydata}/counts`);
const { previewMarkPaid, confirmMarkPaid } = await import(
  `${mydata}/mark-paid`
);

type CommitResult = {
  created: number;
  failed: number;
  skippedDup?: number;
};

type DocView = {
  id: string;
  number: string | null;
  totals: { payableTotal: string };
};

let db: Db;
let teardown: () => Promise<void>;
let ctx: ReturnType<typeof ctxFor>;
let uploadsDir: string;
const savedUploadsDir = process.env.UPLOADS_DIR;

async function run(name: Parameters<typeof execute>[0], input: unknown) {
  const result = await execute(name, input, ctx);
  if (!result.ok) {
    throw new Error(
      `${String(name)} was refused: ${JSON.stringify(result.error)}`,
    );
  }
  return result.data as DocView;
}

// The file the import page would have uploaded: stored as a temp file, then
// committed through the real action.
async function commitFile(
  entityKey: string,
  rows: Record<string, string>[],
): Promise<CommitResult> {
  const headers = Object.keys(rows[0]);
  const csv = [
    headers.join(","),
    ...rows.map((row) => headers.map((name) => row[name]).join(",")),
  ].join("\n");
  const importId = `tmp_${randomUUID()}`;
  await storeImportTempFile(ORG, importId, Buffer.from(csv), "import.csv");
  const mapping = Object.fromEntries(headers.map((name) => [name, name]));
  return (await commitImport({
    entityKey,
    importId,
    mapping,
    skippedByUser: [],
    autoCreateToggles: {},
  })) as CommitResult;
}

// One line: 1 x 1,000.00 at 24% is a 1,240.00 total.
const CLIENT = "ΑΦΟΙ ΠΑΠΑΔΟΠΟΥΛΟΥ & Söhne";
const invoiceFile = [
  {
    invoiceNumber: "OLD-7",
    issueDate: "2026-12-01",
    contactName: CLIENT,
    total: "1240.00",
    dueDate: "2026-12-15",
    itemName: "Work",
    quantity: "1",
    unitPrice: "1000.00",
    taxRate: "24",
  },
];
// 1 x 100.00 at 24% credits OLD-7 with 124.00.
const creditFile = [
  {
    creditNoteNumber: "OLD-C1",
    issueDate: "2026-12-10",
    contactName: CLIENT,
    total: "124.00",
    reason: "return",
    parentInvoiceNumber: "OLD-7",
    itemName: "Work",
    quantity: "1",
    unitPrice: "100.00",
    taxRate: "24",
  },
];

// The sync's one sale of client C: net 1,000.00 at 24%, 200.00 kept back, so
// 1,040.00 payable. The number is the series and the aa joined.
const SYNC_MARK = "400000000000900";
const syncedSale = () =>
  mydataInvoice(SYNC_MARK, {
    counterpartVat: "987654321",
    counterpartName: "Client C",
    date: "2026-12-20",
    aa: "900",
    series: "A",
    lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
    summary: { totalWithheldAmount: "200.00" },
  });
const syncCtx = () => ({
  orgId: ORG,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
  documentKinds: ["invoice", "credit_note"] as const,
});
const syncedDoc = async () => {
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, ORG),
        eq(inboundDocuments.externalRef, SYNC_MARK),
      ),
    );
  return row;
};

// Vitest 5 has no `describe.sequential`; tests in one file run in order anyway.
describe("the second half of the day: an imported sale", () => {
  beforeAll(async () => {
    // The import stores its CSV in the local uploads folder: point it at a
    // temp directory so the run leaves nothing in the repository.
    uploadsDir = await mkdtemp(join(tmpdir(), "sale-day-import-"));
    process.env.UPLOADS_DIR = uploadsDir;
    const setup = await setupDb();
    db = setup.db;
    teardown = setup.teardown;
    h.db = db;
    setSharedDb(db);
    ctx = ctxFor(db);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
    getSessionMock.mockResolvedValue({
      org: { id: ORG },
      user: { id: USER },
      role: "owner",
    });
  });

  afterAll(async () => {
    vi.useRealTimers();
    await teardown();
    if (savedUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = savedUploadsDir;
    await rm(uploadsDir, { recursive: true, force: true });
  });

  it("1. the invoice file lands as an issued document", async () => {
    const result = await commitFile("invoices", invoiceFile);
    expect(result).toMatchObject({ created: 1, failed: 0 });
    expect(await figures(db)).toEqual({
      revenue: "1000.00",
      vat: "240.00",
      open: "1240.00",
    });
  });

  it("2. the credit note file nets the day down", async () => {
    const result = await commitFile("credit-notes", creditFile);
    expect(result).toMatchObject({ created: 1, failed: 0 });
    expect(await figures(db)).toEqual({
      revenue: "900.00",
      vat: "216.00",
      open: "1116.00",
    });
  });

  it("3. both files again create nothing", async () => {
    const invoices = await commitFile("invoices", invoiceFile);
    const notes = await commitFile("credit-notes", creditFile);
    expect(invoices.created).toBe(0);
    expect(notes.created).toBe(0);
    expect(await figures(db)).toEqual({
      revenue: "900.00",
      vat: "216.00",
      open: "1116.00",
    });
  });

  it("4. a December expense leaves the sale figures", async () => {
    await db.insert(expenses).values({
      orgId: ORG,
      expenseNumber: "EXP-1",
      expenseDate: "2026-12-15",
      contactName: "Supplier",
      subtotal: "100.00",
      taxAmount: "24.00",
      total: "124.00",
    });
    expect(await figures(db)).toEqual({
      revenue: "900.00",
      vat: "216.00",
      open: "1116.00",
    });
  });

  it("5. the sync brings one sale of client C through", async () => {
    await dispatchInvoice(syncCtx(), syncedSale());
    const row = await syncedDoc();
    expect(row).toBeDefined();
    const [doc] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, ORG), eq(documents.id, row!.documentId!)));
    expect(doc).toMatchObject({
      kind: "invoice",
      issuer: "external",
      origin: "integration",
      number: "A 900",
      counterpartyName: "Client C",
      taxInclusiveTotal: "1240.00",
      withholdingTotal: "200.00",
      payableTotal: "1040.00",
      paidTotal: "0.00",
    });
    expect(await figures(db)).toEqual({
      revenue: "1900.00",
      vat: "456.00",
      open: "2156.00",
    });
  });

  it("6. the same page again changes nothing", async () => {
    await dispatchInvoice(syncCtx(), syncedSale());
    const rows = await db
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.orgId, ORG),
          eq(inboundDocuments.externalRef, SYNC_MARK),
        ),
      );
    expect(rows).toHaveLength(1);
    const synced = await db
      .select()
      .from(documents)
      .where(
        and(eq(documents.orgId, ORG), eq(documents.id, rows[0].documentId!)),
      );
    expect(synced).toHaveLength(1);
    expect(await figures(db)).toEqual({
      revenue: "1900.00",
      vat: "456.00",
      open: "2156.00",
    });
  });

  it("7. mark all as paid over the synced sale only", async () => {
    const preview = await previewMarkPaid(ORG, "2026-12-31");
    expect(preview).toMatchObject({ count: 1, total: "1040.00" });
    const result = await confirmMarkPaid(ORG, USER, "2026-12-31", preview, {
      today: TODAY,
    });
    expect(result).toMatchObject({
      status: "done",
      count: 1,
      total: "1040.00",
    });
    expect(await figures(db)).toEqual({
      revenue: "1900.00",
      vat: "456.00",
      open: "1116.00",
    });
    const rows = await db
      .select()
      .from(payments)
      .where(eq(payments.orgId, ORG));
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe("1040.00");
    const [old7] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, ORG), eq(documents.number, "OLD-7")));
    expect(old7.paidTotal).toBe("0.00");
  });

  it("the VAT to pay is 432.00 on 24.00 of input VAT", async () => {
    const vat = await getVatPosition(ORG, START, END, new Map(), db);
    expect(vat.totalInput.toFixed(2)).toBe("24.00");
    expect(vat.netPayable.toFixed(2)).toBe("432.00");
  });

  it("the overdue list holds one row: OLD-7 at 1,116.00", async () => {
    const list = await listOutstandingInvoices(
      ORG,
      { today: TODAY, filter: "overdue", limit: 10, offset: 0 },
      db,
    );
    expect(list.total).toBe(1);
    expect(list.rows.map((r) => [r.invoiceNumber, r.balance])).toEqual([
      ["OLD-7", 1116],
    ]);
    const outstanding = await getOutstanding(ORG, db, { today: TODAY });
    expect(outstanding.overdueCount).toBe(1);
  });

  it("the accountant package lists both documents once, without a file", async () => {
    const entries = await collectPackageDocuments(ORG, "2026-12", db);
    for (const number of ["OLD-7", "OLD-C1"]) {
      const found = entries.filter((e) => e.number === number);
      expect(found).toHaveLength(1);
      expect(found[0].source).toEqual({ kind: "unavailable" });
    }
  });

  it("the unpaid-invoices tool returns one invoice of 1,116.00", async () => {
    const toolCtx = buildToolContext({
      userId: USER,
      locale: "en",
      orgId: ORG,
      countryCode: "GR",
      baseCurrency: "EUR",
      role: "owner",
      timeZone: "UTC",
      now: () => new Date("2026-12-30T10:00:00Z"),
      db,
    });
    const out = (await runCatalogueTool(
      "list_unpaid_invoices",
      toolCtx,
      {},
    )) as {
      invoices: { balance: number }[];
      totals: { outstanding: number };
    };
    expect(out.invoices).toHaveLength(1);
    expect(out.invoices[0].balance).toBe(1116);
    expect(out.totals.outstanding).toBe(1116);
  });

  it("the next invoice issued here is INV-0001, the counter said 1", async () => {
    expect(await nextNumber(db, ORG, "invoice")).toBe(1);
    const [contact] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.orgId, ORG), eq(contacts.displayName, CLIENT)));
    const made = await run("create_invoice", {
      contactId: contact.id,
      issueDate: TODAY,
      currencyCode: "EUR",
      lines: [
        {
          name: "Work",
          quantity: "1",
          unitPrice: "10.00",
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    });
    const issued = await run("issue_invoice", { id: made.id });
    expect(issued.number).toBe("INV-0001");
  });

  it("the old tables hold no row of this organisation", async () => {
    expect(await oldSaleTableCounts(db)).toMatchObject({
      invoices: 0,
      items: 0,
      notes: 0,
      note_items: 0,
    });
  });

  it("the client's name stands unchanged in every reader at the end", async () => {
    const [old7] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, ORG), eq(documents.number, "OLD-7")));
    const search = await execute("search_invoices", {}, ctx);
    expect(search.ok).toBe(true);
    const item = search.ok
      ? search.data.items.find((i) => i.id === old7.id)
      : undefined;
    expect(item?.counterpartyName).toBe(CLIENT);
    const got = await execute("get_invoice", { id: old7.id }, ctx);
    expect(got.ok ? got.data.counterpartyName : null).toBe(CLIENT);
    const pdf = await asApp(db as never, ORG, (tx) =>
      salePdfData(tx, ORG, old7.id, "invoice"),
    );
    expect(pdf?.party.name).toBe(CLIENT);
    const entries = await collectPackageDocuments(ORG, "2026-12", db);
    const listed = entries.filter((e) => e.number === "OLD-7");
    expect(listed).toHaveLength(1);
    expect(listed[0].counterparty).toBe(CLIENT);
  });
});
