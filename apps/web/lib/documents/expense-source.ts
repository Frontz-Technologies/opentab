import { EXPENSE_SOURCE, INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";

/**
 * The `expense.source` of an expense drafted from a source record, by the
 * record's own source. Transmitted records are issued documents and never
 * become expenses (a purchase the business recorded is the exception, see
 * `expenseSourceFor`), so they have no entry.
 */
const EXPENSE_SOURCE_BY_RECORD_SOURCE: Record<string, string> = {
  [INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED]: EXPENSE_SOURCE.MYDATA,
  [INBOUND_DOCUMENT_SOURCE.MAILBOX]: EXPENSE_SOURCE.MAILBOX,
};

/** Every `expense.source` that means "created from a source record". */
export const SOURCE_RECORD_EXPENSE_SOURCES: string[] = Object.values(
  EXPENSE_SOURCE_BY_RECORD_SOURCE,
);

/**
 * Callers only draft a transmitted record after checking it is a purchase
 * the business recorded: the expense is from the tax office like a received one.
 */
export function expenseSourceFor(recordSource: string): string {
  const source =
    recordSource === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED
      ? EXPENSE_SOURCE.MYDATA
      : EXPENSE_SOURCE_BY_RECORD_SOURCE[recordSource];
  if (!source) {
    throw new Error(`No expense source for record source ${recordSource}`);
  }
  return source;
}

export const isSourceRecordExpense = (expenseSource: string | null) =>
  expenseSource !== null &&
  SOURCE_RECORD_EXPENSE_SOURCES.includes(expenseSource);

/** Whether a record from this source is a received document that may become an expense. */
export const canBecomeExpense = (recordSource: string) =>
  recordSource in EXPENSE_SOURCE_BY_RECORD_SOURCE;
