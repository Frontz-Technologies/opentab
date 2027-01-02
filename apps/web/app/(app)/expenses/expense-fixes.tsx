"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useRefusal } from "@/components/forms/use-refusal";
import type { CategoryOption } from "../documents/category-picker";
import { RowExtras } from "../documents/row-extras";
import type { ExpenseIssueKind } from "@/lib/inbox";
import { confirmNoVat } from "../documents/actions";

const ROW_KIND: Record<ExpenseIssueKind, string> = {
  receipt: "expense_missing_receipt",
  category: "expense_missing_category",
  vat: "expense_missing_vat",
};

/** The fix buttons of one expense on the "Needs attention" list. */
export function ExpenseFixes({
  expenseId,
  documentKind,
  kinds,
  categories,
}: {
  expenseId: string;
  documentKind: "bill" | "supplier_credit";
  kinds: ExpenseIssueKind[];
  categories: CategoryOption[];
}) {
  const t = useTranslations("expenses.needs");
  const refusal = useRefusal();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function noVat() {
    startTransition(async () => {
      try {
        const result = await confirmNoVat({ documentId: expenseId });
        if (result.ok) toast.success(t("done"));
        else if (["not_found", "invalid_state"].includes(result.error.code)) {
          toast.error(t("notFound"));
        } else toast.error(refusal(result.error).text);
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
          documentId={expenseId}
          documentKind={documentKind}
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
