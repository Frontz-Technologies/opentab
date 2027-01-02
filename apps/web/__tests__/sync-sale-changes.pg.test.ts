/**
 * Races of the source cancellation of a sale issued elsewhere, on real
 * PostgreSQL (PGlite has one connection): it runs only when TENANCY_PG=1 and
 * DATABASE_URL points at a migrated database; CI fails it there when
 * TENANCY_PG is missing.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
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
import { lockDocument, recordPayment } from "@/lib/books";
import { testOrg } from "@opentab/db/test-utils";

const mydata = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${mydata}/record-dispatch`);
const { records } = await import("./helpers/sync");
const { cancelRow } = await import("../lib/inbox/cancel-source");
const { emptyCounts } = await import(`${mydata}/counts`);
const { confirmSentAttempts } = await import(`${mydata}/confirm-sent-attempts`);

const createdOrgs: string[] = [];
let n = 0;

/** A sale issued elsewhere, stored by the sync: 124.00, unpaid. */
async function storedSale() {
  const slug = `sale-changes-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  createdOrgs.push(org.id);
  const mark = `4000000${String(++n).padStart(8, "0")}`;
  await dispatchInvoice(
    {
      orgId: org.id,
      direction: "transmitted",
      startDate: "2000-01-01",
      dryRun: false,
      records: records(org.id),
      counts: emptyCounts(),
    },
    parsedInvoice(mark, { counterpartVat: "987654321", aa: String(n) }),
  );
  const [doc] = await db
    .select()
    .from(documents)
    .where(eq(documents.orgId, org.id));
  return { orgId: org.id, doc };
}

const rowOf = async (orgId: string) => {
  const [row] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(eq(inboxItems.orgId, orgId));
  return row.id;
};

/** The sync's cancellation, as the job command applies it. */
const cancelled = (orgId: string, rowId: string) =>
  records(orgId).cancel(rowId, `4200000${String(++n).padStart(8, "0")}`);

const active = (orgId: string) =>
  db
    .select()
    .from(payments)
    .where(and(eq(payments.orgId, orgId), isNull(payments.voidedAt)));

describe.skipIf(!enabled)("source cancellation races (real PostgreSQL)", () => {
  afterAll(async () => {
    if (createdOrgs.length === 0) return;
    await db
      .delete(paymentAllocations)
      .where(inArray(paymentAllocations.orgId, createdOrgs));
    await db.delete(submissions).where(inArray(submissions.orgId, createdOrgs));
    await db.delete(payments).where(inArray(payments.orgId, createdOrgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, createdOrgs));
    await db.delete(documents).where(inArray(documents.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  it("RACE-1: a person's payment holds the document while the sync cancels: the payment is voided with it (5 rounds)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const { orgId, doc } = await storedSale();
      const rowId = await rowOf(orgId);
      let cancelling!: ReturnType<typeof cancelled>;
      await db.transaction(async (tx) => {
        await recordPayment(tx, {
          orgId,
          direction: "in",
          paidOn: new Date().toISOString().slice(0, 10),
          amount: "10.00",
          currencyCode: "EUR",
          allocations: [{ documentId: doc.id, amount: "10.00" }],
        });
        const holder = await backendPid(tx as never);
        cancelling = cancelled(orgId, rowId);
        cancelling.catch(() => undefined);
        // The cancellation waits on the lock the payment holds.
        await waitUntilBlockedBy(db as never, holder);
      });
      expect(await cancelling).toMatchObject({ kind: "voided" });
      const [after] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, doc.id));
      expect(after).toMatchObject({ status: "void", paidTotal: "0.00" });
      expect(await active(orgId)).toHaveLength(0);
    }
  }, 120_000);

  it("RACE-2: the cancellation holds the document while a person pays: the payment is refused (5 rounds)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const { orgId, doc } = await storedSale();
      const rowId = await rowOf(orgId);
      let paying!: Promise<unknown>;
      await db.transaction(async (tx) => {
        await cancelRow(tx, orgId, rowId, doc.id);
        const holder = await backendPid(tx as never);
        paying = db.transaction((t) =>
          recordPayment(t, {
            orgId,
            direction: "in",
            paidOn: new Date().toISOString().slice(0, 10),
            amount: "10.00",
            currencyCode: "EUR",
            allocations: [{ documentId: doc.id, amount: "10.00" }],
          }),
        );
        paying.catch(() => undefined);
        await waitUntilBlockedBy(db as never, holder);
      });
      await expect(paying).rejects.toMatchObject({ code: "not_payable" });
      expect(await active(orgId)).toHaveLength(0);
    }
  }, 120_000);

  it("RACE-3: the step at the end of a run waits for a person's answer and leaves it standing (5 rounds)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const { orgId, doc } = await storedSale();
      const mark = `4100000${String(++n).padStart(8, "0")}`;
      // Our own document: a MARK a person stated, and the stored record that carries it.
      await db
        .update(documents)
        .set({ issuer: "opentab", origin: "manual", integration: null })
        .where(eq(documents.id, doc.id));
      await db.delete(inboxItems).where(eq(inboxItems.orgId, orgId));
      await db.insert(inboxItems).values({
        orgId,
        kind: "invoice",
        direction: "sale",
        source: "mydata_transmitted",
        externalRef: mark,
        issueDate: doc.issueDate,
        rawPayloadJson: JSON.parse(
          JSON.stringify(
            parsedInvoice(mark, {
              counterpartVat: "987654321",
              date: doc.issueDate,
              series: doc.number!.split(" ")[0],
              aa: doc.number!.split(" ").slice(1).join(" "),
            }),
          ),
        ),
      });
      const [attempt] = await db
        .insert(submissions)
        .values({
          orgId,
          countryCode: "GR",
          kind: "mydata",
          documentId: doc.id,
          status: STATUS.STATED,
          externalId: mark,
          attemptCount: 1,
        })
        .returning();
      let stepping!: Promise<void>;
      await db.transaction(async (tx) => {
        // The person answers: the copy is not there. The row and the document are held until it commits.
        await lockDocument(tx, orgId, doc.id);
        await tx
          .update(submissions)
          .set({
            status: STATUS.FAILED,
            externalId: null,
            errorCode: "rejected",
            responseJson: { error: "no" },
            updatedAt: new Date(),
          })
          .where(eq(submissions.id, attempt.id));
        const holder = await backendPid(tx as never);
        stepping = confirmSentAttempts(orgId, records(orgId));
        stepping.catch(() => undefined);
        await waitUntilBlockedBy(db as never, holder);
      });
      await stepping;
      const [after] = await db
        .select()
        .from(submissions)
        .where(eq(submissions.id, attempt.id));
      expect(after).toMatchObject({ status: STATUS.FAILED, externalId: null });
    }
  }, 120_000);

  it("RACE-4: a person voids the sale while the sync cancels it: the person's void stands (5 rounds)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const { orgId, doc } = await storedSale();
      const rowId = await rowOf(orgId);
      let cancelling!: ReturnType<typeof cancelled>;
      await db.transaction(async (tx) => {
        await lockDocument(tx, orgId, doc.id);
        await tx
          .update(documents)
          .set({ status: "void", voidReason: "entered_in_error" })
          .where(eq(documents.id, doc.id));
        const holder = await backendPid(tx as never);
        cancelling = cancelled(orgId, rowId);
        cancelling.catch(() => undefined);
        await waitUntilBlockedBy(db as never, holder);
      });
      expect(await cancelling).toEqual({ kind: "unchanged" });
      const [after] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, doc.id));
      expect(after.voidReason).toBe("entered_in_error");
    }
  }, 120_000);
});
