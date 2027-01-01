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
import { documentFlags, inboxItems } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";
import { resolveFlag } from "./helpers/inbox-writers";

// The first `free` turns are given, the next `busy` ones time out.
const { dbHolder, turn } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  turn: {
    free: 0,
    busy: 0,
    onTake: undefined as ((tx: unknown) => Promise<void>) | undefined,
  },
}));

vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      if (turn.free-- <= 0 && turn.busy-- > 0) {
        throw new real.OrgLockTimeoutError();
      }
      await turn.onTake?.(args[0]);
      return real.takeOrgTurn(...args);
    },
  };
});
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord, resumeSourceRecord } from "./helpers/ingest";
import { priceStoredRow, settleInTurn } from "@/lib/inbox";
import { inOrg } from "@/lib/tenancy";
import { OrgLockTimeoutError, RecordMovedError } from "@/lib/inbox/lock";

describe("a settle that cannot run at once", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  let orgs = 0;
  beforeEach(async () => {
    turn.free = 0;
    turn.busy = 0;
    turn.onTake = undefined;
    orgId = await seedOrg(db(), `settle-turn-${++orgs}`);
  });

  const record = (over: Parameters<typeof sourceRecord>[0] = {}) =>
    sourceRecord({ externalRef: "REF-1", documentNumber: "REF-1", ...over });
  const theRow = async () => {
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgId));
    return row!;
  };
  /** Stores a record; the turn after the first `free` ones times out. */
  async function storeBusy(free = 1, over = {}) {
    turn.free = free;
    turn.busy = 1;
    await expect(ingestSourceRecord(orgId, record(over))).rejects.toThrow(
      OrgLockTimeoutError,
    );
  }

  it("leaves the row to be settled, and the next run books it", async () => {
    await storeBusy();
    const row = await theRow();
    expect(row).toMatchObject({ toBeSettled: true, documentId: null });
    expect(await purchasesOf(db(), orgId)).toHaveLength(0);

    const out = await resumeSourceRecord(orgId, row.id);
    expect(out?.kind).toBe("created");
    expect((await theRow()).toBeSettled).toBe(false);
  });

  it.each([
    ["books a correction", false, "created"],
    ["decides a correction of a match-only record", true, "unmatched"],
  ])("the next run %s stored while busy", async (_, manualOnly, kind) => {
    await ingestSourceRecord(orgId, record(), { manualOnly: true });
    turn.free = 2;
    turn.busy = 1;
    await expect(
      ingestSourceRecord(orgId, record({ amount: "150.00" }), { manualOnly }),
    ).rejects.toThrow(OrgLockTimeoutError);

    const row = await theRow();
    expect(row).toMatchObject({ amount: "150.00", toBeSettled: true });
    expect((await resumeSourceRecord(orgId, row.id))?.kind).toBe(kind);
    expect((await theRow()).toBeSettled).toBe(false);
  });

  it("writes nothing when the row moved after its rate was asked", async () => {
    await storeBusy();
    const asked = await theRow();
    await db()
      .update(inboxItems)
      .set({ currency: "USD" })
      .where(eq(inboxItems.id, asked.id));

    // The rate was asked before the currency changed.
    const pricing = {
      ...(await priceStoredRow(orgId, asked.id))!,
      currency: "EUR",
    };
    await expect(
      inOrg({ orgId }, (tx) =>
        settleInTurn(tx, orgId, asked.id, pricing, () => ({})),
      ),
    ).rejects.toThrow(RecordMovedError);
    expect(await purchasesOf(db(), orgId)).toHaveLength(0);
    expect((await theRow()).toBeSettled).toBe(true);
  });

  it("answers linked when another record's write linked the row first", async () => {
    const bill = await seedBill(db(), orgId);
    let turns = 0;
    turn.onTake = async (tx) => {
      // The second turn is the settle's.
      if (++turns !== 2) return;
      await (tx as ReturnType<typeof db>)
        .update(inboxItems)
        .set({ documentId: bill.id, status: 2 })
        .where(eq(inboxItems.orgId, orgId));
    };
    expect(await ingestSourceRecord(orgId, record())).toMatchObject({
      kind: "linked",
      expenseId: bill.id,
    });
  });

  it("settles a row that is no longer match-only", async () => {
    await ingestSourceRecord(orgId, record(), { manualOnly: true });
    await ingestSourceRecord(orgId, record(), { manualOnly: false });
    expect(await purchasesOf(db(), orgId)).toHaveLength(1);
  });

  it("decides a currency that has no rate at all", async () => {
    await ingestSourceRecord(orgId, record({ currency: "ZZZ" }));
    expect((await theRow()).toBeSettled).toBe(false);
  });

  it("never books a row whose card was dismissed before it was settled", async () => {
    await storeBusy();
    const row = await theRow();
    // A second open card keeps the answered row unmatched.
    const [first, second] = await db()
      .insert(documentFlags)
      .values([
        { orgId, kind: "cancelled_in_source", inboxItemId: row.id },
        { orgId, kind: "number_conflict", inboxItemId: row.id },
      ])
      .returning();
    expect(await resolveFlag(orgId, first!.id, "dismiss")).toMatchObject({
      kind: "dismissed",
    });
    expect(await theRow()).toMatchObject({ status: 1, toBeSettled: false });

    await db()
      .update(documentFlags)
      .set({ status: "resolved" })
      .where(eq(documentFlags.id, second!.id));
    expect(await resumeSourceRecord(orgId, row.id)).toBeNull();
    expect(await purchasesOf(db(), orgId)).toHaveLength(0);
  });

  it("waits for a card raised after it read the row", async () => {
    await storeBusy();
    const row = await theRow();
    let turns = 0;
    turn.onTake = async (tx) => {
      // The first turn is the settle's.
      if (++turns !== 1) return;
      await (tx as ReturnType<typeof db>)
        .insert(documentFlags)
        .values({ orgId, kind: "cancelled_in_source", inboxItemId: row.id });
    };
    expect(await resumeSourceRecord(orgId, row.id)).toBeNull();
    expect(await purchasesOf(db(), orgId)).toHaveLength(0);
  });

  it("answers duplicate for a row a voided bill left behind", async () => {
    const bill = await seedBill(db(), orgId);
    let turns = 0;
    turn.onTake = async (tx) => {
      // The second turn is the settle's.
      if (++turns !== 2) return;
      await (tx as ReturnType<typeof db>)
        .update(inboxItems)
        .set({ documentId: bill.id, status: 3 })
        .where(eq(inboxItems.orgId, orgId));
    };
    expect(await ingestSourceRecord(orgId, record())).toMatchObject({
      kind: "duplicate",
    });
  });

  it("never books a record whose card was dismissed", async () => {
    await ingestSourceRecord(
      orgId,
      record({ reviewReason: "base_differs" as const }),
    );
    const row = await theRow();
    await db()
      .update(documentFlags)
      .set({ status: "dismissed" })
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.inboxItemId, row.id),
        ),
      );
    expect(await resumeSourceRecord(orgId, row.id)).toBeNull();
  });
});
