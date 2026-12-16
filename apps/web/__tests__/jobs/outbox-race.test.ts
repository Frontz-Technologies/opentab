/**
 * Race checks for the outbox drain. They need a real PostgreSQL (PGlite has
 * one connection and a different result shape), so they only run when
 * DOCUMENTS_RACE=1 and DATABASE_URL points at a database with the schema
 * applied. Run them with `scripts/documents-race.sh`.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { jobOutbox, organisations } from "@opentab/db/schema";

const enabled = process.env.DOCUMENTS_RACE === "1";

const { sent } = vi.hoisted(() => ({
  sent: [] as Array<{ queue: string; payload: unknown; jobId: string }>,
}));

vi.mock("@/lib/jobs/queues", () => ({
  enqueue: vi.fn(
    async (queue: string, payload: unknown, opts: { jobId: string }) => {
      await new Promise((r) => setTimeout(r, 5));
      sent.push({ queue, payload, jobId: opts.jobId });
      return { id: opts.jobId };
    },
  ),
}));

import { db } from "@/lib/db";
import { drainOutbox } from "@/lib/jobs/outbox";

const createdOrgs: string[] = [];

async function newOrg() {
  const slug = `outbox-race-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values({ name: slug, slug, countryCode: "GR" })
    .returning({ id: organisations.id });
  createdOrgs.push(org.id);
  return org.id;
}

describe.skipIf(!enabled)("outbox drain (real PostgreSQL)", () => {
  afterAll(async () => {
    if (createdOrgs.length === 0) return;
    await db.delete(jobOutbox).where(inArray(jobOutbox.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  // Rows get the column default now(), so they are due at once.
  async function seed(orgId: string, n: number): Promise<string[]> {
    const rows = Array.from({ length: n }, (_, i) => ({
      orgId,
      queue: "delete-expense-files",
      payload: {
        orgId,
        expenseId: `e${i}`,
        filePaths: [
          `${orgId}/expenses/f${i}.pdf`,
          `${orgId}/expenses/g${i}.pdf`,
        ],
        note: { nested: [1, "x", null] },
      },
    }));
    const inserted = await db
      .insert(jobOutbox)
      .values(rows)
      .returning({ id: jobOutbox.id });
    return inserted.map((r) => r.id);
  }

  // drainOutbox claims due rows of every org, so none may exist before we seed.
  async function assertNoDueRows(): Promise<void> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(jobOutbox)
      .where(
        and(
          isNull(jobOutbox.failedAt),
          lte(jobOutbox.nextAttemptAt, sql`now()`),
        ),
      );
    if (row.count > 0) {
      throw new Error(
        "job_outbox has due rows from other sources: needs a throwaway database with no worker running",
      );
    }
  }

  it("two concurrent drains deliver every row exactly once", async () => {
    sent.length = 0;
    await assertNoDueRows();
    const orgId = await newOrg();
    const ids = await seed(orgId, 60);
    const expected = new Map(
      (
        await db
          .select({ id: jobOutbox.id, payload: jobOutbox.payload })
          .from(jobOutbox)
          .where(and(eq(jobOutbox.orgId, orgId), inArray(jobOutbox.id, ids)))
      ).map((r) => [r.id, r.payload]),
    );

    const [r1, r2] = await Promise.all([drainOutbox(), drainOutbox()]);

    expect(r1.sent + r2.sent).toBe(60);
    expect(r1.failed + r2.failed).toBe(0);
    expect(r1.dead + r2.dead).toBe(0);

    const sentIds = sent.map((s) => s.jobId);
    expect(sentIds).toHaveLength(60);
    expect(new Set(sentIds)).toEqual(new Set(ids));

    for (const s of sent) {
      expect(s.payload).toEqual(expected.get(s.jobId));
    }

    expect(
      await db.select().from(jobOutbox).where(eq(jobOutbox.orgId, orgId)),
    ).toHaveLength(0);
  }, 30_000);

  it("rows locked by another transaction are skipped, then delivered once released", async () => {
    sent.length = 0;
    await assertNoDueRows();
    const orgId = await newOrg();
    const ids = await seed(orgId, 60);
    const lockedIds = ids.slice(0, 10);
    const otherIds = ids.slice(10);

    let signalLockHeld!: () => void;
    const lockHeld = new Promise<void>((resolve) => {
      signalLockHeld = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });

    const txPromise = db.transaction(async (tx) => {
      await tx
        .select({ id: jobOutbox.id })
        .from(jobOutbox)
        .where(
          and(eq(jobOutbox.orgId, orgId), inArray(jobOutbox.id, lockedIds)),
        )
        .for("update");
      signalLockHeld();
      await released;
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await lockHeld;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("drain blocked on locked rows")),
          5_000,
        );
      });
      const result = await Promise.race([drainOutbox(), timeout]);

      expect(result.sent).toBe(50);
      expect(new Set(sent.map((s) => s.jobId))).toEqual(new Set(otherIds));
    } finally {
      clearTimeout(timer);
      release();
      await txPromise;
    }

    const second = await drainOutbox();
    expect(second.sent).toBe(10);
    const sentIds = sent.map((s) => s.jobId);
    expect(sentIds).toHaveLength(60);
    expect(new Set(sentIds)).toEqual(new Set(ids));

    expect(
      await db.select().from(jobOutbox).where(eq(jobOutbox.orgId, orgId)),
    ).toHaveLength(0);
  }, 30_000);
});
