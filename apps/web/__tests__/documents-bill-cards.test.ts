import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentFlags,
  documentLinks,
  expenseCategories,
  documents,
  expenses,
  inboundDocuments,
  payments,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { PeriodClosedError, recordPayment } from "@/lib/books";
import type { Db } from "@opentab/db";
import { asApp, closePeriod, createDocument } from "./books/writer-fixtures";
import { identityFromFields } from "@/lib/documents/identity";
import { planFor, seedOrg } from "./helpers/documents-fixtures";
import {
  ARRIVING,
  BASE_BILL,
  storedRecord,
} from "./helpers/bill-matching-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection: no advisory lock (the race tests use the real one).
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { reconcileDocument } from "@/lib/documents/reconcile";
import {
  settlePurchase,
  settleSourceReview,
} from "@/lib/documents/settle-purchase";
import { claimAndFill } from "@/lib/documents/claim";
import { applyReconciled } from "@/lib/documents/apply";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  // The gate is open for these tests; the constant is restored afterwards.
  (DOCUMENT_READ_KINDS as string[]).push("bill", "supplier_credit");
  orgA = await seedOrg(db, "bc-a");
  orgB = await seedOrg(db, "bc-b");
});
afterAll(async () => {
  (DOCUMENT_READ_KINDS as string[]).length = 0;
  await teardown();
});

const bill = (orgId: string, over: Record<string, unknown> = {}) => {
  const { kind = "bill", ...rest } = over;
  return createDocument(db, orgId, kind as "bill", { ...BASE_BILL, ...rest });
};

/** Runs the settlement as opentab_app inside the organisation, like a request. */
const settle = (orgId: string, row: InboundDocument) =>
  asApp(db, orgId, async (tx) => {
    const prepare = async () =>
      planFor(tx as unknown as TestDatabase, orgId, "100.00", "0.00", {
        trusted: true,
      });
    dbHolder.current = tx as unknown as TestDatabase;
    try {
      return await settlePurchase(orgId, row, { prepare });
    } finally {
      dbHolder.current = db;
    }
  });

const flagsOf = (orgId: string) =>
  db.select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const expensesOf = (orgId: string) =>
  db.select().from(expenses).where(eq(expenses.orgId, orgId));
const rowOf = async (id: string) =>
  (
    await db.select().from(inboundDocuments).where(eq(inboundDocuments.id, id))
  )[0];

describe("N-1: a card on a bill names the document", () => {
  it("raises an amount_mismatch against the bill, not against an expense", async () => {
    const org = await seedOrg(db, "bc-mismatch");
    const id = await bill(org, { payable: "100.01" });
    const row = await storedRecord(db, org);
    const out = await settle(org, row);
    expect(out.kind).toBe("flagged");
    const [flag] = await flagsOf(org);
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      documentId: id,
      expenseId: null,
    });
    expect(flag.detailJson).toMatchObject({ canonicalAmount: "100.01" });
    // The record is not booked a second time.
    expect(await expensesOf(org)).toHaveLength(0);
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("a sibling of a record booked to a bill raises its card on the bill", async () => {
    const org = await seedOrg(db, "bc-sibling");
    const id = await bill(org);
    const first = await storedRecord(db, org, { sourceUid: "UID-SIB" });
    await db
      .update(inboundDocuments)
      .set({ documentId: id, status: INBOUND_DOCUMENT_STATUS.MATCHED })
      .where(eq(inboundDocuments.id, first.id));
    const second = await storedRecord(db, org, {
      sourceUid: "UID-SIB",
      amount: "100.01",
    });
    expect((await settle(org, second)).kind).toBe("flagged");
    const [flag] = await flagsOf(org);
    expect(flag).toMatchObject({ documentId: id, expenseId: null });
    expect(await expensesOf(org)).toHaveLength(0);
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("raises a possible_duplicate with the bills as document candidates", async () => {
    const org = await seedOrg(db, "bc-several");
    const first = await bill(org);
    const second = await bill(org);
    const row = await storedRecord(db, org);
    const out = await settle(org, row);
    expect(out.kind).toBe("flagged");
    const [flag] = await flagsOf(org);
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
    expect([first, second]).toContain(flag.documentId);
    expect(flag.expenseId).toBeNull();
    const candidates = (
      flag.detailJson as { candidates: { id: string; document?: true }[] }
    ).candidates;
    expect(candidates.map((c) => c.id).sort()).toEqual([first, second].sort());
    expect(candidates.every((c) => c.document === true)).toBe(true);
  });

  it("raises the suggestion card against a bill when the number is missing", async () => {
    const org = await seedOrg(db, "bc-suggest");
    const id = await bill(org);
    const row = await storedRecord(db, org, {
      documentNumber: null,
      documentNumberNormalized: null,
    });
    const out = await settle(org, row);
    expect(out.kind).toBe("created");
    const [draft] = await expensesOf(org);
    const [flag] = await flagsOf(org);
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
      expenseId: draft.id,
      relatedDocumentId: id,
      relatedExpenseId: null,
    });
    expect(await flagsOf(orgB)).toHaveLength(0);
  });
});

describe("N-3: a bill compares payable plus withholding", () => {
  const withheld = {
    payable: "104.00",
    lineNetTotal: "124.00",
    taxExclusiveTotal: "124.00",
    taxInclusiveTotal: "124.00",
    withholdingTotal: "20.00",
  };
  const record = (org: string, amount: string) =>
    storedRecord(db, org, { amount });

  it("links a record of 124 to a bill of 124 with 20 withheld", async () => {
    const org = await seedOrg(db, "bc-wh-link");
    const id = await bill(org, withheld);
    const row = await record(org, "124.00");
    expect((await settle(org, row)).kind).toBe("linked");
    expect((await rowOf(row.id)).documentId).toBe(id);
    expect(await expensesOf(org)).toHaveLength(0);
  });

  it("does not link a record of 124 to a bill of 104 with nothing withheld", async () => {
    const org = await seedOrg(db, "bc-wh-none");
    await bill(org, { payable: "104.00" });
    const row = await record(org, "124.00");
    expect((await settle(org, row)).kind).not.toBe("linked");
    expect((await rowOf(row.id)).documentId).toBeNull();
  });

  it("claimAndFill compares the gross and the card shows it", async () => {
    const org = await seedOrg(db, "bc-wh-claim");
    const id = await bill(org, withheld);
    const row = await record(org, "124.00");
    const result = await asApp(db, org, (tx) =>
      claimAndFill(tx, org, row, id, "auto"),
    );
    expect(result).toBe("linked");
    const other = await bill(org, { ...withheld, number: "OTHER-1" });
    const wrong = await record(org, "104.00");
    expect(
      await asApp(db, org, (tx) => claimAndFill(tx, org, wrong, other, "auto")),
    ).toBe("amount_differs");
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("the card of a mismatch holds the gross as the bill's amount", async () => {
    const org = await seedOrg(db, "bc-wh-card");
    await bill(org, withheld);
    const row = await record(org, "125.00");
    await settle(org, row);
    const [flag] = await flagsOf(org);
    expect(flag.detailJson).toMatchObject({ canonicalAmount: "124.00" });
  });
});

describe("N-4: the fill pays the open balance", () => {
  const fill = (
    org: string,
    id: string,
    fill: { paymentDate?: string; categoryId?: string } = {
      paymentDate: "2026-03-12",
    },
  ) =>
    asApp(db, org, (tx) =>
      applyReconciled(
        tx,
        org,
        {
          entity: "expense" as const,
          identity: ARRIVING,
          insert: async () => ({ failed: "lost" as const }),
        },
        {
          idempotencyKey: `k-${id}`,
          resolve: { kind: "link", target: { type: "expense", id } },
          fill,
        },
      ),
    );
  const paidOf = async (id: string) =>
    (await db.select().from(documents).where(eq(documents.id, id)))[0]
      .paidTotal;
  const allocationsOf = async (org: string) =>
    db.select().from(payments).where(eq(payments.orgId, org));

  it("pays only what is left of a part-paid bill", async () => {
    const org = await seedOrg(db, "bc-pay-part");
    const id = await bill(org, { payable: "100.00" });
    await asApp(db, org, (tx) =>
      recordPayment(tx as Db, {
        orgId: org,
        direction: "out",
        paidOn: "2026-03-11",
        amount: "40.00",
        currencyCode: "EUR",
        exchangeRate: "1",
        allocations: [{ documentId: id, amount: "40.00" }],
      }),
    );
    await fill(org, id);
    expect(await paidOf(id)).toBe("100.00");
  });

  it("pays only what a supplier credit left open", async () => {
    const org = await seedOrg(db, "bc-pay-credit");
    const id = await bill(org, { payable: "100.00" });
    const credit = await bill(org, {
      kind: "supplier_credit",
      payable: "30.00",
    });
    await db.insert(documentLinks).values({
      orgId: org,
      fromDocumentId: credit,
      toDocumentId: id,
      type: "credits",
      amount: "30.00",
    });
    await fill(org, id);
    expect(await paidOf(id)).toBe("70.00");
  });

  it("makes no payment when nothing is open", async () => {
    const org = await seedOrg(db, "bc-pay-none");
    const id = await bill(org, { payable: "100.00", paidTotal: "100.00" });
    await fill(org, id);
    expect(await allocationsOf(org)).toHaveLength(0);
    expect(await paidOf(id)).toBe("100.00");
    expect(await allocationsOf(orgB)).toHaveLength(0);
  });

  it("a refused payment fails the whole fill loudly, the category stays unset", async () => {
    const org = await seedOrg(db, "bc-pay-closed");
    await closePeriod(db, org, "2025-01-01", "2025-12-31");
    const id = await bill(org, { payable: "100.00" });
    const [cat] = await db
      .insert(expenseCategories)
      .values({
        orgId: org,
        groupCode: "other",
        code: "travel",
        name: "Travel",
      })
      .returning();
    await expect(
      fill(org, id, { categoryId: cat.id, paymentDate: "2025-06-01" }),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    const [after] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, id));
    expect(after.categoryId).toBeNull();
    expect(await paidOf(id)).toBe("0.00");
    expect(await allocationsOf(org)).toHaveLength(0);
  });
});

describe("N-7: what a supplier credit, VAT, a deleted bill and the window do", () => {
  const arriving = (over: Record<string, unknown> = {}) =>
    identityFromFields(
      {
        direction: "purchase",
        docType: "credit_note",
        partyTaxId: "123456789",
        partyName: "Supplier SA",
        number: "INV-77",
        issueDate: "2026-03-10",
        currency: "EUR",
        amount: "50.00",
        bookedVat: "0.00",
        ...over,
      },
      "GR",
    );
  const reconcile = (org: string, identity: ReturnType<typeof arriving>) =>
    asApp(db, org, (tx) =>
      reconcileDocument(tx, org, identity, {
        documentKinds: ["bill", "supplier_credit"],
      }),
    );

  it("links a credit note to a supplier credit, not an invoice", async () => {
    const org = await seedOrg(db, "n7-kind");
    await bill(org, { kind: "supplier_credit", payable: "50.00" });
    expect((await reconcile(org, arriving())).kind).toBe("link");
    expect(
      (await reconcile(org, arriving({ docType: "invoice" }))).kind,
    ).not.toBe("link");
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("compares the booked VAT", async () => {
    const org = await seedOrg(db, "n7-vat");
    await bill(org, {
      payable: "55.00",
      lineNetTotal: "50.00",
      taxExclusiveTotal: "50.00",
      vatTotal: "5.00",
      taxInclusiveTotal: "55.00",
    });
    const link = (bookedVat: string) =>
      reconcile(
        org,
        arriving({ docType: "invoice", amount: "55.00", bookedVat }),
      );
    expect((await link("5.00")).kind).toBe("link");
    expect((await link("9.00")).kind).not.toBe("link");
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("keeps the 90-day window and drops the 91st day", async () => {
    const org = await seedOrg(db, "n7-window");
    await bill(org, { payable: "50.00", issueDate: "2025-12-09" });
    const run = () =>
      reconcile(org, arriving({ docType: "invoice", issueDate: "2026-03-10" }));
    expect((await run()).kind).not.toBe("link");
    await bill(org, { payable: "50.00", issueDate: "2025-12-10" });
    expect((await run()).kind).toBe("link");
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("loses a claim on an ignored record", async () => {
    const org = await seedOrg(db, "n7-ignored");
    const id = await bill(org, { payable: "100.00" });
    const row = await storedRecord(db, org, {
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
    });
    expect(
      await asApp(db, org, (tx) => claimAndFill(tx, org, row, id, "auto")),
    ).toBe("lost");
    expect((await rowOf(row.id)).status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("keeps the category already on the bill", async () => {
    const org = await seedOrg(db, "n7-category");
    const [first, second] = await db
      .insert(expenseCategories)
      .values([
        { orgId: org, groupCode: "other", code: "c1", name: "One" },
        { orgId: org, groupCode: "other", code: "c2", name: "Two" },
      ])
      .returning();
    const id = await bill(org, { categoryId: first.id });
    await asApp(db, org, (tx) =>
      applyReconciled(
        tx,
        org,
        {
          entity: "expense" as const,
          identity: ARRIVING,
          insert: async () => ({ failed: "lost" as const }),
        },
        {
          idempotencyKey: "n7-category",
          resolve: { kind: "link", target: { type: "expense", id } },
          fill: { categoryId: second.id },
        },
      ),
    );
    const [after] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, id));
    expect(after.categoryId).toBe(first.id);
    expect(await flagsOf(orgB)).toHaveLength(0);
  });

  it("signs the card of a supplier credit as negative", async () => {
    const org = await seedOrg(db, "n7-sign");
    await bill(org, { kind: "supplier_credit", payable: "50.00" });
    const row = await storedRecord(db, org, {
      kind: "credit_note",
      amount: "-49.00",
    });
    expect((await settle(org, row)).kind).toBe("flagged");
    const [flag] = await flagsOf(org);
    expect(flag.detailJson).toMatchObject({ canonicalAmount: "-50.00" });
    expect(await flagsOf(orgB)).toHaveLength(0);
  });
});

describe("N-8: the signed total of a bill exists once", () => {
  it("the list shows gross, signed, and never -0.00", async () => {
    const { signedBillTotal } = await import("@/lib/documents/bill-total");
    const gross = { payableTotal: "104.00", withholdingTotal: "20.00" };
    expect(signedBillTotal({ kind: "bill", ...gross })).toBe("124.00");
    expect(signedBillTotal({ kind: "supplier_credit", ...gross })).toBe(
      "-124.00",
    );
    expect(
      signedBillTotal({
        kind: "supplier_credit",
        payableTotal: "0.00",
        withholdingTotal: "0.00",
      }),
    ).toBe("0.00");
    expect(await flagsOf(orgB)).toHaveLength(0);
  });
});

describe("O-1: a record with a review reason names the bill, not an expense", () => {
  it("raises its card on the bill and books nothing", async () => {
    const org = await seedOrg(db, "bc-review");
    const id = await bill(org);
    const row = await storedRecord(db, org, { reviewReason: "extra_charges" });
    const out = await asApp(db, org, async (tx) => {
      dbHolder.current = tx as unknown as TestDatabase;
      try {
        return await settleSourceReview(org, row, {});
      } finally {
        dbHolder.current = db;
      }
    });
    expect(out.kind).toBe("flagged");
    const [flag] = await flagsOf(org);
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
      documentId: id,
      expenseId: null,
    });
    expect(await expensesOf(org)).toHaveLength(0);
    // The other organisation sees nothing of it.
    expect(await flagsOf(orgB)).toHaveLength(0);
  });
});
