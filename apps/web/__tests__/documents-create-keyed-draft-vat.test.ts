import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  expenseAttachments,
  expenseItems,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";

/**
 * A keyed draft left behind by an older, two-step try is adopted only when
 * its total, currency and booked VAT agree with the record. On a VAT
 * disagreement the claim rolls back, an `amount_mismatch` flag is raised on
 * the draft, and no second expense is made.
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

import { createExpenseFromSourceRecord, draftKeyFor } from "@/lib/documents";
import { linkAndFill } from "@/lib/documents/claim";
import { normalizeDocumentNumber } from "@/lib/documents/normalize-number";

const provider = "../lib/country/providers/gr/integrations/mydata/inbound";
const { fillMissingVat } = await import(`${provider}/fill-vat`);

describe("create expense from a document: the keyed draft's VAT disagrees", () => {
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
        externalRef: `KEYED-VAT-${counter}`,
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

  it("flags a keyed draft whose VAT disagrees and leaves it untouched", async () => {
    const org = await seedOrg(dbHolder.current, "keyed-vat-one");
    // An older two-step try left this draft under the row's key. Its number
    // matches no match rule, so the record goes on to the keyed-draft path.
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const draft = await seedExpense(dbHolder.current, org, {
      importIdempotencyKey: draftKeyFor(doc),
      currencyCode: "EUR",
      supplierInvoiceNumber: "ZZZ99",
    });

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
      expenseId: draft.id,
      inboundDocumentId: doc.id,
    });
    // The record shows both VATs, so the user can decide.
    expect(flag.detailJson).toMatchObject({
      documentVat: "30.00",
      canonicalVat: "24.00",
    });

    // The claim rolled back: the row is still unmatched and unlinked.
    const [after] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, doc.id));
    expect(after.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(after.matchedExpenseId).toBeNull();

    // The draft was not touched, and no second expense exists.
    const [kept] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, draft.id));
    expect(kept.total).toBe("124.00");
    expect(kept.taxAmount).toBe("24.00");
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, org));
    expect(rows).toHaveLength(1);
  });

  it.each([false, true])(
    "reuses and fills only an untouched keyed draft (edited: %s)",
    async (edited) => {
      const org = await seedOrg(dbHolder.current, `keyed-fill-${edited}`);
      const doc = await seedDoc(
        {
          bookedVat: "24.00",
          rawPayloadJson: invoice("400000000000001", {
            lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
          }),
        },
        org,
      );
      const draft = await seedExpense(dbHolder.current, org, {
        importIdempotencyKey: draftKeyFor(doc),
        supplierInvoiceNumber: "ZZZ99",
        currencyCode: "EUR",
        subtotal: "124.00",
        taxAmount: "0.00",
        taxRate: "0.00",
      });
      await dbHolder.current
        .update(expenseItems)
        .set({ unitPrice: "124.00", taxAmount: "0.00" })
        .where(eq(expenseItems.expenseId, draft.id));
      if (edited) {
        await dbHolder.current
          .update(expenses)
          .set({ updatedAt: new Date(draft.createdAt.getTime() + 1000) })
          .where(eq(expenses.id, draft.id));
      }

      const result = await createExpenseFromSourceRecord(org, doc.id, {
        afterLink: fillMissingVat,
      });

      expect(result).toEqual(
        edited
          ? { kind: "unsupported", reason: "amount_mismatch" }
          : { kind: "created", expenseId: draft.id },
      );
      const rows = await dbHolder.current
        .select()
        .from(expenses)
        .where(eq(expenses.orgId, org));
      expect(rows).toMatchObject([
        { id: draft.id, total: "124.00", taxAmount: edited ? "0.00" : "24.00" },
      ]);
      const [after] = await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, doc.id));
      expect(after.matchedExpenseId).toBe(edited ? null : draft.id);
      const flags = await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, org));
      expect(flags).toHaveLength(edited ? 1 : 0);
    },
  );

  it.each([{ total: "150.00" }, { currencyCode: "USD" }])(
    "does not link or attach when the matched expense changes: %j",
    async (edit) => {
      const org = await seedOrg(
        dbHolder.current,
        `link-drift-${Object.keys(edit)[0]}`,
      );
      const doc = await seedDoc(
        {
          bookedVat: "24.00",
          filePath: "fixtures/receipt.pdf",
          fileName: "receipt.pdf",
          mimeType: "application/pdf",
          contentSha256: "a".repeat(64),
        },
        org,
      );
      const expense = await seedExpense(dbHolder.current, org, {
        currencyCode: "EUR",
      });
      await dbHolder.current
        .update(expenses)
        .set(edit)
        .where(eq(expenses.id, expense.id));

      expect(
        await linkAndFill(
          org,
          doc,
          expense.id,
          INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
        ),
      ).not.toBe("linked");
      const [after] = await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, doc.id));
      expect(after.matchedExpenseId).toBeNull();
      expect(
        await dbHolder.current
          .select()
          .from(expenseAttachments)
          .where(eq(expenseAttachments.expenseId, expense.id)),
      ).toHaveLength(0);
    },
  );

  it("closes the named possible_duplicate card when the keyed draft's VAT disagrees, leaving one open card", async () => {
    const org = await seedOrg(dbHolder.current, "keyed-vat-close");
    const doc = await seedDoc({ bookedVat: "30.00" }, org);
    const draft = await seedExpense(dbHolder.current, org, {
      importIdempotencyKey: draftKeyFor(doc),
      currencyCode: "EUR",
      supplierInvoiceNumber: "ZZZ99",
    });
    const [named] = await dbHolder.current
      .insert(documentFlags)
      .values({
        orgId: org,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        inboundDocumentId: doc.id,
        expenseId: draft.id,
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
    expect(open[0]).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      expenseId: draft.id,
    });
    expect(flags.find((f) => f.id === named.id)?.status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, org));
    expect(rows).toHaveLength(1);
  });
});
