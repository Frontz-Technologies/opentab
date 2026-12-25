import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentLinks,
  documents,
  inboundDocuments,
  invoices,
  payments,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

// Synced sales stored in `document`: amounts as recorded, no tax call.
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { emptyCounts } = await import(`${base}/counts`);
const { allocateNumber } = await import("../lib/books/numbering");

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const ctx = (documentKinds: ("invoice" | "credit_note")[]) => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
  documentKinds,
});
const BOTH = ["invoice", "credit_note"] as ("invoice" | "credit_note")[];
const sale = (n: number, spec: InvoiceSpec = {}) =>
  invoice(`400000000${String(n).padStart(6, "0")}`, {
    counterpartVat: "987654321",
    date: "2026-03-10",
    aa: String(n),
    series: "A",
    ...spec,
  });
const docs = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));
const pays = () =>
  db().select().from(payments).where(eq(payments.orgId, orgId));

beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-doc-${++slug}`);
});

describe("an issued sale of the sync as a document", () => {
  it("keeps the recorded amounts; withheld tax lowers the payable total", async () => {
    await dispatchInvoice(
      ctx(BOTH),
      sale(1, {
        lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
        summary: { totalWithheldAmount: "200.00" },
      }),
    );
    const [d] = await docs();
    expect(d).toMatchObject({
      kind: "invoice",
      issuer: "external",
      origin: "integration",
      status: "issued",
      taxInclusiveTotal: "1240.00",
      withholdingTotal: "200.00",
      payableTotal: "1040.00",
      paidTotal: "0.00",
    });
    const [row] = await db().select().from(inboundDocuments);
    expect(row.documentId).toBe(d.id);
  });

  it("counts deductions as kept back: 119.00 owed", async () => {
    await dispatchInvoice(
      ctx(BOTH),
      sale(2, { summary: { totalDeductionsAmount: "5.00" } }),
    );
    const [d] = await docs();
    expect(d.payableTotal).toBe("119.00");
    expect(d.withholdingTotal).toBe("5.00");
  });

  it("builds nothing when more is kept back than owed", async () => {
    const c = ctx(BOTH);
    await dispatchInvoice(
      c,
      sale(3, { summary: { totalWithheldAmount: "124.01" } }),
    ).catch(() => undefined);
    expect(await docs()).toHaveLength(0);
  });

  it("the same page twice: one document, one payment on the spot", async () => {
    const paid = sale(4, { paymentTypes: ["3"] });
    await dispatchInvoice(ctx(BOTH), paid);
    await dispatchInvoice(ctx(BOTH), paid);
    const all = await docs();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ paidTotal: "124.00" });
    expect(await pays()).toHaveLength(1);
  });

  it("a credit note links to its invoice and an own credit note is not built twice", async () => {
    await dispatchInvoice(ctx(BOTH), sale(5));
    await dispatchInvoice(
      ctx(BOTH),
      sale(6, { type: "5.1", correlated: [sale(5).mark] }),
    );
    const all = await docs();
    expect(all.map((d) => d.kind).sort()).toEqual(["credit_note", "invoice"]);
    const links = await db().select().from(documentLinks);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ type: "credits" });
  });

  it("another organisation's documents are untouched", async () => {
    await dispatchInvoice(ctx(BOTH), sale(7));
    const first = orgId;
    orgId = await seedOrg(db(), `sale-doc-other-${++slug}`);
    await dispatchInvoice(ctx(BOTH), sale(7));
    expect(await docs()).toHaveLength(1);
    orgId = first;
    expect(await docs()).toHaveLength(1);
  });

  it("an exempt line (category 7) is refused on this base, never given an invented reason", async () => {
    await expect(
      dispatchInvoice(
        ctx(BOTH),
        sale(9, { lines: [{ net: "100.00", vat: "0.00", cat: "7" }] }),
      ),
    ).rejects.toMatchObject({ code: "exemption_reason_required" });
    expect(await docs()).toHaveLength(0);
  });

  it("with the kinds off the old invoice is built and no document", async () => {
    await dispatchInvoice(ctx([]), sale(8));
    expect(await docs()).toHaveLength(0);
    expect(
      await db().select().from(invoices).where(eq(invoices.orgId, orgId)),
    ).toHaveLength(1);
  });
});

describe("the next number after synced ones", () => {
  it("continues after 57 taken numbers: INV-0058, then INV-0059", async () => {
    for (let i = 1; i <= 57; i++) {
      await dispatchInvoice(ctx(BOTH), sale(200 + i));
    }
    const rows = await docs();
    for (const [i, r] of rows.entries()) {
      await db()
        .update(documents)
        .set({ number: `INV-${String(i + 1).padStart(4, "0")}` })
        .where(eq(documents.id, r.id));
    }
    const a = await allocateNumber(db(), orgId, "invoice", null, "2026-03-10");
    const b = await allocateNumber(db(), orgId, "invoice", null, "2026-03-10");
    expect([a.number, b.number]).toEqual(["INV-0058", "INV-0059"]);
  });
});
