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
import { seedOrg } from "./helpers/documents-fixtures";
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

import { applyTransition, recordAutomaticPayment } from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { prepareLineReplacement } from "@/lib/expenses";
import {
  confirmNoVat,
  ingestSourceRecord,
  listExceptions,
  lockingSource,
  prepareBillOfRow,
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

async function booked(slug: string, record = mail()) {
  const org = await seedOrg(db, slug);
  const out = await ingest(org, record);
  expect(out.kind).toBe("created");
  const [bill] = await billsOf(org);
  return { org, bill };
}

describe("a mailed file becomes a bill", () => {
  it("is booked once, as stated, unpaid, with its record linked", async () => {
    const { org, bill } = await booked("be-new");

    expect(bill).toMatchObject({
      kind: "bill",
      origin: "mailbox",
      number: "A-7",
      amountsMode: "recorded",
      payableTotal: "124.00",
      vatTotal: "0.00",
      paidTotal: "0.00",
      counterpartyName: "Acme",
    });
    const [row] = await rowsOf(org);
    expect(row).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      documentId: bill.id,
    });
    expect(
      await db.select().from(expenses).where(eq(expenses.orgId, org)),
    ).toHaveLength(0);
  });

  it("names a supplier without a name by the tax ID", async () => {
    const { bill } = await booked("be-taxid", mail({ counterpartyName: null }));
    expect(bill.counterpartyName).toBe("123456789");
  });

  it("stays in the inbox when nobody is named", async () => {
    const org = await seedOrg(db, "be-nobody");
    const out = await ingest(
      org,
      mail({ counterpartyName: null, counterpartyTaxId: null }),
    );
    expect(out.kind).toBe("unmatched");
    expect(await billsOf(org)).toHaveLength(0);
  });

  it("stays in the inbox without a rate for its currency (B28)", async () => {
    const org = await seedOrg(db, "be-rate");
    fx.mockRejectedValueOnce(new Error("no rate"));
    const out = await ingest(org, mail({ currency: "USD" }));
    expect(out.kind).toBe("unmatched");
    expect(await billsOf(org)).toHaveLength(0);
  });

  it("keeps the day's rate of another currency", async () => {
    const { bill } = await booked("be-usd", mail({ currency: "USD" }));
    expect(bill).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
  });

  it("stays in the inbox in a closed period and says why (B32)", async () => {
    const org = await seedOrg(db, "be-closed");
    await closePeriod(db, org, "2026-12-01", "2026-12-31");
    const out = await ingest(org, mail());

    expect(out.kind).toBe("unmatched");
    expect(await billsOf(org)).toHaveLength(0);
    const [row] = await rowsOf(org);
    expect(row).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      buildFailure: "period_closed",
    });
  });

  it("is not booked again after a person voided the bill (B20)", async () => {
    const first = mail({ sourceUid: "UID-20" });
    const { org, bill } = await booked("be-void", first);
    await db.transaction((tx) =>
      applyTransition(tx, { orgId: org, documentId: bill.id, action: "void" }),
    );

    const out = await ingest(org, mail({ sourceUid: "UID-20" }));

    expect(out.kind).toBe("ignored");
    expect(await billsOf(org)).toHaveLength(1);
  });
});

describe("the tax record fills in the VAT of a mailed bill", () => {
  it("splits the bill and leaves what is owed (B16)", async () => {
    const { org, bill } = await booked("be-fill");
    await db.transaction((tx) =>
      recordAutomaticPayment(tx, {
        orgId: org,
        documentId: bill.id,
        paid: { origin: "file", proof: "VISA APPROVED" },
      }),
    );

    const out = await ingest(org, sync(), { afterLink: fill });

    expect(out).toMatchObject({ kind: "linked", expenseId: bill.id });
    const [after] = await billsOf(org);
    expect(after).toMatchObject({
      lineNetTotal: "100.00",
      vatTotal: "24.00",
      payableTotal: "124.00",
      paidTotal: "124.00",
    });
    expect((await rowsOf(org)).map((r) => r.documentId)).toEqual([
      bill.id,
      bill.id,
    ]);
    const paid = await db
      .select()
      .from(payments)
      .where(eq(payments.orgId, org));
    expect(paid).toMatchObject([
      { amount: "124.00", origin: "file", voidedAt: null },
    ]);
    expect(await flagsOf(org)).toHaveLength(0);
  });

  it("leaves a bill a person edited, and asks", async () => {
    const { org, bill } = await booked("be-edited");
    const [user] = await db
      .insert(users)
      .values({ id: `u-${org}`, name: "Person", email: `${org}@example.com` })
      .returning();
    await db.insert(activities).values({
      orgId: org,
      entityType: ENTITY_TYPE.DOCUMENT,
      entityId: bill.id,
      userId: user.id,
      type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
    });

    const out = await ingest(org, sync(), { afterLink: fill });

    expect(out.kind).toBe("flagged");
    expect((await billsOf(org))[0].vatTotal).toBe("0.00");
    expect(await flagsOf(org)).toMatchObject([{ documentId: bill.id }]);
  });

  it("waits while the bill's month is closed (B40)", async () => {
    const { org, bill } = await booked("be-fill-closed");
    await closePeriod(db, org, "2026-12-01", "2026-12-31");

    const out = await ingest(org, sync(), { afterLink: fill });

    expect(out.kind).toBe("unmatched");
    expect((await billsOf(org))[0].vatTotal).toBe("0.00");
    const waiting = (await rowsOf(org)).find((r) => r.documentId !== bill.id);
    expect(waiting?.buildFailure).toBe("period_closed");
  });
});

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

const autoPay = (orgId: string, documentId: string) =>
  db.transaction((tx) =>
    recordAutomaticPayment(tx, {
      orgId,
      documentId,
      paid: { origin: "file", proof: "VISA APPROVED" },
    }),
  );

const livePaid = async (orgId: string) =>
  (await db.select().from(payments).where(eq(payments.orgId, orgId))).filter(
    (p) => !p.voidedAt,
  );

describe("a card on a bill", () => {
  async function mismatch(slug: string) {
    const { org, bill } = await booked(slug);
    const fill134 = fillOfLines("108.06", "25.94");
    const out = await ingest(
      org,
      sync({ amount: "134.00", bookedVat: "25.94" }),
      { afterLink: fill134 },
    );
    expect(out.kind).toBe("flagged");
    const [flag] = await flagsOf(org);
    expect(flag).toMatchObject({
      kind: "amount_mismatch",
      documentId: bill.id,
    });
    expect(await billsOf(org)).toHaveLength(1);
    const shown = {
      expenseTotal: "124.00",
      expenseVat: "0.00",
      recordTotal: "134.00",
      recordVat: "25.94",
    };
    return { org, bill, flag, fill134, shown };
  }

  it('"use the source" takes the record and the automatic payment follows (B18, B64)', async () => {
    const { org, bill, flag, fill134, shown } = await mismatch("be-source");
    await autoPay(org, bill.id);
    const userId = await person(org);

    expect(
      await resolveFlag(org, flag.id, "use_source", fill134, {
        userId,
        expected: shown,
      }),
    ).toEqual({ kind: "resolved" });

    const [after] = await billsOf(org);
    expect(after).toMatchObject({
      payableTotal: "134.00",
      vatTotal: "25.94",
      paidTotal: "134.00",
    });
    expect(await livePaid(org)).toMatchObject([
      { amount: "134.00", origin: "file" },
    ]);
    expect((await rowsOf(org)).every((r) => r.documentId === bill.id)).toBe(
      true,
    );
    const history = await db
      .select()
      .from(activities)
      .where(eq(activities.entityId, bill.id));
    expect(history).toMatchObject([
      { userId, payload: { oldTotal: "124.00", newTotal: "134.00" } },
    ]);
  });

  it('"use the source" writes nothing when the card showed other amounts', async () => {
    const { org, flag, fill134, shown } = await mismatch("be-stale");
    const out = await resolveFlag(org, flag.id, "use_source", fill134, {
      userId: await person(org),
      expected: { ...shown, expenseTotal: "120.00" },
    });
    expect(out).toEqual({ kind: "changed" });
    expect((await billsOf(org))[0].payableTotal).toBe("124.00");
    expect(await flagsOf(org)).toMatchObject([{ status: "open" }]);
  });

  it('"keep mine" links the record and changes no amount', async () => {
    const { org, bill, flag } = await mismatch("be-keep");
    expect(await resolveFlag(org, flag.id, "keep")).toEqual({
      kind: "resolved",
    });
    expect((await billsOf(org))[0].payableTotal).toBe("124.00");
    expect((await rowsOf(org)).every((r) => r.documentId === bill.id)).toBe(
      true,
    );
  });

  async function suggested(slug: string) {
    const { org, bill: older } = await booked(slug);
    const out = await ingest(org, sync({ documentNumber: null }), {
      afterLink: fill,
    });
    expect(out.kind).toBe("created");
    const newer = (await billsOf(org)).find((b) => b.id !== older.id)!;
    const [flag] = await flagsOf(org);
    expect(flag).toMatchObject({
      kind: "suggested_match",
      documentId: newer.id,
      relatedDocumentId: older.id,
    });
    return { org, older, newer, flag };
  }

  it('"same document" keeps the older bill, with the VAT and one payment (B33)', async () => {
    const { org, older, newer, flag } = await suggested("be-same");
    expect(newer.vatTotal).toBe("24.00");
    await autoPay(org, newer.id);

    expect(await resolveFlag(org, flag.id, "same_document", fill)).toEqual({
      kind: "resolved",
    });

    const bills = await billsOf(org);
    expect(bills.find((b) => b.id === older.id)).toMatchObject({
      status: "booked",
      payableTotal: "124.00",
      vatTotal: "24.00",
      paidTotal: "124.00",
    });
    expect(bills.find((b) => b.id === newer.id)).toMatchObject({
      status: "void",
      voidReason: "duplicate",
    });
    expect((await rowsOf(org)).map((r) => r.documentId)).toEqual([
      older.id,
      older.id,
    ]);
    expect(await livePaid(org)).toHaveLength(1);
  });

  it('"same document" leaves both bills when a person edited the newer', async () => {
    const { org, newer, flag } = await suggested("be-same-edited");
    await db.insert(activities).values({
      orgId: org,
      entityType: ENTITY_TYPE.DOCUMENT,
      entityId: newer.id,
      userId: await person(org),
      type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
    });
    expect(await resolveFlag(org, flag.id, "same_document", fill)).toEqual({
      kind: "unsupported",
      reason: "draft_edited",
    });
    expect((await billsOf(org)).map((b) => b.status)).toEqual([
      "booked",
      "booked",
    ]);
  });

  it("a confirmed bill without VAT takes no fill", async () => {
    const { org, bill } = await booked("be-novat");
    expect(await confirmNoVat(org, bill.id)).toEqual({ kind: "confirmed" });
    expect(await confirmNoVat(org, bill.id)).toEqual({ kind: "confirmed" });
    const out = await ingest(org, sync(), { afterLink: fill });
    expect(out.kind).toBe("flagged");
    expect((await billsOf(org))[0].vatTotal).toBe("0.00");
  });
});

describe("what the screens ask about a bill", () => {
  it("names the tax record that locks the total, and no lock for a mailed one", async () => {
    const { org, bill } = await booked("be-lock");
    expect(await lockingSource(org, bill.id)).toBeNull();
    await ingest(org, sync(), { afterLink: fill });
    expect(await lockingSource(org, bill.id)).toBe("mydata_received");
  });

  it("gives the document id on a to-do row of a bill", async () => {
    const { org, bill } = await booked("be-todo");
    const rows = await listExceptions(org);
    const category = rows.find((r) => r.kind === "expense_missing_category");
    expect(category).toMatchObject({
      expenseId: bill.id,
      documentId: bill.id,
    });
  });
});
