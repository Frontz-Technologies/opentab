"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AddFileButton } from "@/components/expenses/expense-file-buttons";
import { CategoryPicker, type CategoryOption } from "./category-picker";

/** Kinds of row that are cleared by attaching a file. */
const FILE_KINDS = ["expense_missing_receipt", "received_missing_pdf"];

/**
 * The expense fixes of a to-do row: attach a file, choose a category, or open
 * the edit form to fix the VAT. The flag and record buttons stay in
 * `ExceptionActions`.
 */
export function hasRowExtras(kind: string, expenseId: string | null): boolean {
  return Boolean(
    expenseId &&
    (FILE_KINDS.includes(kind) ||
      kind === "expense_missing_category" ||
      kind === "expense_missing_vat"),
  );
}

export function RowExtras({
  kind,
  expenseId,
  categories,
}: {
  kind: string;
  expenseId: string | null;
  categories: CategoryOption[];
}) {
  const t = useTranslations("documents");
  if (!expenseId) return null;
  if (FILE_KINDS.includes(kind)) {
    return <AddFileButton expenseId={expenseId} variant="default" />;
  }
  if (kind === "expense_missing_category") {
    return <CategoryPicker expenseId={expenseId} categories={categories} />;
  }
  if (kind === "expense_missing_vat") {
    return (
      <Link href={`/expenses/${expenseId}/edit`}>
        <Button size="sm" variant="outline">
          <Pencil className="h-4 w-4 mr-1" />
          {t("action.editExpense")}
        </Button>
      </Link>
    );
  }
  return null;
}
