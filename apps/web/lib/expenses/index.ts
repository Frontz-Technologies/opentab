/**
 * Public surface for other lib modules. App code still imports lib/expenses/ by
 * deep path.
 */
export { NEED_KINDS } from "./bill-chips";
export { matchSupplier } from "./supplier-matching";
export { getFile, getImportTempFile, isMissingFileError } from "./file-storage";
export { extractReceiptData, ExtractionDeclined } from "./ai-extraction";
export type { ExtractedExpenseData } from "./ai-extraction";
export { ensureCategoriesSeeded } from "./category-seed";
