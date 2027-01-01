import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { allDocuments } from "./helpers/all-documents";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, inboxItems } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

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
  listExceptions,
  listInbox,
} from "./helpers/inbox-readers";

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
      .insert(inboxItems)
      .values({
        orgId,
        kind: kind === "credit_note" ? "supplier_credit" : "bill",
        source: "mydata_received",
        direction: "purchase",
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
      documentId: expenseId,
      inboxItemId: doc.id,
      detailJson: { documentAmount: amount, documentVat: vat },
    });
    const rows = await describeExceptions(
      orgId,
      (await listExceptions(orgId)).filter(
        (r) => r.kind === "open_flag" && r.inboxItemId === doc.id,
      ),
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  it.each(CARD_KINDS)(
    "%s: a credit note shows a minus, an invoice does not",
    async (flagKind) => {
      const credit = await flagged(flagKind, "credit_note", "37.50", "7.25");
      expect(credit.amount).toBe("-37.50");
      expect(credit.flagDetail?.documentAmount).toBe("-37.50");
      expect(credit.flagDetail?.documentVat).toBe("-7.25");

      const invoice = await flagged(flagKind, "invoice", "22.80", "3.60");
      expect(invoice.amount).toBe("22.80");
      expect(invoice.flagDetail?.documentAmount).toBe("22.80");
      expect(invoice.flagDetail?.documentVat).toBe("3.60");
    },
  );

  it("never doubles a minus the source or the expense already has", async () => {
    const expense = await seedBill(dbHolder.current, orgId, {
      total: "-37.50",
      taxAmount: "-7.25",
    });
    const row = await flagged(
      "amount_mismatch",
      "credit_note",
      "-22.80",
      "-7.25",
      expense.id,
    );
    expect(row.flagDetail?.documentAmount).toBe("-22.80");
    expect(row.flagDetail?.documentVat).toBe("-7.25");
    expect(row.flagDetail?.canonicalAmount).toBe("-37.50");
    expect(row.amount).toBe("-37.50");
  });

  it("Inbox and Documents rows of a credit note show the minus", async () => {
    const credit = await seedRecord("credit_note", "7.25");
    const invoice = await seedRecord("invoice", "7.25");
    const inbox = await describeExceptions(orgId, await listInbox(orgId));
    const inboxAmount = (id: string) =>
      inbox.find((r) => r.inboxItemId === id)?.amount;
    expect(inboxAmount(credit.id)).toBe("-7.25");
    expect(inboxAmount(invoice.id)).toBe("7.25");

    const docs = await allDocuments(orgId);
    const docAmount = (id: string) => docs.find((r) => r.id === id)?.amount;
    expect(docAmount(credit.id)).toBe("-7.25");
    expect(docAmount(invoice.id)).toBe("7.25");
  });
});
