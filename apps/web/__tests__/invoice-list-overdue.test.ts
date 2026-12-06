import { describe, it, expect } from "vitest";
import { INVOICE_STATUS as S } from "@opentab/db/schema";
import { OUTSTANDING_INVOICE_STATUSES } from "@/lib/reports/basis";
import { isOverdue } from "@/app/(app)/invoices/invoice-list";

// The invoice list marks an invoice overdue for the same statuses that the
// dashboard counts as outstanding.
describe("invoice list isOverdue", () => {
  const past = "2020-01-01";
  const future = "2999-01-01";

  it("covers sent, partly paid and published invoices past their due date", () => {
    for (const status of OUTSTANDING_INVOICE_STATUSES) {
      expect(isOverdue({ status, dueDate: past })).toBe(true);
    }
    expect(isOverdue({ status: S.SENT, dueDate: past })).toBe(true);
    expect(isOverdue({ status: S.PARTIAL, dueDate: past })).toBe(true);
    expect(isOverdue({ status: S.PUBLISHED, dueDate: past })).toBe(true);
  });

  it("never marks draft, paid or cancelled invoices, or invoices not yet due", () => {
    for (const status of [S.DRAFT, S.PAID, S.CANCELLED]) {
      expect(isOverdue({ status, dueDate: past })).toBe(false);
    }
    expect(isOverdue({ status: S.SENT, dueDate: future })).toBe(false);
    expect(isOverdue({ status: S.SENT, dueDate: null })).toBe(false);
  });
});
