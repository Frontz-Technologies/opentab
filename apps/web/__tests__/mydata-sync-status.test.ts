import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import {
  deriveSyncPhase,
  getSyncStatus,
} from "@/lib/country/providers/gr/integrations/mydata/inbound/status";
import { describeSyncError } from "@/lib/country/providers/gr/integrations/mydata/inbound/describe-error";
import { okHeadlineKey } from "../app/(app)/settings/integrations/mydata/headline-key";
import { emptyCursor } from "@/lib/country/providers/gr/integrations/mydata/inbound/cursor";
import type { MydataInboundErrorCode } from "@/lib/country/providers/gr/integrations/mydata/inbound/errors";

const NOW = new Date("2026-03-10T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60 * 1000;

describe("describeSyncError", () => {
  // A Record, so a new error code fails the build until it is added here.
  const all: Record<MydataInboundErrorCode, true> = {
    invalid_query: true,
    no_credentials: true,
    auth: true,
    bad_request: true,
    endpoint_not_found: true,
    rate_limited: true,
    server_error: true,
    timeout: true,
    network: true,
    redirect: true,
    too_large: true,
    unsupported_encoding: true,
    not_xml: true,
    unsafe_xml: true,
    invalid_document: true,
    aade_error: true,
    pagination_loop: true,
  };
  const codes = Object.keys(all) as MydataInboundErrorCode[];

  it.each(codes)("%s gives a known group and no details line", (code) => {
    const view = describeSyncError(code);
    expect(view.details).toBeNull();
    expect(view.group).not.toBe("generic");
  });

  it("keeps AADE numbers that are digits and drops anything else", () => {
    expect(describeSyncError("aade_error:101,205").aadeNumbers).toBe("101,205");
    expect(describeSyncError("aade_error:<script>").aadeNumbers).toBeNull();
  });

  it("shows only a plain identifier for an unknown code", () => {
    expect(describeSyncError("new_thing")).toMatchObject({
      group: "generic",
      details: "new_thing",
    });
    expect(describeSyncError("HTTP 500 <b>body</b>").details).toBeNull();
    expect(describeSyncError("constructor").group).toBe("generic");
  });
});

describe("deriveSyncPhase", () => {
  const row = (over = {}) => ({
    lastStartedAt: null,
    lastSuccessAt: null,
    lastError: null,
    updatedAt: ago(0),
    ...over,
  });

  it("is never without rows or success", () => {
    expect(deriveSyncPhase([], NOW)).toBe("never");
    expect(deriveSyncPhase([row()], NOW)).toBe("never");
  });
  it("is running while a started run wrote lately, stale after 10 minutes", () => {
    const started = { lastStartedAt: ago(MIN), updatedAt: ago(MIN) };
    expect(deriveSyncPhase([row(started)], NOW)).toBe("running");
    const stale = { lastStartedAt: ago(30 * MIN), updatedAt: ago(30 * MIN) };
    expect(deriveSyncPhase([row(stale)], NOW)).toBe("never");
  });
  it("is ok after a finished run and error when an error is stored", () => {
    const done = { lastStartedAt: ago(5 * MIN), lastSuccessAt: ago(4 * MIN) };
    expect(deriveSyncPhase([row(done)], NOW)).toBe("ok");
    expect(deriveSyncPhase([row({ ...done, lastError: "auth" })], NOW)).toBe(
      "error",
    );
  });
  it("ignores an error stored on a direction that never ran once another direction ran", () => {
    const done = { lastStartedAt: ago(5 * MIN), lastSuccessAt: ago(4 * MIN) };
    const neverRan = row({ lastError: "timeout" });
    expect(deriveSyncPhase([row(done), neverRan], NOW)).toBe("ok");
    expect(deriveSyncPhase([neverRan], NOW)).toBe("error");
  });
});

describe("getSyncStatus", () => {
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgA = await seedOrg(ctx.db, "status-a");
    orgB = await seedOrg(ctx.db, "status-b");
  });
  afterAll(async () => {
    await teardown();
  });

  const state = (orgId: string, connector: string, over = {}) =>
    db()
      .insert(connectorSyncStates)
      .values({ orgId, connector, ...over });

  it("an org that never synced shows never, the default start date, no error", async () => {
    const s = await getSyncStatus(orgB, NOW);
    expect(s).toMatchObject({
      phase: "never",
      startDate: "2026-01-01",
      error: null,
      directions: [],
      waiting: [],
      moreHistory: false,
    });
  });

  it("shows a seeded run, leaves out a direction without counts, and stays in its org", async () => {
    await state(orgA, "mydata:received", {
      lastStartedAt: ago(6 * MIN),
      lastSuccessAt: ago(5 * MIN),
      lastCountsJson: {
        created: 12,
        linked: 3,
        flagged: 1,
        unmatched: 1,
        beforeStart: 40,
        ignored: { a: 2, b: 1 },
        rejectedTotal: 1,
        rejected: [{ mark: "400001234567890", path: "x" }, { mark: "<b>" }],
      },
      cursorJson: { v: 1, rev: 0, startDate: "2025-06-01" },
    });
    await state(orgA, "mydata:transmitted"); // exists, nothing run yet
    await db().insert(inboundDocuments).values({
      direction: "purchase",
      orgId: orgA,
      countryCode: "GR",
      kind: "invoice",
      externalRef: "9001",
      source: INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      rawPayloadJson: {},
    });

    const s = await getSyncStatus(orgA, NOW);
    expect(s.phase).toBe("ok");
    expect(s.lastSuccessAt).toEqual(ago(5 * MIN));
    expect(s.directions).toHaveLength(1);
    expect(s.directions[0]).toMatchObject({
      direction: "received",
      created: 12,
      linked: 3,
      needsAttention: 2,
      beforeStart: 40,
      ignored: 3,
      unreadable: 1,
      unreadableMarks: ["400001234567890"],
      total: 1,
    });
    expect(s.waiting).toEqual([
      { kind: "unprocessed_source_record", count: 1 },
    ]);
    expect(s.pdf.withLink).toBe(0);
    // Another organisation sees none of it, and its own rows stay out of A.
    await state(orgB, "mydata:received", {
      lastCountsJson: { created: 99 },
    });
    await db().insert(inboundDocuments).values({
      direction: "purchase",
      orgId: orgB,
      countryCode: "GR",
      kind: "invoice",
      externalRef: "9002",
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      rawPayloadJson: {},
    });
    const b = await getSyncStatus(orgB, NOW);
    expect(b.phase).toBe("never");
    expect(b.startDate).toBe("2026-01-01");
    expect(b.directions).toEqual([
      expect.objectContaining({ created: 99, linked: 0, total: 1 }),
    ]);
    expect(b.waiting).toEqual([
      { kind: "unprocessed_source_record", count: 1 },
    ]);
    expect(s.directions[0]).toMatchObject({ created: 12, total: 1 });
  });

  it("shows the sent direction as soon as its counts exist", async () => {
    await db()
      .update(connectorSyncStates)
      .set({ lastCountsJson: { created: 2 } })
      .where(
        and(
          eq(connectorSyncStates.orgId, orgA),
          eq(connectorSyncStates.connector, "mydata:transmitted"),
        ),
      );
    const s = await getSyncStatus(orgA, NOW);
    expect(s.directions.map((d) => d.direction)).toEqual([
      "received",
      "transmitted",
    ]);
    expect(s.directions[1]).toMatchObject({ created: 2, linked: 0 });
  });

  it("does not crash on damaged rows and shows a stored error in words", async () => {
    const orgC = await seedOrg(db(), "status-c");
    await state(orgC, "mydata:received", {
      lastError: "auth:101",
      lastCountsJson: "junk",
      cursorJson: { v: 99 },
    });
    await state(orgC, "mydata:transmitted", {
      lastCountsJson: { created: "x", ignored: 5 },
    });
    const s = await getSyncStatus(orgC, NOW);
    expect(s.phase).toBe("error");
    expect(s.error).toEqual({
      group: "auth",
      aadeNumbers: "101",
      details: null,
    });
    expect(s.startDate).toBe("2026-01-01");
    expect(s.directions).toHaveLength(1);
    expect(s.directions[0]).toMatchObject({
      direction: "transmitted",
      created: 0,
      ignored: 0,
    });
  });

  it("shows no counts for a stored JSON array instead of crashing", async () => {
    const orgD = await seedOrg(db(), "status-d");
    await state(orgD, "mydata:received", { lastCountsJson: [1, 2, 3] });
    await state(orgD, "mydata:transmitted", { lastCountsJson: [] });
    const s = await getSyncStatus(orgD, NOW);
    expect(s.directions).toEqual([]);
  });
  describe("needsReread", () => {
    const cursor = (replayFrom: string | null) => ({
      ...emptyCursor("2026-01-01", "production", "acct"),
      replayFrom,
    });
    const run = {
      lastStartedAt: ago(6 * MIN),
      lastSuccessAt: ago(5 * MIN),
    };
    const counts = (rejected: { mark: string | null }[]) => ({
      created: 1,
      rejectedTotal: rejected.length,
      rejected,
    });

    it("is set by a replay point, even when the last run was clean", async () => {
      const org = await seedOrg(db(), "status-reread-a");
      await state(org, "mydata:received", {
        ...run,
        lastCountsJson: counts([]),
        cursorJson: cursor("400001234567890"),
      });
      expect((await getSyncStatus(org, NOW)).needsReread).toBe(true);
    });

    it("is set by a skipped record without a MARK", async () => {
      const org = await seedOrg(db(), "status-reread-b");
      await state(org, "mydata:received", {
        ...run,
        lastCountsJson: counts([{ mark: null }]),
        cursorJson: cursor(null),
      });
      expect((await getSyncStatus(org, NOW)).needsReread).toBe(true);
    });

    it("is not set by a clean run, or by skipped records that all have a MARK and no replay point", async () => {
      const clean = await seedOrg(db(), "status-reread-c");
      await state(clean, "mydata:received", {
        ...run,
        lastCountsJson: counts([]),
        cursorJson: cursor(null),
      });
      expect((await getSyncStatus(clean, NOW)).needsReread).toBe(false);
      const marked = await seedOrg(db(), "status-reread-d");
      await state(marked, "mydata:received", {
        ...run,
        // A rejected record with a MARK and no replay point is an event: nothing stores it, so nothing is lost.
        lastCountsJson: counts([{ mark: "400001234567890" }]),
        cursorJson: cursor(null),
      });
      expect((await getSyncStatus(marked, NOW)).needsReread).toBe(false);
    });

    it("looks only at its own organisation", async () => {
      const other = await seedOrg(db(), "status-reread-f");
      await state(other, "mydata:received", {
        ...run,
        lastCountsJson: counts([]),
        cursorJson: cursor("400001234567890"),
      });
      const org = await seedOrg(db(), "status-reread-e");
      expect((await getSyncStatus(org, NOW)).needsReread).toBe(false);
    });

    it("picks the headline text: members are told to ask an owner or admin", () => {
      expect(okHeadlineKey(false, true)).toBe("headlineOk");
      expect(okHeadlineKey(false, false)).toBe("headlineOk");
      expect(okHeadlineKey(true, true)).toBe("headlineUnread");
      expect(okHeadlineKey(true, false)).toBe("headlineUnreadMember");
    });
  });
});
