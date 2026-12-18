/**
 * Expenses module — public surface for other lib modules.
 *
 * Only what other modules need is re-exported. The rest of `lib/expenses/`
 * is still imported by deep path from app code (see AGENTS.md, migrations in
 * progress).
 */
export {
  createDraftExpense,
  createDraftExpenseInputSchema,
  insertDraftExpense,
  prepareDraftExpense,
  prepareLineReplacement,
  draftTotalsOf,
  replaceExpenseLines,
  writePreparedLineReplacement,
} from "./draft-expenses";
export type {
  CreateDraftExpenseInput,
  DraftExpenseOptions,
  PreparedDraftExpense,
  PreparedLineReplacement,
} from "./draft-expenses";
export { negateAmount, negatePreparedExpense } from "./negate-draft";
export { matchSupplier } from "./supplier-matching";
export {
  storeSourceFile,
  getFile,
  deleteSourceFile,
  isMissingFileError,
} from "./file-storage";
export { extractReceiptData, ExtractionDeclined } from "./ai-extraction";
export type {
  ExtractedExpenseData,
  ExtractedDocumentType,
} from "./ai-extraction";
export { lockExpense } from "./lock-expense";
export { nextVersion } from "./next-version";
export type { ExpenseTx } from "./lock-expense";
export {
  addFileToExpense,
  attachStoredFile,
  deleteUnusedFiles,
  moveFilesToExpense,
  removeFileFromExpense,
} from "./expense-files";
export type { AddFileResult } from "./expense-files";
export { MAX_RECEIPT_BYTES, checkReceiptFile } from "./file-checks";
export { ensureCategoriesSeeded } from "./category-seed";
