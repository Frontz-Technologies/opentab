import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  saleRow,
  storedRow,
  seedCreditNote,
  seedExpense,
  seedFlag,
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

  it("CO-1 the database refuses a flag or source row of org A that names a document of org B", async () => {
    const db = dbHolder.current;
    const foreign = await seedCreditNote(db, orgBId, { number: "SECRET-9" });
    const row = await saleRow(db, orgAId, { kind: "credit_note" });
    await expect(
      seedFlag(db, orgAId, {
        inboundDocumentId: row.id,
        documentId: foreign.id,
      }),
    ).rejects.toThrow();
    await expect(
      saleRow(db, orgAId, { status: 2, documentId: foreign.id }),
    ).rejects.toThrow();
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

  it("CO-2 a flag of org A that names an expense of org B has no target and no link", async () => {
    const db = dbHolder.current;
    const foreign = await seedExpense(db, orgBId);
    const row = await saleRow(db, orgAId);
    await seedFlag(db, orgAId, {
      inboundDocumentId: row.id,
      expenseId: foreign.id,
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
  });

  it("CO-3 a source row of org A matched to an expense of org B gives its card no target", async () => {
    const db = dbHolder.current;
    const foreign = await seedExpense(db, orgBId);
    const row = await saleRow(db, orgAId, {
      status: 2,
      matchedExpenseId: foreign.id,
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
  });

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
    expect(view).toMatchObject({ related: null });
    const text = JSON.stringify(views);
    expect(text).not.toContain("SECRET-5");
    expect(text).not.toContain("Org B Supplier");
    expect(text).not.toContain("555.00");
  });
});
