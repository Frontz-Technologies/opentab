/**
 * Race checks for the outbox drain. They need a real PostgreSQL (PGlite has
 * one connection and a different result shape), so they only run when
 * DOCUMENTS_RACE=1 and DATABASE_URL points at a database with the schema
 * applied. Run them with `scripts/documents-race.sh`.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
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

  it("two concurrent drains deliver every row exactly once", async () => {
    const orgId = await newOrg();
    const rows = Array.from({ length: 60 }, (_, i) => ({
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
      nextAttemptAt: new Date(Date.now() - 60_000),
    }));
    const inserted = await db
      .insert(jobOutbox)
      .values(rows)
      .returning({ id: jobOutbox.id });
    const expected = new Map(inserted.map((r, i) => [r.id, rows[i].payload]));

    const [r1, r2] = await Promise.all([drainOutbox(), drainOutbox()]);

    expect(r1.sent + r2.sent).toBe(60);
    expect(r1.failed + r2.failed).toBe(0);
    expect(r1.dead + r2.dead).toBe(0);

    const ids = sent.map((s) => s.jobId);
    expect(ids).toHaveLength(60);
    expect(new Set(ids)).toEqual(new Set(inserted.map((r) => r.id)));

    for (const s of sent) {
      expect(s.payload).toEqual(expected.get(s.jobId));
    }

    expect(
      await db.select().from(jobOutbox).where(eq(jobOutbox.orgId, orgId)),
    ).toHaveLength(0);
  }, 30_000);
});
