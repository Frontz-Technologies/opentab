/**
 * The tools that wait for the user's approval before they run. `bookExpense` is
 * not one: it only stores a proposal, which the person approves on its card.
 */
export const TOOL_APPROVAL = {
  createDraftInvoice: "user-approval",
} as const;
