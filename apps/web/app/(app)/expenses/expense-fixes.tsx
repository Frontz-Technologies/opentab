"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { CategoryOption } from "../documents/category-picker";
import { RowExtras } from "../documents/row-extras";
import type { ExpenseIssueKind } from "@/lib/documents";
import { markNoVat } from "../documents/actions";

const ROW_KIND: Record<ExpenseIssueKind, string> = {
  receipt: "expense_missing_receipt",
  category: "expense_missing_category",
  vat: "expense_missing_vat",
};

/** The fix buttons of one expense on the "Needs attention" list. */
export function ExpenseFixes({
  expenseId,
  kinds,
  categories,
}: {
  expenseId: string;
  kinds: ExpenseIssueKind[];
  categories: CategoryOption[];
}) {
  const t = useTranslations("expenses.needs");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function noVat() {
    startTransition(async () => {
      try {
        const result = await markNoVat(expenseId);
        if (result.success) toast.success(t("done"));
        else if (result.error === "forbidden") toast.error(t("forbidden"));
        else if (result.error === "invalid") toast.error(t("error"));
        else toast.error(t("notFound"));
      } catch {
        toast.error(t("error"));
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {kinds.map((kind) => (
        <RowExtras
          key={kind}
          kind={ROW_KIND[kind]}
          expenseId={expenseId}
          categories={categories}
        />
      ))}
      {kinds.includes("vat") ? (
        <Button size="sm" disabled={pending} onClick={noVat}>
          {t("markNoVat")}
        </Button>
      ) : null}
    </div>
  );
}
