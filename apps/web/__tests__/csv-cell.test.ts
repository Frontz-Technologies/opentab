import { describe, expect, it } from "vitest";
import { csvCell } from "@/lib/csv-cell";
import { pnlToCsv } from "@/lib/reports/export/csv";
import { activitiesToCsv } from "@/lib/activities/csv";

describe("the shared CSV cell", () => {
  it.each([
    ["plain", "plain"],
    ["=SUM(A1)", "'=SUM(A1)"],
    ["+1", "'+1"],
    ["-1", "'-1"],
    ["@cmd", "'@cmd"],
    ["\tx", "'\tx"],
    ["a,b", '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ["a\rb", '"a\rb"'],
    ["", ""],
  ])("%j becomes %j", (input, out) => {
    expect(csvCell(input)).toBe(out);
  });

  it("report exports protect names and categories, not amounts", () => {
    const csv = pnlToCsv({
      revenue: {
        total: -5,
        byClient: [
          {
            contactId: "c",
            displayName: "=HYPERLINK(1)",
            invoiceCount: 1,
            total: -5,
          },
        ],
        byPeriod: [],
      },
      expenses: {
        total: 1,
        byCategory: [
          {
            categoryId: "k",
            category: "@x",
            total: 1,
            count: 1,
            percentage: 100,
          },
        ],
      },
      netProfit: -6,
      profitMargin: 0,
      expensesExcludeVat: true,
      comparison: {
        revenueChange: null,
        expenseChange: null,
        profitChange: null,
        periodRunning: false,
      },
    });
    expect(csv).toContain("Revenue,'=HYPERLINK(1),-5.00");
    expect(csv).toContain("Expenses,'@x,1.00");
    expect(csv).toContain("Summary,Net Profit,-6.00");
  });

  it("the activity export uses it too", () => {
    const csv = activitiesToCsv([
      { createdAt: new Date(0), actorEmail: "=x", type: "t", payload: null },
    ]);
    expect(csv).toContain("'=x");
  });
});
