import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  type InboundDocument,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";

// The provider builder prepares the expense (nothing written) and writes it
// under the key of the source record, one expense per UID.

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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { prepareReceived, buildReceivedExpense, payloadAsInvoice } =
  await import(`${base}/received-builder`);
const { toSourceRecord } = await import(`${base}/mapper`);
const { ingestSourceRecord, draftKeyFor } = await import("@/lib/documents");

describe("prepareReceived and buildReceivedExpense", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "prepare-received");
  });
  afterAll(async () => teardown());

  async function park(
    mark: string,
    spec: Parameters<typeof invoice>[1] = {},
    uid = "UID-1",
  ): Promise<InboundDocument> {
    const doc = { ...invoice(mark, spec), uid };
    await ingestSourceRecord(orgId, toSourceRecord(doc, "received"), {
      manualOnly: true,
    });
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.externalRef, mark));
    return row;
  }
  const parsed = (row: InboundDocument) => payloadAsInvoice(row.rawPayloadJson);

  it("prepares a trusted plan and writes nothing", async () => {
    const row = await park("500000000000001", {}, "UID-P");
    const before = await dbHolder.current.select().from(expenses);
    const plan = await prepareReceived(orgId, row, parsed(row));
    expect(plan?.trusted).toBe(true);
    expect(plan?.prepared.totals.total).toBe("124.00");
    expect(await dbHolder.current.select().from(expenses)).toHaveLength(
      before.length,
    );
  });

  it("returns no plan for a record that needs a person", async () => {
    const row = await park("500000000000002", {}, "UID-R");
    const plan = await prepareReceived(
      orgId,
      { ...row, reviewReason: "base_differs" },
      parsed(row),
    );
    expect(plan).toBeNull();
  });

  it("books the expense under the key of the record, once per UID", async () => {
    const first = await park("500000000000003", {}, "UID-K");
    const second = await park("500000000000004", {}, "UID-K");
    const a = await buildReceivedExpense(orgId, first, parsed(first));
    const b = await buildReceivedExpense(orgId, second, parsed(second));
    if (!("expenseId" in a) || !("expenseId" in b)) throw new Error("no link");
    expect(b.expenseId).toBe(a.expenseId);
    const [expense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, a.expenseId));
    expect(expense.importIdempotencyKey).toBe(draftKeyFor(first));
    expect(draftKeyFor(second)).toBe(draftKeyFor(first));
  });

  it("raises the extras flag with the amount unsigned, in the insert", async () => {
    const row = await park(
      "500000000000005",
      { type: "5.1", gross: "999.00" },
      "UID-C",
    );
    const built = await buildReceivedExpense(orgId, row, parsed(row));
    if (!("expenseId" in built)) throw new Error("no link");
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, row.id));
    expect(flags).toHaveLength(1);
    const detail = flags[0].detailJson as Record<string, string>;
    expect(detail.documentAmount.startsWith("-")).toBe(false);
  });

  it("does not link a second record of one UID that differs in amount", async () => {
    const first = await park("500000000000006", {}, "UID-D");
    const second = await park(
      "500000000000007",
      { lines: [{ net: "200.00", vat: "48.00" }] },
      "UID-D",
    );
    const a = await buildReceivedExpense(orgId, first, parsed(first));
    const b = await buildReceivedExpense(orgId, second, parsed(second));
    if (!("expenseId" in a)) throw new Error("no link");
    expect("flagIds" in b && b.flagIds).toHaveLength(1);
    const [stored] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, second.id));
    expect(stored.matchedExpenseId).toBeNull();
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, second.id));
    expect(flags).toHaveLength(1);
    expect(flags[0].expenseId).toBe(a.expenseId);
  });

  it("links a second record of one UID with the same amount", async () => {
    const first = await park("500000000000008", {}, "UID-S");
    const second = await park("500000000000009", {}, "UID-S");
    const a = await buildReceivedExpense(orgId, first, parsed(first));
    const b = await buildReceivedExpense(orgId, second, parsed(second));
    expect(b).toEqual(a);
  });
});
