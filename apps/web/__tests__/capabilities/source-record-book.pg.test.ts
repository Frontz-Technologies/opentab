/**
 * Two workers book one stored record on a real PostgreSQL: the organisation's
 * turn lets one write. Runs only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  auditEvents,
  documents,
  inboxItems,
  organisations,
} from "@opentab/db/schema";
import { testOrg, type TestDatabase } from "@opentab/db/test-utils";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

// `refuse`: the reader of the record refuses it.
const { state } = vi.hoisted(() => ({ state: { refuse: false } }));
vi.mock("@/lib/country", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/country")>();
  const { BuildError } = await import("@/lib/inbox/build-error");
  return {
    ...real,
    sourceSettleOptions: (
      ...args: Parameters<typeof real.sourceSettleOptions>
    ) =>
      state.refuse
        ? {
            prepare: () => {
              throw new BuildError("period_closed");
            },
          }
        : real.sourceSettleOptions(...args),
  };
});
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { db as appDb } from "@/lib/db";
import { contextForJob, execute } from "@/lib/capabilities";
import { ingestSourceRecord } from "@/lib/inbox";
import { QUEUE } from "@/lib/jobs";
import { sourceRecord } from "../helpers/documents-fixtures";

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];

describe.skipIf(!enabled)("book_source_record on several connections", () => {
  afterAll(async () => {
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it("two workers on one record: one document, one audit row (5 rounds)", async () => {
    for (let round = 0; round < 5; round++) {
      const slug = `book-race-${randomUUID()}`;
      const [org] = await db
        .insert(organisations)
        .values(testOrg({ name: slug, slug, countryCode: "GR" }))
        .returning({ id: organisations.id });
      orgs.push(org.id);
      const stored = await ingestSourceRecord(
        org.id,
        sourceRecord({ externalRef: slug, documentNumber: "RACE-1" }),
        {},
        { book: async () => null, correct: async () => null },
      );
      const book = async () =>
        execute(
          "book_source_record",
          { inboxItemId: stored.inboxItemId },
          await contextForJob(org.id, QUEUE.INTEGRATION_SYNC),
        );

      const results = await Promise.all([book(), book()]);

      expect(
        results.map((r) => (r.ok ? (r.data as { kind: string }).kind : r)),
      ).toEqual(expect.arrayContaining(["created", "unchanged"]));
      expect(
        await db.select().from(documents).where(eq(documents.orgId, org.id)),
      ).toHaveLength(1);
      expect(
        await db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.orgId, org.id),
              eq(auditEvents.capability, "book_source_record"),
            ),
          ),
      ).toHaveLength(1);
    }
  }, 60_000);

  it("asks once when two workers apply the same re-read record", async () => {
    const slug = `correct-race-${randomUUID()}`;
    const [org] = await db
      .insert(organisations)
      .values(testOrg({ name: slug, slug, countryCode: "GR" }))
      .returning({ id: organisations.id });
    orgs.push(org.id);
    const input = sourceRecord({ externalRef: slug, documentNumber: "FIX-1" });
    const { inboxItemId } = await ingestSourceRecord(
      org.id,
      input,
      {},
      {
        book: async () => null,
        correct: async () => null,
      },
    );
    const job = () => contextForJob(org.id, QUEUE.INTEGRATION_SYNC);
    await execute("book_source_record", { inboxItemId }, await job());
    const { file: _, ...record } = { ...input, amount: "248.00" };
    const correct = async () =>
      execute("apply_source_correction", { inboxItemId, record }, await job());

    const results = await Promise.all([correct(), correct()]);

    expect(
      results.map((r) => (r.ok ? (r.data as { kind: string }).kind : r)),
    ).toEqual(expect.arrayContaining(["flagged", "unchanged"]));
    expect(
      await db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.orgId, org.id),
            eq(auditEvents.capability, "apply_source_correction"),
          ),
        ),
    ).toHaveLength(1);
  }, 30_000);

  // A real database aborts a transaction on the first failed statement.
  it("answers refused when the note of the refusal cannot be written", async () => {
    const slug = `book-note-${randomUUID()}`;
    const [org] = await db
      .insert(organisations)
      .values(testOrg({ name: slug, slug, countryCode: "GR" }))
      .returning({ id: organisations.id });
    orgs.push(org.id);
    const stored = await ingestSourceRecord(
      org.id,
      sourceRecord({ externalRef: slug, documentNumber: "NOTE-1" }),
      {},
      { book: async () => null, correct: async () => null },
    );
    await db.execute(
      sql.raw(`create or replace function refuse_note() returns trigger
        language plpgsql as $$ begin raise 'refused'; end $$`),
    );
    await db.execute(
      sql.raw(`create trigger refuse_note before update of build_failure on inbox_item
        for each row when (new.org_id = '${org.id}')
        execute function refuse_note()`),
    );
    state.refuse = true;
    try {
      const result = await execute(
        "book_source_record",
        { inboxItemId: stored.inboxItemId },
        await contextForJob(org.id, QUEUE.INTEGRATION_SYNC),
      );
      expect(result).toMatchObject({
        ok: true,
        data: { kind: "refused", code: "period_closed" },
      });
    } finally {
      state.refuse = false;
      await db.execute(sql`drop trigger refuse_note on inbox_item`);
    }
    const [row] = await db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, stored.inboxItemId));
    expect(row).toMatchObject({ toBeSettled: true, documentId: null });
  }, 30_000);
});
