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
 * True when the row has expense fixes: attach file, pick category, fix VAT.
 * Flag and record buttons live in ExceptionActions.
 */
export function hasRowExtras(kind: string, documentId: string | null): boolean {
  return Boolean(
    documentId &&
    (FILE_KINDS.includes(kind) ||
      kind === "expense_missing_category" ||
      kind === "expense_missing_vat"),
  );
}

export function RowExtras({
  kind,
  documentId,
  documentKind,
  categories,
}: {
  kind: string;
  documentId: string | null;
  documentKind?: "bill" | "supplier_credit";
  categories: CategoryOption[];
}) {
  const t = useTranslations("documents");
  if (!documentId) return null;
  if (FILE_KINDS.includes(kind)) {
    return <AddFileButton documentId={documentId} variant="default" />;
  }
  if (kind === "expense_missing_category" && documentKind) {
    return (
      <CategoryPicker
        expenseId={documentId}
        kind={documentKind}
        categories={categories}
      />
    );
  }
  if (kind === "expense_missing_vat") {
    return (
      <Link href={`/expenses/${documentId}/edit`}>
        <Button size="sm" variant="outline">
          <Pencil className="h-4 w-4 mr-1" />
          {t("action.editExpense")}
        </Button>
      </Link>
    );
  }
  return null;
}
