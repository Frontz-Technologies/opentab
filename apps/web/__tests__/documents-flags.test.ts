import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseItems,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  fillOf,
  seedExpense,
  seedOrg,
  sourceRecord,
  resolveWithShownAmounts,
} from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { confirmNoVat, ingestSourceRecord, resolveFlag } from "@/lib/documents";
import { createFlag } from "@/lib/documents/create-flag";

describe("document flags", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "flags-a");
    otherOrgId = await seedOrg(ctx.db, "flags-b");
  });

  afterAll(async () => {
    await teardown();
  });

  async function mismatch(org: string, ref: string, currency = "EUR") {
    const expense = await seedExpense(dbHolder.current, org, {
      supplierInvoiceNumber: `N${ref}`,
      contactVatNumber: "123456789",
    });
    const outcome = await ingestSourceRecord(
      org,
      sourceRecord({
        externalRef: ref,
        documentNumber: `N${ref}`,
        amount: "150.00",
        currency,
      }),
    );
    if (outcome.kind !== "flagged") throw new Error("expected flagged");
    return { expense, outcome, flagId: outcome.flagIds[0] };
  }

  const expenseTotal = async (org: string, id: string) =>
    (
      await dbHolder.current
        .select({ total: expenses.total })
        .from(expenses)
        .where(and(eq(expenses.id, id), eq(expenses.orgId, org)))
    )[0].total;

  it("a later source with a different total raises amount_mismatch and leaves the amounts", async () => {
    const { expense, flagId } = await mismatch(orgId, "F1");

    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(flag.expenseId).toBe(expense.id);
    expect(await expenseTotal(orgId, expense.id)).toBe("124.00");
  });

  it("use_source applies the source total, links the row and resolves", async () => {
    const { expense, outcome, flagId } = await mismatch(orgId, "F2");

    const result = await resolveWithShownAmounts(
      dbHolder.current,
      orgId,
      flagId,
      fillOf("150.00", "0.00"),
    );

    expect(result).toEqual({ kind: "resolved" });
    expect(await expenseTotal(orgId, expense.id)).toBe("150.00");
    const items = await dbHolder.current
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, expense.id));
    expect(items[0].lineTotal).toBe("150.00");
    const [scaled] = await dbHolder.current
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, expense.id), eq(expenses.orgId, orgId)));
    expect(Number(scaled.subtotal) + Number(scaled.taxAmount)).toBeCloseTo(150);
    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, outcome.inboundDocumentId));
    expect(doc.matchedExpenseId).toBe(expense.id);
    expect(doc.linkMethod).toBe("manual");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
  });

  it("keep resolves leaving the amounts; a mismatch card with an expense has no mark as done", async () => {
    const kept = await mismatch(orgId, "F3");
    const dismissed = await mismatch(orgId, "F4");

    expect(await resolveFlag(orgId, kept.flagId, "keep")).toEqual({
      kind: "resolved",
    });
    expect(await resolveFlag(orgId, dismissed.flagId, "dismiss")).toEqual({
      kind: "unsupported",
    });

    expect(await expenseTotal(orgId, kept.expense.id)).toBe("124.00");
    expect(await expenseTotal(orgId, dismissed.expense.id)).toBe("124.00");
  });

  it("resolving another org's flag changes nothing", async () => {
    const { expense, flagId } = await mismatch(orgId, "F5");

    const result = await resolveFlag(otherOrgId, flagId, "use_source");

    expect(result).toEqual({ kind: "not_found" });
    expect(await expenseTotal(orgId, expense.id)).toBe("124.00");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("confirmNoVat stores one resolved vat_zero_confirmed flag, even when called twice", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      taxRate: "0.00",
    });

    expect(await confirmNoVat(orgId, expense.id)).toEqual({
      kind: "confirmed",
    });
    expect(await confirmNoVat(orgId, expense.id)).toEqual({
      kind: "confirmed",
    });

    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.expenseId, expense.id),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
        ),
      );
    expect(flags).toHaveLength(1);
    expect(flags[0].status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
  });

  it("confirmNoVat refuses another org's expense", async () => {
    const expense = await seedExpense(dbHolder.current, orgId);

    expect(await confirmNoVat(otherOrgId, expense.id)).toEqual({
      kind: "not_found",
    });
  });

  it("confirmNoVat adds one flag when called in parallel", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      taxRate: "0.00",
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => confirmNoVat(orgId, expense.id)),
    );

    expect(results.every((r) => r.kind === "confirmed")).toBe(true);
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.expenseId, expense.id));
    expect(flags).toHaveLength(1);
  });

  it("confirmNoVat refuses an expense that has VAT and adds no flag", async () => {
    const expense = await seedExpense(dbHolder.current, orgId);

    expect(await confirmNoVat(orgId, expense.id)).toEqual({
      kind: "unsupported",
    });
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.expenseId, expense.id));
    expect(flags).toHaveLength(0);
  });

  it("use_source is unsupported when the source currency differs", async () => {
    const { expense, flagId } = await mismatch(orgId, "F6", "USD");

    expect(
      await resolveWithShownAmounts(dbHolder.current, orgId, flagId),
    ).toEqual({
      kind: "unsupported",
    });
    expect(await expenseTotal(orgId, expense.id)).toBe("124.00");
  });

  it("keep links the source row to the expense, method entered", async () => {
    const { outcome, flagId } = await mismatch(orgId, "F7");

    await resolveFlag(orgId, flagId, "keep");

    const [doc] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, outcome.inboundDocumentId));
    expect(doc.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(doc.linkMethod).toBe("entered");
  });

  it("an unknown action is unsupported and changes nothing", async () => {
    const m = await mismatch(orgId, "FU1");

    for (const action of ["delete", "", "USE_SOURCE", undefined, null]) {
      expect(
        await resolveFlag(orgId, m.flagId, action as unknown as "keep"),
      ).toEqual({ kind: "unsupported" });
    }

    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, m.flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("a malformed id is not_found, never a database error", async () => {
    for (const id of ["not-a-uuid", "", "1; drop table x", "0".repeat(40)]) {
      expect(await resolveFlag(orgId, id, "keep")).toEqual({
        kind: "not_found",
      });
      expect(await confirmNoVat(orgId, id)).toEqual({ kind: "not_found" });
    }
  });

  it("resolving twice or resolving a dismissed flag changes nothing", async () => {
    const dismissed = await mismatch(orgId, "F8");
    await resolveFlag(orgId, dismissed.flagId, "keep");
    const twice = await mismatch(orgId, "F9");
    await resolveFlag(orgId, twice.flagId, "keep");

    expect(await resolveFlag(orgId, dismissed.flagId, "use_source")).toEqual({
      kind: "not_found",
    });
    expect(await resolveFlag(orgId, twice.flagId, "use_source")).toEqual({
      kind: "not_found",
    });

    expect(await expenseTotal(orgId, dismissed.expense.id)).toBe("124.00");
    expect(await expenseTotal(orgId, twice.expense.id)).toBe("124.00");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, dismissed.flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
  });

  it("use_source leaves items summing exactly to the new total and VAT", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "NR1",
      contactVatNumber: "123456789",
      total: "99.99",
      subtotal: "80.64",
      taxAmount: "19.35",
    });
    await dbHolder.current
      .delete(expenseItems)
      .where(eq(expenseItems.expenseId, expense.id));
    await dbHolder.current.insert(expenseItems).values(
      [1, 2, 3].map((n) => ({
        expenseId: expense.id,
        sortOrder: n,
        name: `Line ${n}`,
        unitPrice: "26.88",
        taxRate: "24.00",
        taxAmount: "6.45",
        lineTotal: "33.33",
      })),
    );
    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({
        externalRef: "ROUND-1",
        documentNumber: "NR1",
        amount: "100.00",
      }),
    );
    if (outcome.kind !== "flagged") throw new Error("expected flagged");

    await resolveWithShownAmounts(
      dbHolder.current,
      orgId,
      outcome.flagIds[0],
      fillOf("100.00", "19.35"),
    );

    const items = await dbHolder.current
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, expense.id));
    const cents = (v: string) => Math.round(Number(v) * 100);
    const [saved] = await dbHolder.current
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, expense.id), eq(expenses.orgId, orgId)));
    expect(saved.total).toBe("100.00");
    expect(items.reduce((sum, i) => sum + cents(i.lineTotal), 0)).toBe(10000);
    expect(items.reduce((sum, i) => sum + cents(i.taxAmount), 0)).toBe(
      cents(saved.taxAmount),
    );
    expect(cents(saved.subtotal) + cents(saved.taxAmount)).toBe(10000);
  });

  it("use_source is unsupported on a possible_duplicate flag and changes nothing", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      supplierInvoiceNumber: "D-1",
      contactVatNumber: "314159265",
    });
    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({
        externalRef: "DUP-USE",
        counterpartyTaxId: undefined,
        documentNumber: "D-1",
        amount: "124.00",
      }),
    );
    if (outcome.kind !== "flagged") throw new Error("expected flagged");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, outcome.flagIds[0]));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);

    const result = await resolveWithShownAmounts(
      dbHolder.current,
      orgId,
      flag.id,
    );

    expect(result).toEqual({ kind: "unsupported" });
    const [after] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(after.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(await expenseTotal(orgId, expense.id)).toBe("124.00");
  });

  it("createFlag returns the existing flag for the same source row and kind, open or dismissed", async () => {
    const { expense, outcome, flagId } = await mismatch(orgId, "F10");
    const doc = { id: outcome.inboundDocumentId, amount: "150.00" };
    const target = { type: "expense" as const, id: expense.id };

    expect(
      await createFlag(
        dbHolder.current,
        orgId,
        DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        target,
        doc,
      ),
    ).toBe(flagId);

    await resolveFlag(orgId, flagId, "dismiss");

    expect(
      await createFlag(
        dbHolder.current,
        orgId,
        DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        target,
        doc,
      ),
    ).toBe(flagId);

    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, outcome.inboundDocumentId));
    expect(flags).toHaveLength(1);
  });
});
