import type { LineItem } from "@/components/invoicing/line-items-builder";

/** The line fields that must not be blank, with the message key of each. */
const REQUIRED_LINE_FIELDS = {
  name: "lineNameRequired",
  quantity: "lineQuantityRequired",
  unitPrice: "linePriceRequired",
  taxRate: "lineTaxRateRequired",
} as const;

export type LineField = keyof typeof REQUIRED_LINE_FIELDS;
export type LineErrorKey = (typeof REQUIRED_LINE_FIELDS)[LineField];

export interface ExpenseEditFieldErrors {
  expenseDate: boolean;
  /** One entry per line, in the order of the lines. */
  lines: Array<Partial<Record<LineField, LineErrorKey>>>;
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
      ? values.items.map((item) => {
          const errors: Partial<Record<LineField, LineErrorKey>> = {};
          for (const field of Object.keys(
            REQUIRED_LINE_FIELDS,
          ) as LineField[]) {
            if (item[field].trim() === "") {
              errors[field] = REQUIRED_LINE_FIELDS[field];
            }
          }
          return errors;
        })
      : [],
  };
}

export function hasFieldErrors(errors: ExpenseEditFieldErrors): boolean {
  return (
    errors.expenseDate ||
    errors.lines.some((line) => Object.keys(line).length > 0)
  );
}
