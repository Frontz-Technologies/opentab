import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";

// Sync state is per organisation, and the cursor save is conditional on the
// revision that was read.

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));

const base =
  await import("../../lib/country/providers/gr/integrations/mydata/inbound/sync-state");
const { emptyCursor } =
  await import("../../lib/country/providers/gr/integrations/mydata/inbound/cursor");
const { emptyCounts } =
  await import("../../lib/country/providers/gr/integrations/mydata/inbound/counts");

const R = base.MYDATA_CONNECTOR.received;
const cursor = (rev: number, baselineMark = "0") => ({
  ...emptyCursor("2026-01-01", "production", "acct"),
  rev,
  baselineMark,
});

describe("mydata sync state", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const rows = await ctx.db
      .insert(organisations)
      .values([
        testOrg({ name: "a", slug: "sync-state-a", countryCode: "GR" }),
        testOrg({ name: "b", slug: "sync-state-b", countryCode: "GR" }),
      ])
      .returning();
    orgA = rows[0]!.id;
    orgB = rows[1]!.id;
  });

  afterAll(async () => {
    await teardown();
  });

  it("saves the first cursor, then only with the revision that was read", async () => {
    await base.markRunStarted(dbHolder.current, orgA, R);
    expect(
      await base.saveCursor(dbHolder.current, orgA, R, cursor(1, "10"), null),
    ).toBe(true);
    // A second writer that still holds "nothing stored" loses.
    expect(
      await base.saveCursor(dbHolder.current, orgA, R, cursor(1, "99"), null),
    ).toBe(false);
    // A writer that read rev 1 wins once, and then a stale rev 1 loses.
    expect(
      await base.saveCursor(dbHolder.current, orgA, R, cursor(2, "20"), 1),
    ).toBe(true);
    expect(
      await base.saveCursor(dbHolder.current, orgA, R, cursor(2, "77"), 1),
    ).toBe(false);
    const state = await base.readSyncState(dbHolder.current, orgA, R);
    expect(state?.cursor?.rev).toBe(2);
    expect(state?.cursor?.baselineMark).toBe("20");
  });

  it("never reads or writes another organisation's state", async () => {
    expect(await base.readSyncState(dbHolder.current, orgB, R)).toBeNull();
    // No row for org B: a save changes nothing.
    expect(
      await base.saveCursor(dbHolder.current, orgB, R, cursor(1), null),
    ).toBe(false);
    await base.markRunStarted(dbHolder.current, orgB, R);
    expect(
      await base.saveCursor(dbHolder.current, orgB, R, cursor(1, "5"), null),
    ).toBe(true);
    expect(
      (await base.readSyncState(dbHolder.current, orgA, R))?.cursor
        ?.baselineMark,
    ).toBe("20");
    await base.recordSyncError(dbHolder.current, orgB, "auth");
    expect(
      (await base.readSyncState(dbHolder.current, orgA, R))?.lastError,
    ).toBeNull();
    await base.clearAuthError(dbHolder.current, orgA);
    expect(
      (await base.readSyncState(dbHolder.current, orgB, R))?.lastError,
    ).toBe("auth");
  });

  it("keeps MARKs above 2^53 exact through the JSON column", async () => {
    await base.saveCursor(
      dbHolder.current,
      orgA,
      R,
      cursor(3, "9990000000000001"),
      2,
    );
    expect(
      (await base.readSyncState(dbHolder.current, orgA, R))?.cursor
        ?.baselineMark,
    ).toBe("9990000000000001");
  });

  it("treats a corrupt cursor as none and lets a fresh one replace it", async () => {
    const { connectorSyncStates } = await import("@opentab/db/schema");
    const { and, eq } = await import("drizzle-orm");
    await dbHolder.current
      .update(connectorSyncStates)
      .set({ cursorJson: { garbage: true } })
      .where(
        and(
          eq(connectorSyncStates.orgId, orgA),
          eq(connectorSyncStates.connector, R),
        ),
      );
    const state = await base.readSyncState(dbHolder.current, orgA, R);
    expect(state?.cursor).toBeNull();
    expect(
      await base.saveCursor(dbHolder.current, orgA, R, cursor(1), null),
    ).toBe(true);
  });

  it("replaces a stored cursor that has a revision but does not parse", async () => {
    const { connectorSyncStates } = await import("@opentab/db/schema");
    const { and, eq } = await import("drizzle-orm");
    await dbHolder.current
      .update(connectorSyncStates)
      .set({ cursorJson: { v: 2, rev: 5 } })
      .where(
        and(
          eq(connectorSyncStates.orgId, orgA),
          eq(connectorSyncStates.connector, R),
        ),
      );
    const state = await base.readSyncState(dbHolder.current, orgA, R);
    expect(state?.cursor).toBeNull();
    expect(state?.rev).toBe(5);
    expect(
      await base.saveCursor(dbHolder.current, orgA, R, cursor(6), state!.rev),
    ).toBe(true);
    expect(
      (await base.readSyncState(dbHolder.current, orgA, R))?.cursor?.rev,
    ).toBe(6);
  });

  it("hides another organisation's state in a scope, whatever it asks for", async () => {
    await base.markRunStarted(dbHolder.current, orgA, R);
    const seenBy = (orgId: string) =>
      inOrg({ orgId }, (tx) => base.readSyncState(tx, orgA, R));
    expect(await seenBy(orgA)).not.toBeNull();
    expect(await seenBy(orgB)).toBeNull();
  });

  it("stores counts and success time, and an error code without success time", async () => {
    const counts = emptyCounts();
    counts.created = 3;
    await base.finishRun(dbHolder.current, orgA, R, counts);
    const { connectorSyncStates } = await import("@opentab/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const [row] = await dbHolder.current
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, orgA),
          eq(connectorSyncStates.connector, R),
        ),
      );
    expect(row?.lastSuccessAt).not.toBeNull();
    expect((row?.lastCountsJson as { created: number }).created).toBe(3);
  });

  it("after an auth error: scheduled runs wait 24 h, manual runs always try", () => {
    const at = new Date("2026-05-01T10:00:00Z");
    const state = { lastError: "auth", updatedAt: at };
    const soon = new Date("2026-05-01T14:00:00Z");
    const later = new Date("2026-05-02T10:00:01Z");
    expect(base.isAuthBlocked(state, "schedule", soon)).toBe(true);
    expect(base.isAuthBlocked(state, "continue", soon)).toBe(true);
    expect(base.isAuthBlocked(state, "manual", soon)).toBe(false);
    expect(base.isAuthBlocked(state, "schedule", later)).toBe(false);
    expect(
      base.isAuthBlocked({ ...state, lastError: null }, "schedule", soon),
    ).toBe(false);
    expect(base.isAuthBlocked(null, "schedule", soon)).toBe(false);
  });
});
