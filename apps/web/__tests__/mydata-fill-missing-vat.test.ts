import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseAttachments,
  expenseItems,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
} from "@opentab/db/schema";
import {
  resolveWithShownAmounts,
  seedExpense,
  seedOrg,
} from "./helpers/documents-fixtures";
import { invoice } from "./helpers/mydata-sync-fixtures";

const { dbHolder, files } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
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
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(
    async (orgId: string, sha256: string, buffer: Buffer, name: string) => {
      const key = `${orgId}/sources/${sha256}.${name.split(".").pop()}`;
      files.set(key, buffer);
      return key;
    },
  ),
  getFile: vi.fn(async (key: string) => files.get(key)),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  completeSourceRecord,
  createExpenseFromSourceRecord,
  resolveFlag,
  stageSourceFile,
  type ReadRecord,
} from "@/lib/documents";
import type { Tx } from "@/lib/documents/link";
import type { InboundDocument } from "@opentab/db/schema";
import { claimAndFillInOwnTx } from "./helpers/claim-and-fill-in-own-tx";
import { getInputVat } from "@/lib/reports/queries";

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { emptyCounts } = await import(`${base}/counts`);
const { fillMissingVat } = await import(`${base}/fill-vat`);

// A bill reaches the books twice: by mail (one 0% line) and from the tax
// office (the real VAT lines). Whichever comes first, the expense ends up with
// the tax office lines and the VAT report counts its VAT.

const buffer = Buffer.from("%PDF-1.7 the supplier bill");
const sha = createHash("sha256").update(buffer).digest("hex");
const read: ReadRecord = {
  kind: "invoice",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-03-10",
  documentNumber: "A 0001",
  counterpartyName: "Supplier SA",
  counterpartyTaxId: "123456789",
};
const taxOffice = () =>
  invoice("400000000000001", {
    series: "A",
    aa: "0001",
    date: "2026-03-10",
    lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
  });

describe("filling in the VAT of an expense that a mail made", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;
  let slug = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  const ctx = (orgId: string) => ({
    orgId,
    direction: "received" as const,
    startDate: "2026-01-01",
    dryRun: false,
    counts: emptyCounts(),
  });

  async function mail(orgId: string, record: ReadRecord = read) {
    const staged = await stageSourceFile(orgId, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-${orgId}#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    await completeSourceRecord(orgId, staged.inboundDocumentId, record);
    return staged.inboundDocumentId;
  }

  async function expense(orgId: string) {
    const rows = await db()
      .select()
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(rows).toHaveLength(1);
    const items = await db()
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, rows[0].id));
    return { expense: rows[0], items };
  }

  const vatOf = async (orgId: string) =>
    (
      await getInputVat(
        orgId,
        new Date("2026-01-01T00:00:00Z"),
        new Date("2026-12-31T00:00:00Z"),
      )
    )
      .map((r) => [r.rate, r.taxableBase, r.vatAmount])
      .sort();

  it("mail first: the tax office record gives the expense its VAT, and the report equals tax office first", async () => {
    const mailFirst = await seedOrg(db(), `fill-${++slug}`);
    await mail(mailFirst);
    await dispatchInvoice(ctx(mailFirst), taxOffice());
    const taxFirst = await seedOrg(db(), `fill-${++slug}`);
    await dispatchInvoice(ctx(taxFirst), taxOffice());
    await mail(taxFirst);

    const { expense: e, items } = await expense(mailFirst);
    expect(e.total).toBe("124.00");
    expect(e.subtotal).toBe("100.00");
    expect(e.taxAmount).toBe("24.00");
    expect(e.usesInclusiveTax).toBe(false);
    expect(items.map((i) => [i.taxRate, i.taxAmount])).toEqual([
      ["24.00", "24.00"],
    ]);
    const attachments = await db()
      .select()
      .from(expenseAttachments)
      .where(eq(expenseAttachments.expenseId, e.id));
    expect(attachments).toHaveLength(1);

    const vat = await vatOf(mailFirst);
    expect(vat).toEqual(await vatOf(taxFirst));
    expect(vat.some(([rate, , amount]) => rate === 24 && amount === 24)).toBe(
      true,
    );
  });

  it("changes nothing for an expense that was edited, marked no VAT, or already has VAT", async () => {
    for (const touch of ["edited", "no_vat", "has_vat"] as const) {
      const orgId = await seedOrg(db(), `fill-${++slug}`);
      await mail(orgId);
      const { expense: before } = await expense(orgId);
      if (touch === "edited") {
        await db()
          .update(expenses)
          .set({ updatedAt: new Date(Date.now() + 5000) })
          .where(eq(expenses.id, before.id));
      } else if (touch === "no_vat") {
        await db().insert(documentFlags).values({
          orgId,
          kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
          expenseId: before.id,
          status: DOCUMENT_FLAG_STATUS.RESOLVED,
        });
      } else {
        await db()
          .update(expenseItems)
          .set({ taxRate: "13.00", taxAmount: "14.27" })
          .where(eq(expenseItems.expenseId, before.id));
      }
      await dispatchInvoice(ctx(orgId), taxOffice());
      const { expense: after, items } = await expense(orgId);
      expect(after.taxAmount).toBe(before.taxAmount);
      expect(after.total).toBe("124.00");
      expect(items).toHaveLength(1);
      expect(items[0].taxRate).toBe(touch === "has_vat" ? "13.00" : "0.00");
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.matchedExpenseId, before.id));
      expect(row).toBeDefined();
    }
  });

  it("a different total or currency is left alone", async () => {
    const orgId = await seedOrg(db(), `fill-${++slug}`);
    await mail(orgId, { ...read, amount: "130.00" });
    await dispatchInvoice(ctx(orgId), taxOffice());
    const { items } = await expense(orgId);
    expect(items.map((i) => i.taxRate)).toEqual(["0.00"]);
  });

  it("a flag's it-is-a-duplicate on a tax office record fills the VAT in, once", async () => {
    const orgId = await seedOrg(db(), `fill-${++slug}`);
    // No supplier VAT number on the mail: the tax office record is flagged,
    // not linked.
    await mail(orgId, { ...read, counterpartyTaxId: null });
    await dispatchInvoice(ctx(orgId), taxOffice());
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);

    const first = await resolveFlag(
      orgId,
      flag.id,
      "duplicate",
      fillMissingVat,
    );
    const second = await resolveFlag(
      orgId,
      flag.id,
      "duplicate",
      fillMissingVat,
    );
    expect(first).toEqual({ kind: "dismissed" });
    expect(second).toEqual({ kind: "not_found" });
    const { expense: e, items } = await expense(orgId);
    expect(e.total).toBe("124.00");
    expect(items.map((i) => [i.taxRate, i.taxAmount])).toEqual([
      ["24.00", "24.00"],
    ]);
  });

  it("Use myDATA values on an amount flag replaces the lines, also over a VAT already entered", async () => {
    for (const hasVat of [false, true]) {
      const orgId = await seedOrg(db(), `fill-${++slug}`);
      await mail(orgId, { ...read, amount: "130.00" });
      if (hasVat) {
        const { expense: e } = await expense(orgId);
        await db()
          .update(expenseItems)
          .set({ taxRate: "13.00", taxAmount: "14.96" })
          .where(eq(expenseItems.expenseId, e.id));
      }
      await dispatchInvoice(ctx(orgId), taxOffice());
      const [flag] = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId));
      expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);

      const out = await resolveWithShownAmounts(
        db(),
        orgId,
        flag.id,
        fillMissingVat,
      );
      const { expense: e, items } = await expense(orgId);
      // The user confirmed the record, so its 24% lines replace the entered 13%.
      expect(out).toEqual({ kind: "resolved" });
      expect(e.total).toBe("124.00");
      expect(e.taxAmount).toBe("24.00");
      expect(items.map((i) => [i.taxRate, i.taxAmount])).toEqual([
        ["24.00", "24.00"],
      ]);
    }
  });

  // Edits an expense (sets updated_at) so the fill must leave it alone.
  const edit = (id: string) =>
    db()
      .update(expenses)
      .set({ updatedAt: new Date(Date.now() + 5000) })
      .where(eq(expenses.id, id));
  const flagsOf = (orgId: string) =>
    db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
  const taxOfficeRow = async (orgId: string) => {
    const rows = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    return rows.find((r) => r.source === "mydata_received")!;
  };

  it("an edited 0% expense is flagged with the VAT difference, not linked with no VAT", async () => {
    const orgId = await seedOrg(db(), `fill-${++slug}`);
    await mail(orgId);
    await edit((await expense(orgId)).expense.id);
    await dispatchInvoice(ctx(orgId), taxOffice());

    const { expense: e } = await expense(orgId);
    expect(e.taxAmount).toBe("0.00");
    expect((await taxOfficeRow(orgId)).matchedExpenseId).toBeNull();
    const [flag] = await flagsOf(orgId);
    expect(flag).toMatchObject({ kind: "amount_mismatch", expenseId: e.id });
    expect(flag.detailJson).toMatchObject({
      documentVat: "24.00",
      canonicalVat: "0.00",
    });
  });

  it("Create expense on a record that matches an untouched 0% expense fills its VAT", async () => {
    const orgId = await seedOrg(db(), `fill-${++slug}`);
    await mail(orgId);
    const { expense: mine } = await expense(orgId);
    await edit(mine.id);
    await dispatchInvoice(ctx(orgId), taxOffice());
    const [flag] = await flagsOf(orgId);
    // The edit is undone: the expense is untouched again.
    await db()
      .update(expenses)
      .set({ updatedAt: mine.createdAt })
      .where(eq(expenses.id, mine.id));

    // The card is settled by hand: a number match is no longer a reason to
    // link when a person answers "Not a duplicate", so this call has no card.
    await db()
      .update(documentFlags)
      .set({ status: DOCUMENT_FLAG_STATUS.DISMISSED })
      .where(eq(documentFlags.id, flag.id));
    const row = await taxOfficeRow(orgId);
    const result = await createExpenseFromSourceRecord(orgId, row.id, {
      afterLink: fillMissingVat,
    });
    expect(result).toEqual({ kind: "exists", expenseId: mine.id });
    const { expense: after, items } = await expense(orgId);
    expect(after.taxAmount).toBe("24.00");
    expect(items.map((i) => i.taxRate)).toEqual(["24.00"]);
  });

  it("a link whose fill leaves the VAT different is undone and its flag stays open (claimAndFill)", async () => {
    const orgId = await seedOrg(db(), `fill-${++slug}`);
    await mail(orgId);
    const { expense: mine } = await expense(orgId);
    await edit(mine.id);
    await dispatchInvoice(ctx(orgId), taxOffice());
    const [flag] = await flagsOf(orgId);
    const row = await taxOfficeRow(orgId);

    const result = await claimAndFillInOwnTx(
      orgId,
      row,
      mine.id,
      INBOUND_DOCUMENT_LINK_METHOD.VAT_NUMBER_AMOUNT,
      { closeFlagId: flag.id, afterLink: fillMissingVat },
    );
    expect(result).toBe("amount_differs");
    expect((await taxOfficeRow(orgId)).matchedExpenseId).toBeNull();
    expect((await expense(orgId)).expense.taxAmount).toBe("0.00");
    const flags = await flagsOf(orgId);
    expect(flags).toHaveLength(1);
    expect(flags[0].status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  describe("a credit note", () => {
    const credit = () =>
      invoice("400000000000077", {
        type: "5.1",
        series: "A",
        aa: "0077",
        date: "2026-03-10",
        lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
      });

    /** The stored credit note row, and a negative expense with no VAT. */
    async function seedCredit(edited: boolean) {
      const orgId = await seedOrg(db(), `fill-${++slug}`);
      await dispatchInvoice(ctx(orgId), credit());
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.orgId, orgId));
      const mine = await seedExpense(db(), orgId, {
        supplierInvoiceNumber: "OWN-CN",
        total: "-124.00",
        subtotal: "-124.00",
        taxAmount: "0.00",
        ...(edited ? { updatedAt: new Date(Date.now() + 5000) } : {}),
      });
      await db()
        .update(expenseItems)
        .set({ taxRate: "0.00", taxAmount: "0.00" })
        .where(eq(expenseItems.expenseId, mine.id));
      return { orgId, row, mine };
    }

    const fillIn = (row: InboundDocument, expenseId: string) =>
      db().transaction((tx) =>
        fillMissingVat(tx as unknown as Tx, row, expenseId),
      );

    it("an untouched credit note expense gets the record's VAT, negative", async () => {
      const { row, mine } = await seedCredit(false);
      await fillIn(row, mine.id);
      const [after] = await db()
        .select()
        .from(expenses)
        .where(eq(expenses.id, mine.id));
      expect([after.total, after.subtotal, after.taxAmount]).toEqual([
        "-124.00",
        "-100.00",
        "-24.00",
      ]);
      const items = await db()
        .select()
        .from(expenseItems)
        .where(eq(expenseItems.expenseId, mine.id));
      expect(items.map((i) => [i.taxRate, i.taxAmount])).toEqual([
        ["24.00", "-24.00"],
      ]);
    });

    it.each([
      ["keep", "amount_mismatch", "resolved"],
      ["duplicate", "possible_duplicate", "dismissed"],
    ] as const)(
      "%s on a credit note card fills the missing VAT, once the expense is untouched",
      async (action, kind, outcome) => {
        for (const edited of [false, true]) {
          const { orgId, row, mine } = await seedCredit(edited);
          await db()
            .update(inboundDocuments)
            .set({ status: 1, matchedExpenseId: null })
            .where(eq(inboundDocuments.id, row.id));
          // Drop the draft the record built, so only the user's expense is left.
          await db()
            .delete(expenses)
            .where(eq(expenses.id, row.matchedExpenseId!));
          const [flag] = await db()
            .insert(documentFlags)
            .values({
              orgId,
              kind,
              expenseId: mine.id,
              inboundDocumentId: row.id,
              detailJson: { reason: "values_differ" },
            })
            .returning();
          expect(
            await resolveFlag(orgId, flag.id, action, fillMissingVat),
          ).toEqual({ kind: outcome });
          const [after] = await db()
            .select()
            .from(expenses)
            .where(eq(expenses.id, mine.id));
          expect(after.taxAmount).toBe(edited ? "0.00" : "-24.00");
          expect(after.total).toBe("-124.00");
        }
      },
    );

    it("an edited credit note expense is left as it is", async () => {
      const { row, mine } = await seedCredit(true);
      await fillIn(row, mine.id);
      const [after] = await db()
        .select()
        .from(expenses)
        .where(eq(expenses.id, mine.id));
      expect(after.taxAmount).toBe("0.00");
    });
  });
});
