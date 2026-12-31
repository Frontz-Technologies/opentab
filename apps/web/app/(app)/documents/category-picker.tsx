"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { setExpenseCategory } from "@/app/(app)/expenses/edit-actions";

export interface CategoryOption {
  id: string;
  name: string;
}

/** Picks a category for an expense: on its To do row and on its page. */
export function CategoryPicker({
  expenseId,
  categories,
  current = "",
}: {
  expenseId: string;
  categories: CategoryOption[];
  /** The category the expense has now; saving it again is not offered. */
  current?: string;
}) {
  const t = useTranslations("documents");
  const tExpenses = useTranslations("expenses");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [categoryId, setCategoryId] = useState(current);

  function save() {
    startTransition(async () => {
      try {
        const result = await setExpenseCategory(expenseId, categoryId);
        if (result.success) toast.success(t("result.categorySaved"));
        else toast.error(t(`result.${result.error}`));
      } catch {
        toast.error(t("result.notFound"));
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
