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
import { purchasesOf } from "./helpers/purchase-view";

// The first `free` turns are given, the next `busy` ones time out.
const { dbHolder, turn } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  turn: { free: 0, busy: 0 },
}));

vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...real,
    takeOrgTurn: async (...args: Parameters<typeof real.takeOrgTurn>) => {
      if (turn.free-- <= 0 && turn.busy-- > 0) {
        throw new real.OrgLockTimeoutError();
      }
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
import { settleStoredRow } from "@/lib/inbox/settle";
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

    await expect(settleStoredRow(orgId, asked)).rejects.toThrow(
      RecordMovedError,
    );
    expect(await purchasesOf(db(), orgId)).toHaveLength(0);
    expect((await theRow()).toBeSettled).toBe(true);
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
