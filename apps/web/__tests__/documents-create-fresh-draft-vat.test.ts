import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  expenseItems,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";

/**
 * With no keyed draft to adopt, a fresh draft is made for the row and goes
 * through the same fill-and-check as a keyed draft or a match. It starts at
 * 0.00 VAT (the record's amount is the line, inclusive). When the fill gives
 * it the record's VAT, the expense is created. When nothing fills it (no
 * `afterLink`, no lines), the claim makes no draft, an `amount_mismatch` flag
 * is raised on the row (no expense), and the row stays unmatched.
 */
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
// This stand-in keeps its promise: one turn per organisation at a time.
vi.mock("@/lib/documents/lock", async (importOriginal) => {
  const tails = new Map<string, Promise<unknown>>();
  return {
    ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
    withOrgLock: <T>(orgId: string, fn: () => Promise<T>): Promise<T> => {
      const run = (tails.get(orgId) ?? Promise.resolve()).then(fn, fn);
      tails.set(
        orgId,
        run.catch(() => undefined),
      );
      return run;
    },
  };
});

import {
  createExpenseFromSourceRecord,
  raiseAmountMismatch,
} from "@/lib/documents";
import { normalizeDocumentNumber } from "@/lib/documents/normalize-number";

const provider = "../lib/country/providers/gr/integrations/mydata/inbound";
const { fillMissingVat } = await import(`${provider}/fill-vat`);

describe("create expense from a document: the fresh draft's VAT cannot match", () => {
  let teardown: () => Promise<void>;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  async function seedDoc(overrides = {}, forOrg: string) {
    counter += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: forOrg,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        externalRef: `FRESH-VAT-${counter}`,
        counterpartyTaxId: "EL123456789",
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: normalizeDocumentNumber("TPY 0012"),
        ...overrides,
      })
      .returning();
    return row;
  }

  it("flags the row when the record states a VAT the fresh draft cannot book", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-one");
    // No keyed draft is left behind, so a fresh one is made. The record states
    // a VAT the fresh draft (0.00) disagrees with.
    const doc = await seedDoc({ bookedVat: "30.00" }, org);

    const result = await createExpenseFromSourceRecord(org, doc.id);

    expect(result).toEqual({
      kind: "unsupported",
      reason: "amount_mismatch",
    });
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flag).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      status: DOCUMENT_FLAG_STATUS.OPEN,
      expenseId: null,
      inboundDocumentId: doc.id,
    });
    // The record shows both VATs, so the user can decide.
    expect(flag.detailJson).toMatchObject({
      documentVat: "30.00",
      canonicalVat: "0.00",
    });

    // No draft was made: the row is still unmatched and unlinked.
    const [after] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, doc.id));
    expect(after.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(after.matchedExpenseId).toBeNull();

    // No expense was created.
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, org));
    expect(rows).toHaveLength(0);
  });

  it("books a fresh draft with the record's VAT when afterLink fills it", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-fill");
    const doc = await seedDoc(
      {
        bookedVat: "24.00",
        rawPayloadJson: invoice("400000000000001", {
          lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
        }),
      },
      org,
    );

    const result = await createExpenseFromSourceRecord(org, doc.id, {
      afterLink: fillMissingVat,
    });

    expect(result).toEqual({ kind: "created", expenseId: expect.any(String) });

    const [expense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, org));
    expect(expense.total).toBe("124.00");
    expect(expense.taxAmount).toBe("24.00");

    const items = await dbHolder.current
      .select({ taxAmount: expenseItems.taxAmount })
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, expense.id));
    expect(items.map((i) => i.taxAmount)).toEqual(["24.00"]);

    const [after] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, doc.id));
    expect(after.matchedExpenseId).toBe(expense.id);

    const flags = await dbHolder.current
      .select({ id: documentFlags.id })
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(flags).toHaveLength(0);
  });

  it("closes the named possible_duplicate card when the fresh draft's VAT cannot match, leaving one open card", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-close");
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboundDocumentId: doc.id,
        detailJson: {},
      })
      .returning();

    const result = await createExpenseFromSourceRecord(org, doc.id, {
      closeFlagId: named.id,
    });

    expect(result).toEqual({ kind: "unsupported", reason: "amount_mismatch" });
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    const open = flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN);
    expect(open).toHaveLength(1);
    expect(open[0].kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flags.find((f) => f.id === named.id)?.status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, org));
    expect(rows).toHaveLength(0);
  });

  it("keeps the named card open when the amount_mismatch card was already handled", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-handled");
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboundDocumentId: doc.id,
        detailJson: {},
      })
      .returning();
    await dbHolder.current.insert(documentFlags).values({
      orgId: org,
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      inboundDocumentId: doc.id,
      detailJson: {},
      status: DOCUMENT_FLAG_STATUS.DISMISSED,
    });

    const result = await createExpenseFromSourceRecord(org, doc.id, {
      closeFlagId: named.id,
    });

    expect(result).toEqual({ kind: "unsupported", reason: "amount_mismatch" });
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    const open = flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN);
    expect(open).toHaveLength(1);
    expect(open[0].id).toBe(named.id);
  });

  it("raises the card and closes the named flag in one transaction", async () => {
    const org = await seedOrg(dbHolder.current, "fresh-vat-atomic");
    const doc = await seedDoc({}, org);
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboundDocumentId: doc.id,
        detailJson: {},
      })
      .returning();
    const raise = (tx: unknown) =>
      raiseAmountMismatch(tx as never, org, {
        expenseId: null,
        inboundDocumentId: doc.id,
        documentAmount: "124.00",
        canonicalAmount: null,
        closeFlagId: named.id,
      });

    // The card and the close are one unit: a later failure rolls both back.
    await expect(
      dbHolder.current.transaction(async (tx) => {
        await raise(tx);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const afterRollback = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    expect(afterRollback).toHaveLength(1);
    expect(afterRollback[0]).toMatchObject({
      id: named.id,
      status: DOCUMENT_FLAG_STATUS.OPEN,
    });

    const result = await dbHolder.current.transaction(raise);
    expect(result.created).toBe(true);
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org));
    const open = flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN);
    expect(open).toHaveLength(1);
    expect(open[0].kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flags.find((f) => f.id === named.id)?.status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
  });
});
