import { describe, it, expect } from "vitest";
import { INVOICE_STATUS as S, isInvoiceOverdue } from "../schema/index";

const TODAY = "2026-12-10";
const owed = { balance: "100.00" };

describe("isInvoiceOverdue", () => {
  it("is true for an unpaid status with a balance, due before today", () => {
    for (const status of [S.SENT, S.PARTIAL, S.PUBLISHED]) {
      expect(
        isInvoiceOverdue({ status, dueDate: "2026-12-09", ...owed }, TODAY),
      ).toBe(true);
    }
  });

  it("is false for draft, paid and cancelled invoices", () => {
    for (const status of [S.DRAFT, S.PAID, S.CANCELLED]) {
      expect(
        isInvoiceOverdue({ status, dueDate: "2020-01-01", ...owed }, TODAY),
      ).toBe(false);
    }
  });

  it("starts the day after the due date", () => {
    const inv = { status: S.SENT, dueDate: TODAY, ...owed };
    expect(isInvoiceOverdue(inv, TODAY)).toBe(false);
    expect(isInvoiceOverdue(inv, "2026-12-11")).toBe(true);
  });

  it("is false without a due date or without a balance", () => {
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
