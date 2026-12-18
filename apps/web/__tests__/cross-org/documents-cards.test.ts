import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  saleRow,
  storedRow,
  seedCreditNote,
  seedExpense,
  seedFlag,
  seedInvoice,
  seedOrg,
} from "../helpers/documents-fixtures";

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

import { describeExceptions, listExceptions } from "@/lib/documents";
import { cardHref } from "@/app/(app)/documents/card-href";

describe("cards: cross-org isolation", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgAId = await seedOrg(ctx.db, "xorg-cards-a");
    orgBId = await seedOrg(ctx.db, "xorg-cards-b");
  });
  afterAll(async () => {
    await teardown();
  });

  it("CO-1 a flag of org A on a credit note of org B shows nothing of B", async () => {
    const db = dbHolder.current;
    const foreign = await seedCreditNote(db, orgBId, {
      creditNoteNumber: "SECRET-9",
      contactName: "Org B Client",
      total: "777.00",
    });
    const row = await saleRow(db, orgAId, { kind: "credit_note" });
    await seedFlag(db, orgAId, {
      inboundDocumentId: row.id,
      creditNoteId: foreign.id,
    });
    const views = await describeExceptions(
      orgAId,
      await listExceptions(orgAId),
    );
    const text = JSON.stringify(views);
    expect(text).not.toContain("SECRET-9");
    expect(text).not.toContain("Org B Client");
    expect(text).not.toContain("777.00");
  });

  it("CO-2b a candidate of org A's flag that belongs to org B prints nothing of B", async () => {
    const db = dbHolder.current;
    const foreign = await seedExpense(db, orgBId, {
      supplierInvoiceNumber: "SECRET-7",
      contactName: "Org B Supplier",
      total: "888.00",
    });
    const row = await storedRow(db, orgAId);
    await seedFlag(db, orgAId, {
      kind: "possible_duplicate",
      inboundDocumentId: row.id,
      detailJson: {
        documentAmount: "124.00",
        reason: "several",
        candidates: [{ type: "expense", id: foreign.id, differences: [] }],
      },
    });
    const views = await describeExceptions(
      orgAId,
      await listExceptions(orgAId),
    );
    expect(
      views.find((v) => v.flagKind === "possible_duplicate"),
    ).toMatchObject({ candidates: [] });
    const text = JSON.stringify(views);
    expect(text).not.toContain("SECRET-7");
    expect(text).not.toContain("Org B Supplier");
    expect(text).not.toContain("888.00");
  });

  it.each(["expense", "invoice", "credit_note"] as const)(
    "CO-2 a flag of org A that names a %s of org B has no target and no link",
    async (type) => {
      const db = dbHolder.current;
      const foreign = await {
        expense: () => seedExpense(db, orgBId),
        invoice: () => seedInvoice(db, orgBId),
        credit_note: () => seedCreditNote(db, orgBId),
      }[type]();
      const row = await saleRow(db, orgAId);
      await seedFlag(db, orgAId, {
        inboundDocumentId: row.id,
        ...{
          expense: { expenseId: foreign.id },
          invoice: { invoiceId: foreign.id },
          credit_note: { creditNoteId: foreign.id },
        }[type],
      });
      const views = await describeExceptions(
        orgAId,
        await listExceptions(orgAId),
      );
      const view = views.find((v) => v.inboundDocumentId === row.id)!;
      expect(view.target).toEqual({
        expenseId: null,
        invoiceId: null,
        creditNoteId: null,
      });
      expect(cardHref(view.target)).toBeNull();
    },
  );

  it.each(["expense", "invoice", "credit_note"] as const)(
    "CO-3 a source row of org A matched to a %s of org B gives its card no target",
    async (type) => {
      const db = dbHolder.current;
      const foreign = await {
        expense: () => seedExpense(db, orgBId),
        invoice: () => seedInvoice(db, orgBId, { invoiceNumber: "CO3-I" }),
        credit_note: () =>
          seedCreditNote(db, orgBId, { creditNoteNumber: "CO3-C" }),
      }[type]();
      const row = await saleRow(db, orgAId, {
        status: 2,
        ...{
          expense: { matchedExpenseId: foreign.id },
          invoice: { matchedInvoiceId: foreign.id },
          credit_note: { matchedCreditNoteId: foreign.id },
        }[type],
      });
      await seedFlag(db, orgAId, {
        kind: "cancelled_in_source",
        inboundDocumentId: row.id,
      });
      const views = await describeExceptions(
        orgAId,
        await listExceptions(orgAId),
      );
      const view = views.find((v) => v.inboundDocumentId === row.id)!;
      expect(cardHref(view.target)).toBeNull();
    },
  );

  it("CO-3 a suggested_match card of org A whose older expense belongs to org B shows nothing of B", async () => {
    const db = dbHolder.current;
    const foreign = await seedExpense(db, orgBId, {
      supplierInvoiceNumber: "SECRET-5",
      contactName: "Org B Supplier",
      total: "555.00",
    });
    const own = await seedExpense(db, orgAId, {
      supplierInvoiceNumber: "OWN-1",
    });
    const row = await storedRow(db, orgAId);
    await seedFlag(db, orgAId, {
      kind: "suggested_match",
      expenseId: own.id,
      relatedExpenseId: foreign.id,
      inboundDocumentId: row.id,
      detailJson: { documentAmount: "124.00", reason: "suggested" },
    });
    const views = await describeExceptions(
      orgAId,
      await listExceptions(orgAId),
    );
    const view = views.find((v) => v.flagKind === "suggested_match");
    expect(view).toMatchObject({ related: null, relatedExpenseId: null });
    const text = JSON.stringify(views);
    expect(text).not.toContain("SECRET-5");
    expect(text).not.toContain("Org B Supplier");
    expect(text).not.toContain("555.00");
    expect(text).not.toContain(foreign.id);
  });
});
