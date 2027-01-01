import { purchasesOf } from "../helpers/purchase-view";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { insertContact } from "../helpers/contact-tax";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { connectorSyncStates, contacts, inboxItems } from "@opentab/db/schema";
import { seedOrg } from "../helpers/documents-fixtures";
import { invoice, page } from "../helpers/mydata-sync-fixtures";

// A sync for one organisation must never read or change another's rows,
// state, contacts or bills, even for the same MARK and the same supplier.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    requestPage: vi.fn(),
    transmitted: vi.fn(),
    loadMydataConfig: vi.fn(),
    fx: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("../helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  getFxRateWithFallback: m.fx,
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<object>()),
  requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
    op === "RequestTransmittedDocs"
      ? m.transmitted(c, op, q)
      : m.requestPage(c, op, q),
}));

const { runMydataSync } =
  await import("../../lib/country/providers/gr/integrations/mydata/inbound/sync");

// The issued chain has nothing new in these tests.
m.transmitted.mockResolvedValue(page([]));

describe("mydata sync — cross-org", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await seedOrg(ctx.db, "xorg-sync-a");
    orgB = await seedOrg(ctx.db, "xorg-sync-b");
    m.loadMydataConfig.mockResolvedValue({
      aadeUserId: "user1",
      subscriptionKey: "key",
      environment: "production",
    });
    m.fx.mockResolvedValue({ rate: 1 });
  });
  afterAll(async () => {
    await teardown();
  });

  const rowsOf = (orgId: string) =>
    db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
  const billsOf = (orgId: string) => purchasesOf(db(), orgId);

  it("a run for org A writes only org A rows, state and contacts", async () => {
    const mark = "500000000000001";
    // Org B already has the same supplier as a contact and the same MARK stored.
    await insertContact(
      db(),
      { orgId: orgB, type: "supplier", displayName: "B supplier" },
      { vatNumber: "123456789" },
    );
    m.requestPage.mockResolvedValueOnce(page([invoice(mark)]));
    await runMydataSync(orgA, { trigger: "schedule" });

    expect(await rowsOf(orgA)).toHaveLength(1);
    expect(await billsOf(orgA)).toHaveLength(1);
    expect(await rowsOf(orgB)).toHaveLength(0);
    expect(await billsOf(orgB)).toHaveLength(0);
    // The bill uses a contact of its own org, not B's supplier.
    const [exp] = await billsOf(orgA);
    const [contact] = await db()
      .select()
      .from(contacts)
      .where(eq(contacts.id, exp.contactId!));
    expect(contact.orgId).toBe(orgA);
    const stateB = await db()
      .select()
      .from(connectorSyncStates)
      .where(eq(connectorSyncStates.orgId, orgB));
    expect(stateB).toHaveLength(0);
  });

  it("the same MARK in two orgs gives each its own row and bill, and a repair for one leaves the other's half-finished row alone", async () => {
    const mark = "500000000000002";
    // Without a rate the dollar record waits.
    m.fx.mockRejectedValueOnce(new Error("down"));
    m.requestPage.mockResolvedValueOnce(
      page([invoice(mark, { currency: "USD" })]),
    );
    await runMydataSync(orgB, { trigger: "schedule" });
    // Org B has a stored row with no bill.
    const [pending] = await rowsOf(orgB);
    expect(pending.documentId).toBeNull();

    // Org A syncs the same MARK and an empty follow-up page: B stays as it was.
    m.requestPage.mockResolvedValueOnce(
      page([invoice(mark, { currency: "USD" })]),
    );
    await runMydataSync(orgA, { trigger: "schedule" });
    m.requestPage.mockResolvedValueOnce(page([]));
    await runMydataSync(orgA, { trigger: "schedule" });
    const [stillPending] = await rowsOf(orgB);
    expect(stillPending.documentId).toBeNull();
    expect(await billsOf(orgB)).toHaveLength(0);
    expect(
      (await rowsOf(orgA)).filter((r) => r.externalRef === mark),
    ).toHaveLength(1);

    // B's own next run completes it, once.
    m.requestPage.mockResolvedValueOnce(page([]));
    await runMydataSync(orgB, { trigger: "schedule" });
    expect(await billsOf(orgB)).toHaveLength(1);
    const [exp] = await billsOf(orgB);
    expect(exp.orgId).toBe(orgB);
  });
});
