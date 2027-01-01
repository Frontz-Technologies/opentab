import { describe, it, expect } from "vitest";
import {
  describeBasis,
  expenseBasis,
  OUTSTANDING_BASIS,
  REVENUE_BASIS,
} from "@/lib/reports/basis";

// Supplier credit notes synced from the tax office are expenses with negative
// amounts, so the expense basis must say they are subtracted.
describe("expenseBasis", () => {
  it("says supplier credit notes are negative expenses, not 'not applied'", () => {
    expect(expenseBasis(true).creditNotes).toBe("negative_expenses");
    expect(expenseBasis(false).creditNotes).toBe("negative_expenses");
  });

  it("describes them in plain text", () => {
    expect(describeBasis(expenseBasis(true))).toContain(
      "supplier credit notes are expenses with negative amounts",
    );
    expect(describeBasis(expenseBasis(true))).not.toContain(
      "credit notes are not applied",
    );
  });
});

describe("describeBasis for unpaid invoices", () => {
  it("says credit notes reduce the open balance", () => {
    expect(OUTSTANDING_BASIS.creditNotes).toBe("reduce_balance");
    expect(describeBasis(OUTSTANDING_BASIS)).toContain(
      "reduce each invoice's open balance",
    );
  });
});

describe("the basis names what the SQL counts", () => {
  it.each([
    [REVENUE_BASIS, ["invoice", "credit_note", "debit_note"], ["issued"]],
    [OUTSTANDING_BASIS, ["invoice", "debit_note"], ["issued"]],
    [expenseBasis(true), ["bill", "supplier_credit"], ["booked"]],
  ])("kinds %#", (basis, kinds, statuses) => {
    expect(basis.kinds).toEqual(kinds);
    expect(basis.statuses).toEqual(statuses);
    expect(describeBasis(basis)).toContain(
      `counted: ${kinds.join(", ")} in status ${statuses.join(", ")}; dated by ${basis.dateField};`,
    );
  });

  it("dates expenses by the issue date", () => {
    expect(expenseBasis(false).dateField).toBe("issue_date");
  });
});
