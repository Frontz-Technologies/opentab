/** Blank fields that would make the server refuse the save (lines: see lineErrorsOf). */
export interface ExpenseEditFieldErrors {
  expenseDate: boolean;
}

export function validateExpenseEdit(values: {
  expenseDate: string;
}): ExpenseEditFieldErrors {
  return { expenseDate: values.expenseDate.trim() === "" };
}

export function hasFieldErrors(errors: ExpenseEditFieldErrors): boolean {
  return errors.expenseDate;
}
