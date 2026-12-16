import { describe, it, expect } from "vitest";
import {
  describeBasis,
  expenseBasis,
  OUTSTANDING_BASIS,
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
