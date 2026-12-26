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
  documents,
  inboundDocuments,
  organisations,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import { invoice as parsedInvoice } from "./helpers/mydata-sync-fixtures";
import { backendPid, waitUntilBlockedBy } from "./helpers/pg-wait";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "race/file"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));

import { db } from "@/lib/db";
import { recordPayment } from "@/lib/books";

const mydata = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${mydata}/record-dispatch`);
const { cancelSaleDocument } = await import(`${mydata}/cancel-sale-document`);
const { emptyCounts } = await import(`${mydata}/counts`);

const createdOrgs: string[] = [];
let n = 0;

/** A sale issued elsewhere, stored by the sync: 124.00, unpaid. */
async function storedSale() {
  const slug = `sale-changes-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values({ name: slug, slug, countryCode: "GR" })
    .returning({ id: organisations.id });
  createdOrgs.push(org.id);
  const mark = `4000000${String(++n).padStart(8, "0")}`;
  await dispatchInvoice(
    {
      orgId: org.id,
      direction: "transmitted",
      startDate: "2000-01-01",
      dryRun: false,
      counts: emptyCounts(),
      documentKinds: ["invoice", "credit_note"],
    },
    parsedInvoice(mark, { counterpartVat: "987654321", aa: String(n) }),
  );
  const [doc] = await db
    .select()
    .from(documents)
    .where(eq(documents.orgId, org.id));
  return { orgId: org.id, doc };
}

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
    await db.delete(payments).where(inArray(payments.orgId, createdOrgs));
    await db
      .delete(inboundDocuments)
      .where(inArray(inboundDocuments.orgId, createdOrgs));
    await db.delete(documents).where(inArray(documents.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  it("RACE-1: a person's payment holds the document while the sync cancels: the payment is voided with it (5 rounds)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const { orgId, doc } = await storedSale();
      let cancelling!: Promise<string>;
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
        cancelling = db.transaction((t) =>
          cancelSaleDocument(t, orgId, doc.id),
        );
        cancelling.catch(() => undefined);
        // The cancellation waits on the lock the payment holds.
        await waitUntilBlockedBy(db as never, holder);
      });
      expect(await cancelling).toBe("voided");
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
      let paying!: Promise<unknown>;
      await db.transaction(async (tx) => {
        await cancelSaleDocument(tx, orgId, doc.id);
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
});
