/**
 * Two workers book one stored record on a real PostgreSQL: the organisation's
 * turn lets one write. Runs only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { auditEvents, documents, organisations } from "@opentab/db/schema";
import { testOrg, type TestDatabase } from "@opentab/db/test-utils";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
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
        async () => null,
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
});
