"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  updateBill,
  updateSupplierCredit,
} from "@/app/(app)/expenses/bill-actions";
import { useRefusal } from "@/components/forms/use-refusal";
import { purchaseErrorKey } from "@/lib/invoicing/client";

export interface CategoryOption {
  id: string;
  name: string;
}

/** Picks a category for an expense: on its To do row and on its page. */
export function CategoryPicker({
  expenseId,
  kind,
  categories,
  current = "",
}: {
  expenseId: string;
  kind: "bill" | "supplier_credit";
  categories: CategoryOption[];
  /** The category the expense has now; saving it again is not offered. */
  current?: string;
}) {
  const t = useTranslations("documents");
  const tExpenses = useTranslations("expenses");
  const refusal = useRefusal(purchaseErrorKey);
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [categoryId, setCategoryId] = useState(current);

  function save() {
    startTransition(async () => {
      try {
        const update = kind === "bill" ? updateBill : updateSupplierCredit;
        const result = await update({ id: expenseId, categoryId });
        if (result.ok) toast.success(t("result.categorySaved"));
        else toast.error(refusal(result.error).text);
      } catch {
        toast.error(t("result.error"));
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-56 max-w-full">
        <Combobox
          options={categories.map((c) => ({ value: c.id, label: c.name }))}
          value={categoryId || undefined}
          onChange={setCategoryId}
          placeholder={tExpenses("selectCategory")}
          searchPlaceholder={tExpenses("searchCategory")}
          emptyText={tExpenses("noCategoryFound")}
        />
      </div>
      <Button
        size="sm"
        disabled={pending || !categoryId || categoryId === current}
        onClick={save}
      >
        {t("action.saveCategory")}
      </Button>
    </div>
  );
}
