import type { LineItem } from "@/components/invoicing/line-items-builder";

export type LineErrorKey = "lineNameRequired" | "linePriceRequired";

export interface ExpenseEditFieldErrors {
  expenseDate: boolean;
  /** One entry per line, in the order of the lines. */
  lines: Array<{ name?: LineErrorKey; unitPrice?: LineErrorKey }>;
}

/**
 * The blank fields that would make the server refuse the save. The caller
 * shows each one next to its field. Lines are not checked while the saved
 * amounts are kept (`checkLines` false).
 */
export function validateExpenseEdit(
  values: { expenseDate: string; items: LineItem[] },
  checkLines: boolean,
): ExpenseEditFieldErrors {
  return {
    expenseDate: values.expenseDate.trim() === "",
    lines: checkLines
      ? values.items.map((item) => ({
          ...(item.name.trim() === "" && {
            name: "lineNameRequired" as const,
          }),
          ...(item.unitPrice.trim() === "" && {
            unitPrice: "linePriceRequired" as const,
          }),
        }))
      : [],
  };
}

export function hasFieldErrors(errors: ExpenseEditFieldErrors): boolean {
  return (
    errors.expenseDate ||
    errors.lines.some((line) => line.name || line.unitPrice)
  );
}
