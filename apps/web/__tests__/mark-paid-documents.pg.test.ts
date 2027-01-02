/**
 * "Mark all as paid" twice at once over documents, on real PostgreSQL: one
 * payment per invoice. Runs only when TENANCY_PG=1 and DATABASE_URL points at
 * a migrated database; CI fails it there when TENANCY_PG is missing.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
import {
  activities,
  documents,
  inboxItems,
  organisations,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import { invoice as parsedInvoice } from "./helpers/mydata-sync-fixtures";
import { backendPid, waitUntilBlockedBy } from "./helpers/pg-wait";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    undefined,
    {
      getFile: vi.fn(),
      deleteStoredFile: vi.fn(),
    },
  ),
);
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));

import { db } from "@/lib/db";
import { testOrg } from "@opentab/db/test-utils";

const mydata = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${mydata}/record-dispatch`);
const { records } = await import("./helpers/sync");
const { confirmMarkPaid, previewMarkPaid } = await import(
  `${mydata}/mark-paid`
);
const { emptyCounts } = await import(`${mydata}/counts`);

const createdOrgs: string[] = [];

describe.skipIf(!enabled)("mark all as paid races (real PostgreSQL)", () => {
  afterAll(async () => {
    if (createdOrgs.length === 0) return;
    await db.delete(activities).where(inArray(activities.orgId, createdOrgs));
    await db
      .delete(paymentAllocations)
      .where(inArray(paymentAllocations.orgId, createdOrgs));
    await db.delete(payments).where(inArray(payments.orgId, createdOrgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, createdOrgs));
    await db.delete(documents).where(inArray(documents.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  it("RACE-3: two confirms at once, held behind the same lock: one payment per invoice (5 rounds)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const slug = `mark-paid-race-${randomUUID()}`;
      const [org] = await db
        .insert(organisations)
        .values(testOrg({ name: slug, slug, countryCode: "GR" }))
        .returning({ id: organisations.id });
      createdOrgs.push(org.id);
      for (const aa of ["1", "2"]) {
        await dispatchInvoice(
          {
            orgId: org.id,
            direction: "transmitted",
            startDate: "2000-01-01",
            dryRun: false,
            records: records(org.id),
            counts: emptyCounts(),
          },
          parsedInvoice(
            `4000000${String(i * 10 + Number(aa)).padStart(8, "0")}`,
            {
              counterpartVat: "987654321",
              aa,
              date: "2026-03-10",
            },
          ),
        );
      }
      const seen = await previewMarkPaid(db, org.id, "2026-04-01", ["invoice"]);
      const run = () =>
        confirmMarkPaid(
          db,
          org.id,
          null as unknown as string,
          "2026-04-01",
          { count: 2, total: "248.00", fingerprint: seen.fingerprint },
          { today: "2026-12-25", kinds: ["invoice"] },
        );
      let both!: Promise<{ status: string }[]>;
      await db.transaction(async (tx) => {
        await tx
          .select({ id: documents.id })
          .from(documents)
          .where(eq(documents.orgId, org.id))
          .for("update");
        const holder = await backendPid(tx as never);
        both = Promise.all([run(), run()]);
        both.catch(() => undefined);
        await waitUntilBlockedBy(db as never, holder);
      });
      const results = (await both).map((r) => r.status).sort();
      expect(results).toEqual(["done", "nothing"]);
      const rows = await db
        .select()
        .from(payments)
        .where(eq(payments.orgId, org.id));
      expect(rows).toHaveLength(2);
    }
  }, 120_000);
});
