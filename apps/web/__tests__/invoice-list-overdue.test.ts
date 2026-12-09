import { describe, it, expect } from "vitest";
import { INVOICE_STATUS as S, isInvoiceOverdue } from "@opentab/db/schema";
import { OUTSTANDING_INVOICE_STATUSES } from "@/lib/reports";

const TODAY = "2026-12-10";
const owed = { balance: "100.00" };

// The invoice list marks an invoice overdue by the rule the dashboard counts
// with: owed, and due before the user's today.
describe("isInvoiceOverdue", () => {
  it("covers every status the dashboard counts as outstanding", () => {
    for (const status of OUTSTANDING_INVOICE_STATUSES) {
      expect(
        isInvoiceOverdue({ status, dueDate: "2026-12-09", ...owed }, TODAY),
      ).toBe(true);
    }
  });

  it("never marks draft, paid or cancelled invoices", () => {
    for (const status of [S.DRAFT, S.PAID, S.CANCELLED]) {
      expect(
        isInvoiceOverdue({ status, dueDate: "2020-01-01", ...owed }, TODAY),
      ).toBe(false);
    }
  });

  it("is overdue from the day after the due date, not on it", () => {
    const inv = { status: S.SENT, dueDate: TODAY, ...owed };
    expect(isInvoiceOverdue(inv, TODAY)).toBe(false);
    expect(isInvoiceOverdue(inv, "2026-12-11")).toBe(true);
  });

  it("is not overdue without a due date or without a balance", () => {
    expect(
      isInvoiceOverdue({ status: S.SENT, dueDate: null, ...owed }, TODAY),
    ).toBe(false);
    expect(
      isInvoiceOverdue(
        { status: S.PARTIAL, dueDate: "2020-01-01", balance: "0.00" },
        TODAY,
      ),
    ).toBe(false);
  });
});
