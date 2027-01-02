import type { ExceptionKind, ExceptionRow } from "@/lib/inbox";

/** Exception kinds about an expense, named as the tool shows them. */
export const EXPENSE_ISSUE_KINDS = [
  "missing_receipt",
  "missing_category",
  "missing_vat",
  "received_missing_pdf",
  "open_flag",
] as const;

export type ExpenseIssueKind = (typeof EXPENSE_ISSUE_KINDS)[number];

const KIND_BY_EXCEPTION: Partial<Record<ExceptionKind, ExpenseIssueKind>> = {
  expense_missing_receipt: "missing_receipt",
  expense_missing_category: "missing_category",
  expense_missing_vat: "missing_vat",
  received_missing_pdf: "received_missing_pdf",
  open_flag: "open_flag",
};

/**
 * Groups exception rows by expense; rows without an expense are dropped. Each
 * expense lists its kinds once, in EXPENSE_ISSUE_KINDS order.
 */
export function groupByExpense(
  rows: ExceptionRow[],
  kinds: readonly ExpenseIssueKind[],
): Map<string, ExpenseIssueKind[]> {
  const wanted = new Set<ExpenseIssueKind>(kinds);
  const found = new Map<string, Set<ExpenseIssueKind>>();
  for (const r of rows) {
    const kind = KIND_BY_EXCEPTION[r.kind];
    const id = r.documentId;
    const sale =
      r.documentKind === "invoice" || r.documentKind === "credit_note";
    if (!id || sale || !kind || !wanted.has(kind)) continue;
    const set = found.get(id) ?? new Set<ExpenseIssueKind>();
    set.add(kind);
    found.set(id, set);
  }
  return new Map(
    [...found].map(([id, set]) => [
      id,
      EXPENSE_ISSUE_KINDS.filter((k) => set.has(k)),
    ]),
  );
}
