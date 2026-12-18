import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  documentFlags,
  expenses,
  invoices,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import {
  fillOf,
  seedExpense,
  seedOrg,
  resolveWithShownAmounts,
} from "./helpers/documents-fixtures";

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
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  amountsChanged,
  createExpenseFromSourceRecord,
  describeExceptions,
  describeGroups,
  groupExceptions,
  ignoreSourceRecord,
  isAmountLocked,
  listDocuments,
  listExceptions,
  resolveFlag,
} from "@/lib/documents";

describe("documents: create expense and ignore from a source record", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "src-act-a");
    otherOrgId = await seedOrg(ctx.db, "src-act-b");
  });
  afterAll(async () => teardown());

  async function seedRecord(
    overrides: Partial<typeof inboundDocuments.$inferInsert> = {},
    forOrg = orgId,
  ) {
    counter += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: forOrg,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        externalRef: `SRC-${counter}`,
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: `N-${counter}`,
        counterpartyName: "Supplier SA",
        ...overrides,
      })
      .returning();
    return row;
  }

  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];
  const expenseCount = async (forOrg = orgId) =>
    (
      await dbHolder.current
        .select()
        .from(expenses)
        .where(eq(expenses.orgId, forOrg))
    ).length;

  it("drafts an expense from a received invoice and links the record", async () => {
    const doc = await seedRecord();
    const before = await expenseCount();
    const result = await createExpenseFromSourceRecord(orgId, doc.id);
    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    expect(await expenseCount()).toBe(before + 1);
    const row = await rowOf(doc.id);
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(row.matchedExpenseId).toBe(result.expenseId);
    const [expense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, result.expenseId));
    expect(expense.source).toBe("mydata");
    expect(expense.total).toBe("124.00");
  });

  it("creates one expense for a double click and for two tabs", async () => {
    const doc = await seedRecord();
    const before = await expenseCount();
    const results = await Promise.all([
      createExpenseFromSourceRecord(orgId, doc.id),
      createExpenseFromSourceRecord(orgId, doc.id),
      createExpenseFromSourceRecord(orgId, doc.id),
    ]);
    expect(results.filter((r) => r.kind === "created")).toHaveLength(1);
    expect(results.filter((r) => r.kind === "not_found")).toHaveLength(2);
    expect(await expenseCount()).toBe(before + 1);
    expect((await createExpenseFromSourceRecord(orgId, doc.id)).kind).toBe(
      "not_found",
    );
    expect(await expenseCount()).toBe(before + 1);
  });

  it("refuses a credit note, an issued record and an unsupported currency", async () => {
    const before = await expenseCount();
    const credit = await seedRecord({ kind: "credit_note" });
    const issued = await seedRecord({
      source: "mydata_transmitted",
      direction: "sale",
    });
    const exotic = await seedRecord({ currency: "XYZ" });
    expect(await createExpenseFromSourceRecord(orgId, credit.id)).toEqual({
      kind: "unsupported",
      reason: "credit_note",
    });
    expect(await createExpenseFromSourceRecord(orgId, issued.id)).toEqual({
      kind: "unsupported",
      reason: "issued",
    });
    expect(await createExpenseFromSourceRecord(orgId, exotic.id)).toEqual({
      kind: "unsupported",
      reason: "currency",
    });
    expect(await expenseCount()).toBe(before);
    expect((await rowOf(credit.id)).status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });

  it("refuses a record with an open flag", async () => {
    const target = await seedExpense(dbHolder.current, orgId);
    const doc = await seedRecord();
    await dbHolder.current.insert(documentFlags).values({
      orgId,
      kind: "amount_mismatch",
      expenseId: target.id,
      inboundDocumentId: doc.id,
      detailJson: { reason: "values_differ" },
    });
    expect(await createExpenseFromSourceRecord(orgId, doc.id)).toEqual({
      kind: "unsupported",
      reason: "flagged",
    });
    expect(await ignoreSourceRecord(orgId, doc.id)).toBe("not_found");
  });

  it("never touches another org's record, or a malformed id", async () => {
    const theirs = await seedRecord({}, otherOrgId);
    expect((await createExpenseFromSourceRecord(orgId, theirs.id)).kind).toBe(
      "not_found",
    );
    expect(await ignoreSourceRecord(orgId, theirs.id)).toBe("not_found");
    expect((await createExpenseFromSourceRecord(orgId, "nope")).kind).toBe(
      "not_found",
    );
    expect(await ignoreSourceRecord(orgId, "nope")).toBe("not_found");
    expect((await rowOf(theirs.id)).status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });

  it("ignores any unmatched record once, credit notes included", async () => {
    const credit = await seedRecord({ kind: "credit_note" });
    const issued = await seedRecord({
      source: "mydata_transmitted",
      direction: "sale",
    });
    expect(await ignoreSourceRecord(orgId, credit.id)).toBe("ignored");
    expect(await ignoreSourceRecord(orgId, credit.id)).toBe("not_found");
    expect(await ignoreSourceRecord(orgId, issued.id)).toBe("ignored");
    expect((await rowOf(credit.id)).status).toBe(
      INBOUND_DOCUMENT_STATUS.IGNORED,
    );
    const todo = await listExceptions(orgId);
    expect(todo.some((r) => r.inboundDocumentId === credit.id)).toBe(false);
  });

  it("copes with a record that has only a file name", async () => {
    const bare = await seedRecord({
      amount: null,
      issueDate: null,
      documentNumber: null,
      counterpartyName: null,
      currency: null,
      fileName: "scan.pdf",
    });
    const listed = (await listDocuments(orgId, { limit: 200 })).find(
      (r) => r.id === bare.id,
    );
    expect(listed).toMatchObject({
      date: null,
      amount: null,
      number: null,
      counterparty: null,
      fileName: "scan.pdf",
    });
    const [view] = await describeExceptions(
      orgId,
      (await listExceptions(orgId)).filter(
        (r) => r.inboundDocumentId === bare.id,
      ),
    );
    expect(view).toMatchObject({
      fileName: "scan.pdf",
      draftBlockedBy: "incomplete",
    });
    expect(await createExpenseFromSourceRecord(orgId, bare.id)).toEqual({
      kind: "unsupported",
      reason: "incomplete",
    });
    expect(await ignoreSourceRecord(orgId, bare.id)).toBe("ignored");
  });

  it("does not ignore a record that already became an expense", async () => {
    const doc = await seedRecord();
    await createExpenseFromSourceRecord(orgId, doc.id);
    expect(await ignoreSourceRecord(orgId, doc.id)).toBe("not_found");
    expect((await rowOf(doc.id)).status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
  });

  describe("not a duplicate", () => {
    async function seedDuplicateFlag(
      docOverrides: Partial<typeof inboundDocuments.$inferInsert> = {},
      kind = "possible_duplicate",
    ) {
      const target = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord(docOverrides);
      const [flag] = await dbHolder.current
        .insert(documentFlags)
        .values({
          orgId,
          kind,
          expenseId: target.id,
          inboundDocumentId: doc.id,
          detailJson: { reason: "number_missing" },
        })
        .returning();
      return { doc, flag };
    }

    it("drafts its own expense and closes the flag, once", async () => {
      const { doc, flag } = await seedDuplicateFlag();
      const before = await expenseCount();
      const first = await resolveFlag(orgId, flag.id, "not_duplicate");
      expect(first.kind).toBe("created");
      expect(await expenseCount()).toBe(before + 1);
      const [closed] = await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.id, flag.id));
      expect(closed.status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
      expect((await rowOf(doc.id)).status).toBe(
        INBOUND_DOCUMENT_STATUS.MATCHED,
      );
      expect(await resolveFlag(orgId, flag.id, "not_duplicate")).toEqual({
        kind: "not_found",
      });
      expect(await expenseCount()).toBe(before + 1);
    });

    it("keeps the flag open when the record cannot be drafted", async () => {
      const { flag } = await seedDuplicateFlag({ currency: "XYZ" });
      const before = await expenseCount();
      expect(await resolveFlag(orgId, flag.id, "not_duplicate")).toEqual({
        kind: "unsupported",
        reason: "currency",
      });
      const [still] = await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.id, flag.id));
      expect(still.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
      expect(await expenseCount()).toBe(before);
    });

    it("is unsupported on an amount mismatch and for another org", async () => {
      const { flag } = await seedDuplicateFlag({}, "amount_mismatch");
      expect((await resolveFlag(orgId, flag.id, "not_duplicate")).kind).toBe(
        "unsupported",
      );
      const dup = await seedDuplicateFlag();
      expect(
        await resolveFlag(otherOrgId, dup.flag.id, "not_duplicate"),
      ).toEqual({ kind: "not_found" });
    });
  });

  describe("two open flags on one source row", () => {
    async function seedTwoFlags(forOrg = orgId) {
      const target = await seedExpense(dbHolder.current, forOrg);
      const doc = await seedRecord({}, forOrg);
      const flags = await dbHolder.current
        .insert(documentFlags)
        .values(
          ["number_conflict", "cancelled_in_source"].map((kind) => ({
            orgId: forOrg,
            kind,
            expenseId: target.id,
            inboundDocumentId: doc.id,
            detailJson: { reason: "values_differ" },
          })),
        )
        .returning();
      return { doc, flags };
    }

    it("ignores the row only when its last flag is settled", async () => {
      const { doc, flags } = await seedTwoFlags();
      expect(await resolveFlag(orgId, flags[0].id, "dismiss")).toEqual({
        kind: "dismissed",
      });
      expect((await rowOf(doc.id)).status).toBe(
        INBOUND_DOCUMENT_STATUS.UNMATCHED,
      );
      expect(await resolveFlag(orgId, flags[1].id, "dismiss")).toEqual({
        kind: "dismissed",
      });
      expect((await rowOf(doc.id)).status).toBe(
        INBOUND_DOCUMENT_STATUS.IGNORED,
      );
    });

    it("leaves another org's row alone", async () => {
      const theirs = await seedTwoFlags(otherOrgId);
      await resolveFlag(orgId, theirs.flags[0].id, "dismiss");
      await resolveFlag(orgId, theirs.flags[1].id, "dismiss");
      expect((await rowOf(theirs.doc.id)).status).toBe(
        INBOUND_DOCUMENT_STATUS.UNMATCHED,
      );
      const open = await dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.inboundDocumentId, theirs.doc.id));
      expect(open.every((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN)).toBe(
        true,
      );
    });
  });

  describe("describeExceptions", () => {
    it("adds details and the reason a record cannot become an expense", async () => {
      const credit = await seedRecord({
        kind: "credit_note",
        documentNumber: "CN-9",
      });
      const rows = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.inboundDocumentId === credit.id,
        ),
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "unprocessed_source_record",
        number: "CN-9",
        amount: "-124.00",
        recordKind: "credit_note",
        draftBlockedBy: "credit_note",
      });
    });

    it("gives no details for a document of another org", async () => {
      const theirs = await seedRecord({}, otherOrgId);
      const [row] = await describeExceptions(orgId, [
        {
          kind: "unprocessed_source_record",
          expenseId: null,
          relatedExpenseId: null,
          invoiceId: null,
          creditNoteId: null,
          inboundDocumentId: theirs.id,
          flagId: null,
          flagKind: null,
          flagDetail: null,
          date: null,
        },
      ]);
      expect(row.number).toBeNull();
      expect(row.amount).toBeNull();
    });

    it("carries the flag kind and amounts of an open flag", async () => {
      const target = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord({ amount: "130.00" });
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "amount_mismatch",
        expenseId: target.id,
        inboundDocumentId: doc.id,
        detailJson: {
          reason: "values_differ",
          documentAmount: "130.00",
          canonicalAmount: "124.00",
        },
      });
      const flagRow = (await listExceptions(orgId)).find(
        (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
      );
      expect(flagRow?.flagKind).toBe("amount_mismatch");
      expect(flagRow?.flagDetail).toEqual({
        documentAmount: "130.00",
        canonicalAmount: "124.00",
        documentVat: null,
        canonicalVat: null,
        vatDiffers: false,
        reason: "values_differ",
      });
    });

    // The stored reason is what the card says, whatever the payload holds.
    it.each([
      "supplier_vat_charged",
      "base_differs",
      "totals_differ",
      "gross_differs",
      "extra_charges",
    ])(
      "says the stored review reason %s, with and without an expense",
      async (reviewReason) => {
        const target = await seedExpense(dbHolder.current, orgId);
        const withExpense = await seedRecord({
          source: "mydata_transmitted",
          reviewReason,
        });
        const withoutExpense = await seedRecord({
          source: "mydata_transmitted",
          reviewReason,
        });
        await dbHolder.current.insert(documentFlags).values([
          {
            orgId,
            kind: "source_review",
            expenseId: target.id,
            inboundDocumentId: withExpense.id,
            detailJson: { reason: "values_differ", documentAmount: "124.00" },
          },
          {
            orgId,
            kind: "source_review",
            inboundDocumentId: withoutExpense.id,
            detailJson: { reason: "values_differ", documentAmount: "124.00" },
          },
        ]);
        const rows = await describeExceptions(
          orgId,
          (await listExceptions(orgId)).filter(
            (r) =>
              r.kind === "open_flag" &&
              [withExpense.id, withoutExpense.id].includes(
                r.inboundDocumentId!,
              ),
          ),
        );
        const byDoc = new Map(rows.map((r) => [r.inboundDocumentId, r]));
        expect(byDoc.get(withExpense.id)).toMatchObject({
          expenseId: target.id,
          reviewReason,
          reason: reviewReason,
        });
        expect(byDoc.get(withoutExpense.id)).toMatchObject({
          expenseId: null,
          reviewReason,
          reason: reviewReason,
        });
      },
    );

    it("names the amounts reason for an ordinary flag with an expense", async () => {
      const target = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord();
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "amount_mismatch",
        expenseId: target.id,
        inboundDocumentId: doc.id,
        detailJson: {
          reason: "values_differ",
          documentAmount: "130.00",
          canonicalAmount: "124.00",
        },
      });
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
      );
      expect(row).toMatchObject({
        expenseId: target.id,
        reviewReason: null,
        reason: "amounts",
      });
    });

    it("never shows reverse-charge copy on an ordinary flag without an expense", async () => {
      const docs = [await seedRecord(), await seedRecord(), await seedRecord()];
      await dbHolder.current.insert(documentFlags).values([
        {
          orgId,
          kind: "amount_mismatch",
          inboundDocumentId: docs[0].id,
          detailJson: {
            reason: "values_differ",
            documentVat: "24.00",
            canonicalVat: "0.00",
          },
        },
        {
          orgId,
          kind: "number_conflict",
          inboundDocumentId: docs[1].id,
          detailJson: {
            reason: "values_differ",
            documentAmount: "130.00",
            canonicalAmount: "124.00",
          },
        },
        {
          orgId,
          kind: "amount_mismatch",
          inboundDocumentId: docs[2].id,
          detailJson: {
            reason: "values_differ",
            documentAmount: "130.00",
            canonicalAmount: null,
          },
        },
      ]);
      const rows = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) =>
            r.kind === "open_flag" &&
            docs.some((d) => d.id === r.inboundDocumentId),
        ),
      );
      const reasonOf = (docId: string) =>
        rows.find((r) => r.inboundDocumentId === docId)?.reason;
      expect(reasonOf(docs[0].id)).toBe("no_expense_vat");
      expect(reasonOf(docs[1].id)).toBe("no_expense_amount");
      expect(reasonOf(docs[2].id)).toBe("no_expense_amount");
    });

    it("prints both totals of a sale flag: an invoice is a canonical owner", async () => {
      const [contact] = await dbHolder.current
        .insert(contacts)
        .values({ orgId, displayName: "Local client" })
        .returning();
      const [sale] = await dbHolder.current
        .insert(invoices)
        .values({
          orgId,
          contactId: contact.id,
          contactName: "Local client",
          issueDate: "2026-03-10",
          invoiceNumber: "S-1",
          total: "124.00",
          taxAmount: "24.00",
        })
        .returning();
      const doc = await seedRecord({
        source: "mydata_transmitted",
        direction: "sale",
        amount: "130.00",
      });
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "number_conflict",
        invoiceId: sale.id,
        inboundDocumentId: doc.id,
        detailJson: {
          reason: "values_differ",
          documentAmount: "130.00",
          canonicalAmount: "124.00",
        },
      });
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
      );
      expect(row).toMatchObject({ invoiceId: sale.id, reason: "amounts" });
      expect(row.sourceChange).toBeNull();
    });

    it("offers Use source only where the server would accept it, and prints each currency", async () => {
      const eur = await seedExpense(dbHolder.current, orgId);
      const usdDoc = await seedRecord({ amount: "107.50", currency: "USD" });
      const eurDoc = await seedRecord({ amount: "130.00", currency: "EUR" });
      const noExpenseDoc = await seedRecord({ amount: "130.00" });
      const detail = { documentAmount: "107.50", canonicalAmount: "124.00" };
      const [usdFlag, eurFlag] = await dbHolder.current
        .insert(documentFlags)
        .values([
          {
            orgId,
            kind: "amount_mismatch",
            expenseId: eur.id,
            inboundDocumentId: usdDoc.id,
            detailJson: { reason: "values_differ", ...detail },
          },
          {
            orgId,
            kind: "amount_mismatch",
            expenseId: eur.id,
            inboundDocumentId: eurDoc.id,
            detailJson: { reason: "values_differ", ...detail },
          },
          {
            orgId,
            kind: "amount_mismatch",
            inboundDocumentId: noExpenseDoc.id,
            detailJson: { reason: "values_differ", ...detail },
          },
        ])
        .returning();
      const afterLink = fillOf("130.00", "30.00");
      const rows = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) =>
            r.kind === "open_flag" &&
            [usdDoc.id, eurDoc.id, noExpenseDoc.id].includes(
              r.inboundDocumentId!,
            ),
        ),
        afterLink,
      );
      const byDoc = (id: string) =>
        rows.find((r) => r.inboundDocumentId === id)!;
      expect(byDoc(usdDoc.id)).toMatchObject({
        currency: eur.currencyCode,
        documentCurrency: "USD",
        sourceChange: null,
      });
      expect(byDoc(eurDoc.id).sourceChange).not.toBeNull();
      expect(byDoc(noExpenseDoc.id).sourceChange).toBeNull();
      // The server refuses what the card does not offer.
      expect(
        await resolveWithShownAmounts(
          dbHolder.current,
          orgId,
          usdFlag.id,
          afterLink,
        ),
      ).toEqual({ kind: "unsupported" });
      expect(
        await resolveWithShownAmounts(
          dbHolder.current,
          orgId,
          eurFlag.id,
          afterLink,
        ),
      ).toEqual({ kind: "resolved" });
    });

    it("prints the expense's current VAT on a VAT line, not the one stored with the flag", async () => {
      const e = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord({ amount: "130.00", bookedVat: "30.00" });
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "amount_mismatch",
        expenseId: e.id,
        inboundDocumentId: doc.id,
        detailJson: {
          reason: "values_differ",
          documentAmount: "130.00",
          canonicalAmount: "124.00",
          documentVat: "30.00",
          canonicalVat: "24.00",
        },
      });
      await dbHolder.current
        .update(expenses)
        .set({ taxAmount: "30.00" })
        .where(eq(expenses.id, e.id));
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
      );
      expect(row.flagDetail).toMatchObject({
        canonicalVat: "30.00",
        vatDiffers: false,
      });
    });

    it("prints the expense's current total as Yours, not the one stored with the flag", async () => {
      const e = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord({ amount: "130.00", bookedVat: "30.00" });
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "amount_mismatch",
        expenseId: e.id,
        inboundDocumentId: doc.id,
        detailJson: {
          reason: "values_differ",
          documentAmount: "130.00",
          canonicalAmount: "124.00",
          documentVat: "30.00",
          canonicalVat: "24.00",
        },
      });
      await dbHolder.current
        .update(expenses)
        .set({ total: "130.00", taxAmount: "30.00" })
        .where(eq(expenses.id, e.id));
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
      );
      expect(row.flagDetail).toMatchObject({
        canonicalAmount: "130.00",
        canonicalVat: "30.00",
      });
    });

    it("gives an issued record with no owner no expense copy", async () => {
      const doc = await seedRecord({
        source: "mydata_transmitted",
        direction: "sale",
        kind: "credit_note",
        amount: "50.00",
      });
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "number_conflict",
        inboundDocumentId: doc.id,
        detailJson: {
          reason: "values_differ",
          documentAmount: "50.00",
          canonicalAmount: null,
        },
      });
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
      );
      expect(row.reason).toBe("no_amount");
    });

    it("does not offer Use source when the record's VAT is not the VAT of its lines", async () => {
      const afterLink = fillOf("124.00", "24.00");
      const e = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord({ amount: "124.00", bookedVat: "30.00" });
      const [flag] = await dbHolder.current
        .insert(documentFlags)
        .values({
          orgId,
          kind: "amount_mismatch",
          expenseId: e.id,
          inboundDocumentId: doc.id,
          detailJson: {
            reason: "values_differ",
            documentAmount: "124.00",
            canonicalAmount: "124.00",
          },
        })
        .returning();
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
        afterLink,
      );
      expect(row.sourceChange).toBeNull();
      expect(
        await resolveWithShownAmounts(
          dbHolder.current,
          orgId,
          flag.id,
          afterLink,
        ),
      ).toEqual({ kind: "unsupported" });
    });

    it("offers Use source, and resolves it, when the lines' VAT is the record's", async () => {
      const afterLink = fillOf("130.00", "25.16");
      const e = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord({ amount: "130.00", bookedVat: "25.16" });
      const [flag] = await dbHolder.current
        .insert(documentFlags)
        .values({
          orgId,
          kind: "amount_mismatch",
          expenseId: e.id,
          inboundDocumentId: doc.id,
          detailJson: {
            reason: "values_differ",
            documentAmount: "130.00",
            canonicalAmount: "124.00",
          },
        })
        .returning();
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
        afterLink,
      );
      expect(row.sourceChange).toEqual({
        expenseTotal: "124.00",
        expenseVat: "24.00",
        recordTotal: "130.00",
        recordVat: "25.16",
      });
      expect(
        await resolveWithShownAmounts(
          dbHolder.current,
          orgId,
          flag.id,
          afterLink,
        ),
      ).toEqual({ kind: "resolved" });
    });

    it("offers Use source on a zero-total expense", async () => {
      const e = await seedExpense(dbHolder.current, orgId, {
        total: "0.00",
        subtotal: "0.00",
        taxAmount: "0.00",
      });
      const doc = await seedRecord({ amount: "130.00" });
      await dbHolder.current.insert(documentFlags).values({
        orgId,
        kind: "amount_mismatch",
        expenseId: e.id,
        inboundDocumentId: doc.id,
        detailJson: {
          reason: "values_differ",
          documentAmount: "130.00",
          canonicalAmount: "0.00",
        },
      });
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        ),
        fillOf("130.00", "30.00"),
      );
      expect(row.sourceChange).toMatchObject({
        expenseTotal: "0.00",
        recordTotal: "130.00",
      });
    });

    it("offers Use source whatever rate the expense's lines have", async () => {
      const afterLink = fillOf("130.00", "30.00");
      const docs: string[] = [];
      for (const taxRate of ["0.00", "24.00"]) {
        const e = await seedExpense(dbHolder.current, orgId, { taxRate });
        const doc = await seedRecord({ amount: "130.00", bookedVat: "30.00" });
        docs.push(doc.id);
        await dbHolder.current.insert(documentFlags).values({
          orgId,
          kind: "amount_mismatch",
          expenseId: e.id,
          inboundDocumentId: doc.id,
          detailJson: {
            reason: "values_differ",
            documentAmount: "130.00",
            canonicalAmount: "124.00",
          },
        });
      }
      const rows = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && docs.includes(r.inboundDocumentId!),
        ),
        afterLink,
      );
      const byDoc = (id: string) =>
        rows.find((r) => r.inboundDocumentId === id)!;
      expect(byDoc(docs[0]).sourceChange).not.toBeNull();
      expect(byDoc(docs[1]).sourceChange).not.toBeNull();
    });

    it("a record whose lines cannot be prepared gets no button, and the other rows still render", async () => {
      const good = fillOf("130.00", "30.00");
      const docs: string[] = [];
      for (const label of ["BROKEN", "FINE"]) {
        const e = await seedExpense(dbHolder.current, orgId);
        const doc = await seedRecord({
          amount: "130.00",
          documentNumber: label,
        });
        docs.push(doc.id);
        await dbHolder.current.insert(documentFlags).values({
          orgId,
          kind: "amount_mismatch",
          expenseId: e.id,
          inboundDocumentId: doc.id,
          detailJson: {
            reason: "values_differ",
            documentAmount: "130.00",
            canonicalAmount: "124.00",
          },
        });
      }
      const afterLink = Object.assign(vi.fn(), {
        prepare: (row: { id: string }) => {
          if (row.id === docs[0]) throw new Error("unexpected payload");
          return good.prepare();
        },
      });
      const rows = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.kind === "open_flag" && docs.includes(r.inboundDocumentId!),
        ),
        afterLink as never,
      );
      const byDoc = (id: string) =>
        rows.find((r) => r.inboundDocumentId === id)!;
      expect(byDoc(docs[0]).sourceChange).toBeNull();
      expect(byDoc(docs[1]).sourceChange).not.toBeNull();
    });

    it.each([
      ["a credit with the same VAT", "-24.00", "24.00", false],
      ["a credit with another VAT", "-20.67", "24.00", true],
      ["a plain expense with another VAT", "0.00", "24.00", true],
      ["a flag with no stored VAT", null, null, false],
    ])(
      "decides the VAT difference once: %s",
      async (_name, canonicalVat, documentVat, vatDiffers) => {
        const target = await seedExpense(dbHolder.current, orgId);
        const doc = await seedRecord({ amount: "124.00" });
        await dbHolder.current.insert(documentFlags).values({
          orgId,
          kind: "amount_mismatch",
          expenseId: target.id,
          inboundDocumentId: doc.id,
          detailJson: { reason: "values_differ", documentVat, canonicalVat },
        });
        const flagRow = (await listExceptions(orgId)).find(
          (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
        );
        expect(flagRow?.flagDetail?.vatDiffers).toBe(vatDiffers);
      },
    );

    it("describes only the rows that are shown, with the real total kept", async () => {
      const docs = [
        await seedRecord({ documentNumber: "SHOWN-1" }),
        await seedRecord({ documentNumber: "SHOWN-2" }),
        await seedRecord({ documentNumber: "CUT-3" }),
      ];
      const index = (id: string | null) => docs.findIndex((d) => d.id === id);
      const rows = (await listExceptions(orgId))
        .filter((r) => index(r.inboundDocumentId) >= 0)
        .sort(
          (a, b) => index(a.inboundDocumentId) - index(b.inboundDocumentId),
        );
      const groups = groupExceptions(rows, 2);
      expect(groups).toHaveLength(1);
      const [group] = await describeGroups(orgId, groups);
      expect(group.key).toBe("unprocessed_source_record");
      expect(group.total).toBe(3);
      expect(group.rows).toHaveLength(2);
      expect(group.rows.every((r) => r.number?.startsWith("SHOWN"))).toBe(true);
    });
  });

  describe("amount lock", () => {
    it("locks an expense with a live source link, not an ignored one", async () => {
      const linked = await seedExpense(dbHolder.current, orgId);
      const free = await seedExpense(dbHolder.current, orgId);
      const doc = await seedRecord({
        matchedExpenseId: linked.id,
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
      });
      expect(await isAmountLocked(orgId, { expenseId: linked.id })).toBe(true);
      expect(await isAmountLocked(orgId, { expenseId: free.id })).toBe(false);
      expect(await isAmountLocked(otherOrgId, { expenseId: linked.id })).toBe(
        false,
      );
      await dbHolder.current
        .update(inboundDocuments)
        .set({ status: INBOUND_DOCUMENT_STATUS.IGNORED })
        .where(
          and(
            eq(inboundDocuments.id, doc.id),
            eq(inboundDocuments.orgId, orgId),
          ),
        );
      expect(await isAmountLocked(orgId, { expenseId: linked.id })).toBe(false);
    });

    it("compares total in cents and currency, not the VAT split", () => {
      const existing = { total: "124.00", currencyCode: "EUR" };
      expect(
        amountsChanged(existing, { total: "124.0", currencyCode: "eur" }),
      ).toBe(false);
      expect(
        amountsChanged(existing, { total: "124.01", currencyCode: "EUR" }),
      ).toBe(true);
      expect(
        amountsChanged(existing, { total: "124.00", currencyCode: "USD" }),
      ).toBe(true);
    });
  });
});
