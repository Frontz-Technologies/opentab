/**
 * Public surface for other lib modules. App code still imports lib/expenses/ by
 * deep path.
 */
export { matchSupplier } from "./supplier-matching";
export { extractReceiptData, ExtractionDeclined } from "./ai-extraction";
export type { ExtractedExpenseData } from "./ai-extraction";
export { ensureCategoriesSeeded } from "./category-seed";
export { activeCategories } from "./categories";
export { listExpenseCategories, listExpenseGroups } from "./categories";
export { creditTargets } from "./credit-targets";
export { readReceipt, type ReceiptRead } from "./read-receipt";
export { checkReceiptFile } from "./file-checks";
