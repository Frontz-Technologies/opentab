"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Trash2 } from "lucide-react";
import type { ExpenseCategory, ExpenseGroup } from "@opentab/db/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import { setCategoryActive, deleteCategory } from "./actions";

interface CategoryListProps {
  groups: ExpenseGroup[];
  categories: ExpenseCategory[];
}

export function CategoryList({ groups, categories }: CategoryListProps) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function handleToggle(id: string, active: boolean) {
    startTransition(async () => {
      const result = await setCategoryActive(id, active);
      if (!result.ok)
        toast.error(capabilityErrorMessage(result.error, tCommon));
      router.refresh();
    });
  }

  function handleDelete(id: string) {
    if (!confirm(t("deleteCategoryConfirm"))) return;
    startTransition(async () => {
      const result = await deleteCategory(id);
      if (!result.ok)
        toast.error(capabilityErrorMessage(result.error, tCommon));
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      {groups.map((group) => {
        const groupCategories = categories.filter(
          (c) => c.groupCode === group.code,
        );
        if (groupCategories.length === 0) return null;

        return (
          <div key={group.code} className="bg-surface-container rounded-xl p-6">
            <h2 className="font-headline text-lg font-semibold text-on-surface mb-4">
              {group.nameEn}
            </h2>
            <div className="space-y-2">
              {groupCategories.map((cat) => (
                <div
                  key={cat.id}
                  className="flex items-center justify-between gap-2 p-3 rounded-lg bg-surface-container-low"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {cat.color && (
                      <div
                        className="w-3 h-3 shrink-0 rounded-full"
                        style={{ backgroundColor: cat.color }}
                      />
                    )}
                    <span className="min-w-0 truncate text-on-surface text-sm font-medium">
                      {cat.name}
                    </span>
                    <span className="hidden text-on-surface/40 text-xs font-mono sm:inline">
                      {cat.code}
                    </span>
                    {cat.isDefault && (
                      <Badge
                        className="bg-secondary-container/30 text-on-secondary-container"
                        variant="outline"
                      >
                        {t("default")}
                      </Badge>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleToggle(cat.id, !cat.active)}
                      disabled={isPending}
                    >
                      {cat.active ? t("disable") : t("enable")}
                    </Button>
                    {!cat.isDefault && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleDelete(cat.id)}
                        disabled={isPending}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
