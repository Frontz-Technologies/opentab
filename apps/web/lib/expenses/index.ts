/**
 * Public surface for other lib modules. App code still imports lib/expenses/ by
 * deep path.
 */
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
export { MAX_RECEIPT_BYTES, checkReceiptFile } from "./file-checks";
export { ensureCategoriesSeeded } from "./category-seed";
