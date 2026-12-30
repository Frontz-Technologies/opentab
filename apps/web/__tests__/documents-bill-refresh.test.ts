import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  activities,
  documentFlags,
  documents,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  payments,
  users,
} from "@opentab/db/schema";
import { seedOrg, statedContent } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";
import { closePeriod } from "./books/writer-fixtures";

const { dbHolder, fx } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
  fx: vi.fn(async () => ({ rate: 0.92 })),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({ getFxRateWithFallback: fx }));
// PGlite has one connection: no advisory lock (the race tests use the real one).
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { applyTransition, updateBill } from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { prepareLineReplacement } from "@/lib/expenses";
import {
  ingestSourceRecord,
  prepareBillOfRow,
  refreshStoredRow,
  resolveFlag,
  type AfterLink,
  type SourceRecordInput,
} from "@/lib/documents";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
});
afterAll(async () => {
  await teardown();
});

let seq = 0;
const mail = (over: Partial<SourceRecordInput> = {}): SourceRecordInput => ({
  source: "mailbox",
  externalRef: `msg-${(seq += 1)}`,
  direction: "purchase",
  kind: "receipt",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-12-14",
  counterpartyName: "Acme",
  counterpartyTaxId: "123456789",
  documentNumber: "A-7",
  ...over,
});

/** The tax authority's record of the same purchase: 100.00 + 24.00. */
const sync = (over: Partial<SourceRecordInput> = {}) =>
  mail({
    source: "mydata_received",
    externalRef: `mark-${(seq += 1)}`,
    kind: "invoice",
    bookedVat: "24.00",
    ...over,
  });

/** What a provider hands the engine to split a bill into net and VAT. */
const fill: AfterLink = Object.assign(async () => {}, {
  prepare: () => {
    const replacement = prepareLineReplacement([
      {
        sortOrder: 0,
        name: "Acme",
        description: "",
        quantity: "1",
        unitPrice: "100.00",
        taxRate: "24.00",
        taxAmount: "24.00",
      },
    ]);
    return {
      total: replacement.total,
      taxAmount: replacement.taxAmount,
      content: statedContent("Acme", "100.00", "24.00", "24.00"),
      replacement,
      apply: async () => false,
    };
  },
});

/** Ingest as a caller that books records as bills. */
const ingest = (
  orgId: string,
  record: SourceRecordInput,
  options: Parameters<typeof ingestSourceRecord>[2] = {},
) =>
  ingestSourceRecord(orgId, record, {
    prepare: prepareBillOfRow,
    ...options,
  });

const billsOf = (orgId: string) =>
  db.select().from(documents).where(eq(documents.orgId, orgId));
const rowsOf = (orgId: string) =>
  db.select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const flagsOf = (orgId: string) =>
  db.select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

/** What a provider's fill gives for a record of `net` + `vat`. */
const fillOfLines = (net: string, vat: string): AfterLink => {
  const replacement = prepareLineReplacement([
    {
      sortOrder: 0,
      name: "Acme",
      description: "",
      quantity: "1",
      unitPrice: net,
      taxRate: "24.00",
      taxAmount: vat,
    },
  ]);
  return Object.assign(async () => {}, {
    prepare: () => ({
      total: replacement.total,
      taxAmount: replacement.taxAmount,
      content: statedContent("Acme", net, vat, "24.00"),
      replacement,
      apply: async () => false,
    }),
  });
};

const person = async (org: string) => {
  const [user] = await db
    .insert(users)
    .values({ id: `p-${org}`, name: "Person", email: `p-${org}@example.com` })
    .returning();
  return user.id;
};

/** A mailed bill of 124.00 with the tax record linked to it, VAT not yet stated. */
async function linked(slug: string) {
  const org = await seedOrg(db, slug);
  await ingest(org, mail());
  const record = sync({ bookedVat: undefined });
  const out = await ingest(org, record);
  expect(out.kind).toBe("linked");
  const [bill] = await billsOf(org);
  const row = (await rowsOf(org)).find((r) => r.source === "mydata_received")!;
  const reread = (over: Partial<SourceRecordInput>, afterLink = fill) =>
    refreshStoredRow(
      org,
      row.id,
      { ...record, ...over },
      { prepare: prepareBillOfRow, afterLink },
    );
  const rowNow = async () => (await rowsOf(org)).find((r) => r.id === row.id)!;
  return { org, bill, row, record, reread, rowNow };
}

const touch = async (org: string, billId: string) =>
  db.insert(activities).values({
    orgId: org,
    entityType: ENTITY_TYPE.DOCUMENT,
    entityId: billId,
    userId: await person(org),
    type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
  });

const openCards = async (org: string) =>
  (await flagsOf(org)).filter((f) => f.status === "open");

/** The record now states 134.00, of it 25.94 VAT. */
const dearer = { amount: "134.00", bookedVat: "25.94" };
const fill134 = () => fillOfLines("108.06", "25.94");
const shown = {
  expenseTotal: "124.00",
  expenseVat: "0.00",
  recordTotal: "134.00",
  recordVat: "25.94",
};

describe("a new read of a record linked to a bill", () => {
  it("fills the VAT of an untouched bill (R1)", async () => {
    const { org, reread } = await linked("rf-fill");
    await reread({ bookedVat: "24.00" });
    expect((await billsOf(org))[0]).toMatchObject({
      payableTotal: "124.00",
      vatTotal: "24.00",
    });
    expect(await openCards(org)).toHaveLength(0);
  });

  it("leaves a bill a person edited as it is (R2)", async () => {
    const { org, bill, reread, rowNow } = await linked("rf-touched");
    await touch(org, bill.id);
    await reread({ bookedVat: "24.00" });
    expect((await billsOf(org))[0].vatTotal).toBe("0.00");
    expect((await rowNow()).bookedVat).toBe("24.00");
  });

  it("asks once about a new total (R3, R4)", async () => {
    const { org, bill, reread, rowNow } = await linked("rf-total");
    expect((await reread(dearer, fill134()))?.kind).toBe("flagged");

    expect((await rowNow()).amount).toBe("134.00");
    expect((await rowNow()).documentId).toBe(bill.id);
    expect((await billsOf(org))[0].payableTotal).toBe("124.00");
    const [card] = await openCards(org);
    expect(card).toMatchObject({
      kind: "amount_mismatch",
      documentId: bill.id,
      detailJson: { documentAmount: "134.00", canonicalAmount: "124.00" },
    });

    expect(await reread(dearer, fill134())).toBeNull();
    expect(await resolveFlag(org, card.id, "keep")).toEqual({
      kind: "resolved",
    });
    await reread({ ...dearer, sourceUid: "u-2" }, fill134());
    expect(await openCards(org)).toHaveLength(0);

    await reread({ amount: "140.00", bookedVat: "27.10" });
    expect(await openCards(org)).toMatchObject([
      { detailJson: { documentAmount: "140.00" } },
    ]);
  });

  it('takes the new figures on "use the source" (R5)', async () => {
    const { org, reread } = await linked("rf-use");
    await reread(dearer, fill134());
    const [card] = await openCards(org);
    expect(
      await resolveFlag(org, card.id, "use_source", fill134(), {
        userId: await person(org),
        expected: shown,
      }),
    ).toEqual({ kind: "resolved" });
    expect((await billsOf(org))[0]).toMatchObject({
      payableTotal: "134.00",
      vatTotal: "25.94",
    });
  });

  it("refuses a total below what a person paid, in words (R6)", async () => {
    const { org, bill, reread } = await linked("rf-below");
    await db.transaction((tx) =>
      updateBill(tx, {
        orgId: org,
        documentId: bill.id,
        paidOn: "2026-12-15",
      }),
    );
    const cheaper = fillOfLines("80.65", "19.35");
    await reread({ amount: "100.00", bookedVat: "19.35" }, cheaper);
    const [card] = await openCards(org);
    expect(
      await resolveFlag(org, card.id, "use_source", cheaper, {
        userId: await person(org),
        expected: { ...shown, recordTotal: "100.00", recordVat: "19.35" },
      }),
    ).toEqual({ kind: "unsupported", reason: "total_below_committed" });
    expect((await billsOf(org))[0].payableTotal).toBe("124.00");
    expect(await openCards(org)).toHaveLength(1);
  });

  it("writes nothing for the same figures (R7)", async () => {
    const { org, reread, rowNow } = await linked("rf-same");
    const before = await rowNow();
    expect(await reread({})).toBeNull();
    expect(await rowNow()).toEqual(before);
    expect(await openCards(org)).toHaveLength(0);
  });

  it("does not touch a void bill (R8)", async () => {
    const { org, bill, reread, rowNow } = await linked("rf-void");
    await db.transaction((tx) =>
      applyTransition(tx, {
        orgId: org,
        documentId: bill.id,
        action: "void",
        voidReason: "mistake",
      }),
    );
    await reread(dearer, fill134());
    expect(await rowNow()).toMatchObject({
      amount: "134.00",
      documentId: bill.id,
    });
    expect(await openCards(org)).toHaveLength(0);
  });

  it("changes the supplier on the row only (R10)", async () => {
    const { org, reread, rowNow } = await linked("rf-name");
    await reread({ counterpartyName: "Acme Trading" });
    expect((await rowNow()).counterpartyName).toBe("Acme Trading");
    expect((await billsOf(org))[0].counterpartyName).toBe("Acme");
  });

  it("drops the card when the total is the bill's again (R11)", async () => {
    const { org, reread } = await linked("rf-back");
    await reread(dearer, fill134());
    await reread({ amount: "124.00", bookedVat: undefined });
    expect(await openCards(org)).toHaveLength(0);
  });

  it("stores the figures when the period is closed (R12)", async () => {
    const { org, reread, rowNow } = await linked("rf-closed");
    await closePeriod(db, org, "2026-12-01", "2026-12-31");
    await reread({ bookedVat: "24.00" });
    expect((await rowNow()).bookedVat).toBe("24.00");
    expect((await billsOf(org))[0].vatTotal).toBe("0.00");
  });
});
