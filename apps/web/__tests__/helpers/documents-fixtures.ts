import { vi } from "vitest";
import { expenses, expenseItems, organisations } from "@opentab/db/schema";
import { prepareLineReplacement } from "@/lib/expenses";
import type { createTestDb } from "@opentab/db/test-utils";
import type { SourceRecordInput } from "@/lib/documents";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

export async function seedOrg(db: TestDb, slug: string, countryCode = "GR") {
  const [org] = await db
    .insert(organisations)
    .values({ name: slug, slug, countryCode })
    .returning();
  return org.id;
}

let counter = 0;

/** The country's fill, as it prepares a record whose lines have this total and VAT. */
export function fillOf(total: string, taxAmount: string) {
  const net = (Number(total) - Number(taxAmount)).toFixed(2);
  const fill = {
    total,
    taxAmount,
    replacement: prepareLineReplacement([
      { name: "Item", quantity: "1", unitPrice: net, taxRate: "0", taxAmount },
    ]),
    apply: vi.fn(),
  };
  return Object.assign(vi.fn(), { prepare: () => fill });
}

/** A valid received record; override only what a test cares about. */
export function sourceRecord(
  overrides: Partial<SourceRecordInput> = {},
): SourceRecordInput {
  counter += 1;
  return {
    source: "mydata_received",
    externalRef: `MARK-${counter}`,
    kind: "invoice",
    counterpartyTaxId: "EL123456789",
    counterpartyName: "Supplier SA",
    amount: "124.00",
    currency: "EUR",
    issueDate: "2026-03-10",
    documentNumber: "TPY 0012",
    ...overrides,
  };
}

/** An expense with one item, as a user would have entered it. */
export async function seedExpense(
  db: TestDb,
  orgId: string,
  overrides: Partial<typeof expenses.$inferInsert> & { taxRate?: string } = {},
) {
  const { taxRate = "24.00", ...rest } = overrides;
  counter += 1;
  const [expense] = await db
    .insert(expenses)
    .values({
      orgId,
      expenseNumber: `EXP-T${counter}`,
      expenseDate: "2026-03-10",
      total: "124.00",
      subtotal: "100.00",
      taxAmount: "24.00",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "TPY12",
      ...rest,
    })
    .returning();
  await db.insert(expenseItems).values({
    expenseId: expense.id,
    name: "Item",
    unitPrice: "100.00",
    taxRate,
    taxAmount: "24.00",
    lineTotal: "124.00",
  });
  return expense;
}
