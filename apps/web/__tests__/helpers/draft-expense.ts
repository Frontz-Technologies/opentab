import {
  insertDraftExpense,
  prepareDraftExpense,
  type CreateDraftExpenseInput,
  type DraftExpenseOptions,
} from "@/lib/expenses/draft-expenses";

/** Reads, prices and inserts a draft expense in one go. */
export async function createDraftExpense(
  db: Parameters<typeof prepareDraftExpense>[0],
  orgId: string,
  input: CreateDraftExpenseInput,
  options: DraftExpenseOptions = {},
) {
  const prepared = await prepareDraftExpense(db, orgId, input);
  return db.transaction((tx) =>
    insertDraftExpense(tx as never, orgId, prepared, options),
  );
}
