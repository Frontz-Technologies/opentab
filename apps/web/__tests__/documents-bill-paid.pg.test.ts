/**
 * Races around the automatic payment on a real PostgreSQL: a mailed receipt and
 * a card record of one purchase, Undo next to a link that raises a doubt, and a
 * CSV import next to the sync. Needs more than PGlite's one connection, so it
 * runs only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documentFlags,
  documents,
  files,
  inboxItems,
  mailboxAccounts,
  organisations,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import { recordAutomaticPayment, voidPayment } from "@/lib/books";
import { asApp, createDocument } from "./books/writer-fixtures";
import { storedRecord } from "./helpers/bill-matching-fixtures";
import { FIXTURE_DAY, invoice, page } from "./helpers/mydata-sync-fixtures";
import { backendPid, waitUntilBlockedBy } from "./helpers/pg-wait";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

const { m } = vi.hoisted(() => ({
  m: {
    stored: new Map<string, Buffer>(),
    extract: vi.fn(),
    received: vi.fn(),
  },
}));

vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    (key, bytes) => m.stored.set(key, bytes),
    {
      getFile: vi.fn(async (key: string) => m.stored.get(key)),
      deleteStoredFile: vi.fn(),
    },
  ),
);
vi.mock("@/lib/expenses/ai-extraction", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/expenses/ai-extraction")>()),
  extractReceiptData: (...args: unknown[]) => m.extract(...args),
}));
vi.mock("@/lib/ai", () => ({
  isFeatureEnabled: () => true,
  getAiSettings: async () => null,
  getAiSettingsSecret: async () => ({ apiKey: "k", model: "m" }),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({
    loadMydataConfig: vi.fn(async () => ({
      aadeUserId: "user1",
      subscriptionKey: "key",
      environment: "production",
    })),
  }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => ({
  ...(await orig<typeof import("@opentab/country-gr/mydata")>()),
  requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
    op === "RequestTransmittedDocs" ? page([]) : m.received(c, op, q),
}));

import { db as appDb } from "@/lib/db";
import { linkDocumentToBill } from "@/lib/inbox/link";
import { closeStaleDoubts, stageSourceFile } from "@/lib/inbox";
import { processSourceRecord } from "@/lib/worker/process-source-record";
import { writeBill } from "@/lib/import/bills/write";
import { loadContactIndex } from "@/lib/import/sales/contacts";
import { testOrg } from "@opentab/db/test-utils";
import { orgScope } from "./helpers/org-scope";

const { runMydataSync } = await import("./helpers/sync");

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];

async function newOrg(): Promise<string> {
  const slug = `bill-paid-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  orgs.push(org.id);
  await db.insert(mailboxAccounts).values({
    orgId: org.id,
    preset: "custom",
    host: "mail.example.test",
    port: 993,
    username: "u",
    passwordEncrypted: "x",
  });
  return org.id;
}

/** A stored mail file of receipt A 12, 124.00, that its words say was paid. */
async function stagedReceipt(org: string): Promise<string> {
  m.extract.mockResolvedValueOnce({
    vendorName: "Supplier SA",
    vendorVat: "EL123456789",
    date: FIXTURE_DAY,
    totalAmount: "124.00",
    currency: "EUR",
    description: null,
    categoryCode: null,
    documentNumber: "A 12",
    documentType: "receipt",
    paymentStatus: "paid_in_full",
    paymentProof: "CASH 130.00 CHANGE 6.00",
    paymentDemand: "",
    lineItems: [],
  });
  const out = await stageSourceFile(orgScope(db, org), org, {
    buffer: Buffer.from(`%PDF-1.7 ${org}`),
    name: "receipt.pdf",
    mimeType: "application/pdf",
    externalRef: `ref-${org}`,
    mailDate: FIXTURE_DAY,
  });
  if (out.kind !== "staged") throw new Error(`not staged: ${out.kind}`);
  return out.inboxItemId;
}
const read = (orgId: string, inboxItemId: string) =>
  processSourceRecord(
    { orgId, inboxItemId },
    { inOrg: orgScope(db, orgId), finalAttempt: false },
  );
/** The tax record of the same purchase, paid by card. */
function syncCardRecord(org: string) {
  const record = invoice(`4${String(Date.now()).slice(-14)}`, {
    aa: "12",
    series: "A",
    paymentTypes: ["7"],
  });
  m.received.mockResolvedValueOnce(page([record]));
  return runMydataSync(org, { trigger: "schedule" });
}

const billsOf = (org: string) =>
  db.select().from(documents).where(eq(documents.orgId, org));
const paymentsOf = (org: string) =>
  db.select().from(payments).where(eq(payments.orgId, org));
const flagsOf = (org: string) =>
  db.select().from(documentFlags).where(eq(documentFlags.orgId, org));

describe.skipIf(!enabled)("the automatic payment under concurrency", () => {
  afterAll(async () => {
    if (orgs.length === 0) return;
    for (const table of [
      documentFlags,
      paymentAllocations,
      payments,
      documentAttachments,
      inboxItems,
      files,
      documents,
      contacts,
      mailboxAccounts,
    ]) {
      await db.delete(table).where(inArray(table.orgId, orgs));
    }
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it("a mail receipt and its card record at once: one bill, one payment (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const row = await stagedReceipt(org);
      await Promise.all([read(org, row), syncCardRecord(org)]);
      const bills = await billsOf(org);
      expect(bills).toHaveLength(1);
      expect(bills[0].paidTotal).toBe("124.00");
      expect(await paymentsOf(org)).toHaveLength(1);
      expect(await flagsOf(org)).toEqual([]);
    }
  }, 120_000);

  it("Undo during a link that raises the doubt leaves no open doubt", async () => {
    const org = await newOrg();
    const id = await createDocument(db, org, "bill", {
      counterpartyTaxId: "123456789",
      number: "INV-77",
      issueDate: "2026-03-10",
    });
    const paid = await asApp(db, org, (tx) =>
      recordAutomaticPayment(tx, {
        orgId: org,
        documentId: id,
        paid: {
          origin: "file",
          proof: "PAID 100.00",
          today: new Date().toISOString().slice(0, 10),
        },
      }),
    );
    const onCredit = await storedRecord(db, org, {
      paidOnSpot: false,
    });

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let holderPid = 0;
    let linked!: () => void;
    const ready = new Promise<void>((r) => (linked = r));
    const holder = asApp(db, org, async (tx) => {
      holderPid = await backendPid(tx as unknown as TestDatabase);
      await linkDocumentToBill(tx, org, onCredit, id, "vat_number_amount");
      linked();
      await gate;
    });
    await ready;
    const undo = asApp(db, org, async (tx) => {
      await voidPayment(tx, { orgId: org, paymentId: paid!.paymentId });
      await closeStaleDoubts(tx, org);
    });
    undo.catch(() => undefined);
    await waitUntilBlockedBy(db, holderPid);
    release();
    await holder;
    await undo;

    expect((await flagsOf(org)).map((f) => [f.kind, f.status])).toEqual([
      ["payment_doubted", "resolved"],
    ]);
    expect((await billsOf(org))[0].paidTotal).toBe("0.00");
  }, 60_000);

  it("a CSV row beside the sync of its record makes one bill (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const row = {
        expenseDate: FIXTURE_DAY,
        total: "124.00",
        taxAmount: "24.00",
        supplierName: "Supplier SA",
        supplierVat: "123456789",
        supplierInvoiceNumber: "A 12",
        currencyCode: "EUR",
        __exchangeRate: "1",
      };
      await Promise.allSettled([
        asApp(db, org, async (tx) =>
          writeBill(
            tx,
            org,
            row,
            `csv-${org}`,
            await loadContactIndex(tx, org),
          ),
        ),
        syncCardRecord(org),
      ]);
      const bills = await billsOf(org);
      expect(bills).toHaveLength(1);
      expect((await paymentsOf(org)).length).toBeLessThanOrEqual(1);
    }
  }, 120_000);
});
