/**
 * Public surface for other lib modules. App code still imports lib/expenses/ by
 * deep path.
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
