import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, inboundDocuments } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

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

import {
  describeExceptions,
  listDocuments,
  listExceptions,
  listInbox,
} from "@/lib/documents";

const CARD_KINDS = [
  "amount_mismatch",
  "number_conflict",
  "possible_duplicate",
  "source_review",
] as const;

describe("source amounts keep a credit note's sign on every card", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let n = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "credit-signs");
  });
  afterAll(async () => teardown());

  async function seedRecord(kind: string, amount: string) {
    n += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind,
        source: "mydata_received",
        externalRef: `SIGN-${n}`,
        amount,
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: `S-${n}`,
        counterpartyName: "Supplier SA",
        reviewReason: null,
      })
      .returning();
    return row;
  }

  async function flagged(
    flagKind: (typeof CARD_KINDS)[number],
    docKind: string,
    amount: string,
    vat: string,
    expenseId: string | null = null,
  ) {
    const doc = await seedRecord(docKind, amount);
    await dbHolder.current.insert(documentFlags).values({
      orgId,
      kind: flagKind,
      expenseId,
      inboundDocumentId: doc.id,
      detailJson: { documentAmount: amount, documentVat: vat },
    });
    const rows = await describeExceptions(
      orgId,
      (await listExceptions(orgId)).filter(
        (r) => r.kind === "open_flag" && r.inboundDocumentId === doc.id,
      ),
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  it.each(CARD_KINDS)(
    "%s: a credit note shows a minus, an invoice does not",
    async (flagKind) => {
      const credit = await flagged(flagKind, "credit_note", "14.31", "5.10");
      expect(credit.amount).toBe("-14.31");
      expect(credit.flagDetail?.documentAmount).toBe("-14.31");
      expect(credit.flagDetail?.documentVat).toBe("-5.10");

      const invoice = await flagged(flagKind, "invoice", "11.40", "1.10");
      expect(invoice.amount).toBe("11.40");
      expect(invoice.flagDetail?.documentAmount).toBe("11.40");
      expect(invoice.flagDetail?.documentVat).toBe("1.10");
    },
  );

  it("never doubles a minus the source or the expense already has", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      total: "-14.31",
      taxAmount: "-5.10",
    });
    const row = await flagged(
      "amount_mismatch",
      "credit_note",
      "-11.40",
      "-5.10",
      expense.id,
    );
    expect(row.flagDetail?.documentAmount).toBe("-11.40");
    expect(row.flagDetail?.documentVat).toBe("-5.10");
    expect(row.flagDetail?.canonicalAmount).toBe("-14.31");
    expect(row.amount).toBe("-14.31");
  });

  it("Inbox and Documents rows of a credit note show the minus", async () => {
    const credit = await seedRecord("credit_note", "5.10");
    const invoice = await seedRecord("invoice", "5.10");
    const inbox = await describeExceptions(orgId, await listInbox(orgId));
    const inboxAmount = (id: string) =>
      inbox.find((r) => r.inboundDocumentId === id)?.amount;
    expect(inboxAmount(credit.id)).toBe("-5.10");
    expect(inboxAmount(invoice.id)).toBe("5.10");

    const docs = await listDocuments(orgId, { limit: 100 });
    const docAmount = (id: string) => docs.find((r) => r.id === id)?.amount;
    expect(docAmount(credit.id)).toBe("-5.10");
    expect(docAmount(invoice.id)).toBe("5.10");
  });
});
