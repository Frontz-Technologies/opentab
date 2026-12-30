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
import { createTestDb } from "@opentab/db/test-utils";
import { contacts, invoices, users } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

// The history of bulk "mark as paid" batches: what is listed, paging, who may
// read it, and that another organisation's batch is never visible.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: { getSession: vi.fn() },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const lib = await import("../lib/country/providers/gr/integrations/mydata");
const actions =
  await import("../app/(app)/settings/integrations/mydata/sync-actions");

const db = () => dbHolder.current;
const CUTOFF = "2026-03-01";

describe("bulk mark-as-paid history", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let n = 0;

  async function seedBatch(org: string, count: number, userId = "u1") {
    const [contact] = await db()
      .insert(contacts)
      .values({ orgId: org, displayName: "Client" })
      .returning();
    await db()
      .insert(invoices)
      .values(
        Array.from({ length: count }, (_, i) => ({
          orgId: org,
          contactId: contact.id,
          contactName: "Client",
          invoiceNumber: `H-${++n}-${String(i).padStart(3, "0")}`,
          issueDate: "2026-02-10",
          status: 2,
          origin: "external",
          total: "10.00",
          balance: "10.00",
        })),
      );
    const result = await lib.confirmMarkPaid(
      org,
      userId,
      CUTOFF,
      {
        count,
        total: (count * 10).toFixed(2),
      },
      { today: "2026-12-25" },
    );
    if (result.status !== "done") throw new Error("batch not written");
    return result.batchId;
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    await db()
      .insert(users)
      .values({ id: "u1", email: "u1@example.test", name: "Owner One" });
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    orgId = await seedOrg(db(), `history-${++n}`);
    otherOrgId = await seedOrg(db(), `history-other-${n}`);
    m.getSession.mockReset().mockResolvedValue({
      role: "owner",
      org: { id: orgId },
      user: { id: "u1" },
    });
  });

  it("lists the organisation's batches, newest first, at most 10", async () => {
    const first = await seedBatch(orgId, 2);
    const second = await seedBatch(orgId, 1);
    await seedBatch(otherOrgId, 3);
    const list = await lib.listBulkBatches(orgId);
    expect(list.map((b) => b.batchId)).toEqual([second, first]);
    expect(list[1]).toMatchObject({
      by: "Owner One",
      cutoff: CUTOFF,
      count: 2,
      total: "20.00",
      currency: "EUR",
    });
    for (let i = 0; i < 11; i++) await seedBatch(orgId, 1);
    expect(await lib.listBulkBatches(orgId)).toHaveLength(10);
  });

  it("shows the invoices of a batch in pages of 50 with the full count", async () => {
    const batch = await seedBatch(orgId, 51);
    const one = await lib.listBatchInvoices(orgId, batch, 1);
    const two = await lib.listBatchInvoices(orgId, batch, 2);
    expect(one.total).toBe(51);
    expect(one.invoices).toHaveLength(50);
    expect(two.invoices).toHaveLength(1);
    expect(one.invoices[0]).toMatchObject({ client: "Client", total: "10.00" });
  });

  it("never shows another organisation's batch", async () => {
    const foreign = await seedBatch(otherOrgId, 2);
    expect(await lib.listBatchInvoices(orgId, foreign, 1)).toEqual({
      invoices: [],
      total: 0,
    });
    expect(await lib.listBulkBatches(orgId)).toEqual([]);
    expect(
      await actions.getBatchInvoices({ batchId: foreign, page: 1 }),
    ).toEqual({ ok: true, invoices: [], total: 0 });
    // Control: the owner of that organisation does see the same batch.
    m.getSession.mockResolvedValue({
      role: "owner",
      org: { id: otherOrgId },
      user: { id: "u1" },
    });
    expect(
      await actions.getBatchInvoices({ batchId: foreign, page: 1 }),
    ).toMatchObject({ ok: true, total: 2 });
  });

  it("the action is for owner and admin and parses its input", async () => {
    const batch = await seedBatch(orgId, 1);
    for (const role of ["member", "viewer"]) {
      m.getSession.mockResolvedValue({
        role,
        org: { id: orgId },
        user: { id: "u1" },
      });
      expect(
        await actions.getBatchInvoices({ batchId: batch, page: 1 }),
      ).toEqual({ ok: false, error: "forbidden" });
    }
    m.getSession.mockResolvedValue({
      role: "admin",
      org: { id: orgId },
      user: { id: "u1" },
    });
    for (const input of [
      { batchId: "not-a-uuid", page: 1 },
      { batchId: batch, page: 0 },
      { batchId: batch, page: 1.5 },
      { batchId: batch },
      null,
    ]) {
      expect(await actions.getBatchInvoices(input)).toEqual({
        ok: false,
        error: "invalidInput",
      });
    }
    const ok = await actions.getBatchInvoices({ batchId: batch, page: 1 });
    expect(ok).toMatchObject({ ok: true, total: 1 });
  });
});
