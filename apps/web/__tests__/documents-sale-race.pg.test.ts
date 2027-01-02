/**
 * Races of the sale link on `document`: a sale that comes back from the tax
 * office next to the app sending or changing the same sale. Needs real
 * PostgreSQL (PGlite has one connection), so it runs only when TENANCY_PG=1 and
 * DATABASE_URL points at a migrated database; CI fails it there when
 * TENANCY_PG is missing.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
import {
  contacts,
  countryIntegrationSubmissions,
  documentFlags,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
  organisations,
  payments,
} from "@opentab/db/schema";
import {
  FIXTURE_DAY,
  invoice as parsedInvoice,
} from "./helpers/mydata-sync-fixtures";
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

// A sale read as `counted` is not written: most races only count the builds.
vi.mock("@/lib/inbox/source-sale", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/inbox/source-sale")>();
  return {
    writeSourceSale: async (
      ...args: Parameters<typeof actual.writeSourceSale>
    ) =>
      "counted" in args[3]
        ? { documentId: randomUUID() }
        : actual.writeSourceSale(...args),
  };
});

import { db } from "@/lib/db";
import {
  applyTransition,
  softDeleteDocument,
  numberColumns,
} from "@/lib/books";
import { lockRecordAndTarget } from "@/lib/inbox";
import { ingestSourceRecord } from "./helpers/ingest";
import { testOrg } from "@opentab/db/test-utils";

const mydata = "../lib/country/providers/gr/integrations/mydata/inbound";
const { toSourceRecord } = await import(`${mydata}/mapper`);
const { records } = await import("./helpers/sync");
const { dispatchInvoice } = await import(`${mydata}/record-dispatch`);
const { emptyCounts } = await import(`${mydata}/counts`);

const createdOrgs: string[] = [];
let n = 0;

async function newOrg() {
  const slug = `sale-race-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  createdOrgs.push(org.id);
  return org.id;
}

/** An invoice of the app: A 0040, 124.00 with VAT 24.00, client 987654321; issued unless said otherwise. */
async function sentDocument(orgId: string, status = "issued") {
  const [contact] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Race client" })
    .returning();
  const [doc] = await db
    .insert(documents)
    .values({
      orgId,
      kind: "invoice",
      direction: "sale",
      typeCode: "380",
      origin: "manual",
      issuer: "opentab",
      status,
      ...numberColumns("A 0040"),
      contactId: contact.id,
      counterpartyName: "Race client",
      counterpartyTaxId: "987654321",
      issueDate: FIXTURE_DAY,
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "recorded",
      lineNetTotal: "100.00",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
      taxInclusiveTotal: "124.00",
      payableTotal: "124.00",
    })
    .returning();
  return doc;
}

/** The MARK and UID the tax office gives the sale; `mark` makes each call its own record. */
const sale = (uid: string) => {
  const mark = `4000000${String(++n).padStart(8, "0")}`;
  return {
    mark,
    doc: {
      ...parsedInvoice(mark, { counterpartVat: "987654321", aa: "0040" }),
      uid,
    },
  };
};

const built = vi.fn(() => ({ counted: true }) as never);
const ingest = (orgId: string, s: ReturnType<typeof sale>) =>
  ingestSourceRecord(orgId, toSourceRecord(s.doc, "transmitted"), {
    readSale: built,
  });
const rowsOf = (orgId: string) =>
  db.select().from(inboxItems).where(eq(inboxItems.orgId, orgId));

describe.skipIf(!enabled)("sale link on document (real PostgreSQL)", () => {
  afterAll(async () => {
    if (createdOrgs.length === 0) return;
    await db
      .delete(documentFlags)
      .where(inArray(documentFlags.orgId, createdOrgs));
    await db
      .delete(countryIntegrationSubmissions)
      .where(inArray(countryIntegrationSubmissions.orgId, createdOrgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, createdOrgs));
    await db.delete(payments).where(inArray(payments.orgId, createdOrgs));
    await db.delete(documents).where(inArray(documents.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  it("SALE-1: the sale comes back while the app records its submission: linked to the document, never built (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      built.mockClear();
      const orgId = await newOrg();
      const doc = await sentDocument(orgId);
      const s = sale(`UID-${randomUUID()}`);
      const [outcome] = await Promise.all([
        ingest(orgId, s),
        db.insert(countryIntegrationSubmissions).values({
          orgId,
          countryCode: "GR",
          kind: "mydata",
          documentId: doc.id,
          externalId: s.mark,
        }),
      ]);
      expect(outcome.kind).toBe("linked");
      expect(built).not.toHaveBeenCalled();
      const [row] = await rowsOf(orgId);
      expect(row).toMatchObject({
        documentId: doc.id,
        status: INBOX_ITEM_STATUS.MATCHED,
      });
      const all = await db
        .select()
        .from(documents)
        .where(eq(documents.orgId, orgId));
      expect(all).toHaveLength(1);
    }
  }, 120_000);

  it("SALE-2: two MARKs of one UID in parallel: both rows linked to the one document, nothing built (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      built.mockClear();
      const orgId = await newOrg();
      const doc = await sentDocument(orgId);
      const uid = `UID-${randomUUID()}`;
      const outcomes = await Promise.all([
        ingest(orgId, sale(uid)),
        ingest(orgId, sale(uid)),
      ]);
      expect(outcomes.map((o) => o.kind)).toEqual(["linked", "linked"]);
      expect(built).not.toHaveBeenCalled();
      const rows = await rowsOf(orgId);
      expect(rows.every((r) => r.documentId === doc.id)).toBe(true);
    }
  }, 120_000);

  it("SALE-3: the document is changed while the link waits for its lock: a card, never a link (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const doc = await sentDocument(orgId);
      let waiting!: ReturnType<typeof ingest>;
      const t0 = performance.now();
      await db.transaction(async (tx) => {
        await tx
          .select({ id: documents.id })
          .from(documents)
          .where(eq(documents.id, doc.id))
          .for("update");
        const holderPid = await backendPid(tx as never);
        waiting = ingest(orgId, sale(`UID-${randomUUID()}`));
        waiting.catch(() => undefined);
        // The link waits on the row lock held here: seen in pg_locks.
        await waitUntilBlockedBy(db as never, holderPid);
        await tx
          .update(documents)
          .set({
            lineNetTotal: "106.00",
            taxExclusiveTotal: "106.00",
            taxInclusiveTotal: "130.00",
            payableTotal: "130.00",
          })
          .where(eq(documents.id, doc.id));
      });
      expect((await waiting).kind).toBe("flagged");
      expect(performance.now() - t0).toBeLessThan(10_000);
      const [row] = await rowsOf(orgId);
      expect(row).toMatchObject({
        documentId: null,
        status: INBOX_ITEM_STATUS.UNMATCHED,
      });
      const flags = await db
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId));
      expect(flags).toMatchObject([{ documentId: doc.id }]);
    }
  }, 120_000);

  it("SALE-4: the document is voided next to the link: no deadlock, a voided document is never linked (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const doc = await sentDocument(orgId);
      const t0 = performance.now();
      const [outcome] = await Promise.all([
        ingest(orgId, sale(`UID-${randomUUID()}`)),
        db.transaction((tx) =>
          applyTransition(tx, {
            orgId,
            documentId: doc.id,
            action: "void",
          }),
        ),
      ]);
      expect(performance.now() - t0).toBeLessThan(10_000);
      const [after] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, doc.id));
      expect(after.status).toBe("void");
      const [row] = await rowsOf(orgId);
      // Linked before the void, or held for a person after it; never linked to a void document.
      if (outcome.kind === "linked") {
        expect(row.documentId).toBe(doc.id);
      } else {
        expect(row.documentId).toBeNull();
      }
    }
  }, 120_000);

  it("SALE-5: two sync runs read the same paid sale at once: one document, one payment (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const mark = `4000000${String(++n).padStart(8, "0")}`;
      const paid = parsedInvoice(mark, {
        counterpartVat: "987654321",
        aa: "0041",
        paymentTypes: ["3"],
      });
      const run = () =>
        dispatchInvoice(
          {
            orgId,
            direction: "transmitted",
            startDate: "2000-01-01",
            dryRun: false,
            records: records(orgId),
            counts: emptyCounts(),
          },
          paid,
        );
      await Promise.all([run(), run()]);
      const stored = await db
        .select()
        .from(documents)
        .where(eq(documents.orgId, orgId));
      expect(stored).toHaveLength(1);
      expect(stored[0].paidTotal).toBe("124.00");
      const [row, ...more] = await rowsOf(orgId);
      expect(more).toHaveLength(0);
      expect(row.documentId).toBe(stored[0].id);
      expect(
        await db.select().from(payments).where(eq(payments.orgId, orgId)),
      ).toHaveLength(1);
    }
  }, 120_000);

  const remove = (orgId: string, documentId: string, tx: unknown) =>
    softDeleteDocument(tx as never, { orgId, documentId });

  it("SALE-6: the draft is deleted while the sync waits to link the sale to it: never linked (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      built.mockClear();
      const orgId = await newOrg();
      const draft = await sentDocument(orgId, "draft");
      let waiting!: ReturnType<typeof ingest>;
      const t0 = performance.now();
      await db.transaction(async (tx) => {
        await remove(orgId, draft.id, tx);
        const holderPid = await backendPid(tx as never);
        waiting = ingest(orgId, sale(`UID-${randomUUID()}`));
        waiting.catch(() => undefined);
        await waitUntilBlockedBy(db as never, holderPid);
      });
      await waiting;
      expect(performance.now() - t0).toBeLessThan(10_000);
      const [row] = await rowsOf(orgId);
      expect(row.documentId).toBeNull();
      // The sale is not lost with the draft: it becomes its own invoice.
      expect(built).toHaveBeenCalledTimes(1);
    }
  }, 120_000);

  it("SALE-7: a free race of the sale and the delete of its draft: both finish, no deadlock (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const draft = await sentDocument(orgId, "draft");
      const t0 = performance.now();
      const settled = await Promise.allSettled([
        ingest(orgId, sale(`UID-${randomUUID()}`)),
        db.transaction((tx) => remove(orgId, draft.id, tx)),
      ]);
      expect(performance.now() - t0).toBeLessThan(10_000);
      expect(settled.map((s) => s.status)).toEqual(["fulfilled", "fulfilled"]);
      const [row] = await rowsOf(orgId);
      expect([null, draft.id]).toContain(row.documentId);
    }
  }, 120_000);

  it("SALE-8: a draft issued while it is deleted is never left issued and deleted (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const draft = await sentDocument(orgId, "draft");
      const [issued, removed] = await Promise.allSettled([
        db.transaction((tx) =>
          applyTransition(tx, {
            orgId,
            documentId: draft.id,
            action: "issue",
          }),
        ),
        db.transaction((tx) => remove(orgId, draft.id, tx)),
      ]);
      const [after] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, draft.id));
      // Exactly one of the two wins.
      expect([issued.status, removed.status].sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(after.status).toBe(
        issued.status === "fulfilled" ? "issued" : "draft",
      );
      expect(after.deletedAt === null).toBe(removed.status === "rejected");
    }
  }, 120_000);

  it("SALE-9: a file meets the delete of the record's draft: the draft is not taken as a target (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const draft = await sentDocument(orgId, "draft");
      await ingest(orgId, sale(`UID-${randomUUID()}`));
      const [row] = await rowsOf(orgId);
      expect(row.documentId).toBe(draft.id);
      let waiting!: Promise<unknown>;
      await db.transaction(async (tx) => {
        await remove(orgId, draft.id, tx);
        const holderPid = await backendPid(tx as never);
        waiting = db.transaction((other) =>
          lockRecordAndTarget(other, orgId, {
            rowId: row.id,
            documentId: draft.id,
          }),
        );
        waiting.catch(() => undefined);
        await waitUntilBlockedBy(db as never, holderPid);
      });
      expect(await waiting).toBeNull();
    }
  }, 120_000);
});
