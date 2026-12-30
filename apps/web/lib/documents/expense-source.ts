import { EXPENSE_SOURCE, INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";

/**
 * The `expense.source` an expense made from a record of each source carries.
 * Transmitted records have no entry.
 */
const EXPENSE_SOURCE_BY_RECORD_SOURCE: Record<string, string> = {
  [INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED]: EXPENSE_SOURCE.MYDATA,
  [INBOUND_DOCUMENT_SOURCE.MAILBOX]: EXPENSE_SOURCE.MAILBOX,
};

/** Every `expense.source` that means "created from a source record". */
export const SOURCE_RECORD_EXPENSE_SOURCES: string[] = Object.values(
  EXPENSE_SOURCE_BY_RECORD_SOURCE,
);

export const isSourceRecordExpense = (expenseSource: string | null) =>
  expenseSource !== null &&
  SOURCE_RECORD_EXPENSE_SOURCES.includes(expenseSource);

/** Whether a record from this source is a received document that may become an expense. */
export const canBecomeExpense = (recordSource: string) =>
  recordSource in EXPENSE_SOURCE_BY_RECORD_SOURCE;
