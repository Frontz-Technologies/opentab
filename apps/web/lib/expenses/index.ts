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
} from "./draft-expenses";
export type { CreateDraftExpenseInput } from "./draft-expenses";
export { storeSourceFile, getFile } from "./file-storage";
export type {
  ExtractedExpenseData,
  ExtractedDocumentType,
} from "./ai-extraction";
export { lockExpense } from "./lock-expense";
export type { ExpenseTx } from "./lock-expense";
