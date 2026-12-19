"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Copy, Pencil, Trash2 } from "lucide-react";
import type { Expense } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { isForbidden } from "@/components/forms/is-forbidden";
import { deleteExpense } from "../actions";

interface ExpenseActionsProps {
  expense: Expense;
  /** False for roles that may only read (accountant). */
  canEdit: boolean;
}

export function ExpenseActions({ expense, canEdit }: ExpenseActionsProps) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  if (!canEdit) return null;

  return (
    <div className="flex flex-wrap gap-2">
      <Link href={`/expenses/${expense.id}/edit`}>
        <Button variant="outline" size="sm">
          <Pencil className="h-4 w-4 mr-1" />
          {t("edit")}
        </Button>
      </Link>
      <Link href={`/expenses/new?from=${expense.id}`}>
        <Button variant="outline" size="sm">
          <Copy className="h-4 w-4 mr-1" />
          {t("createLikeThis")}
        </Button>
      </Link>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          if (!confirm(t("deleteConfirm"))) return;
          startTransition(async () => {
            const result = await deleteExpense(expense.id);
            if (result.success) {
              router.push("/expenses");
            } else if (isForbidden(result)) {
              toast.error(tCommon("noPermission"));
            }
          });
        }}
        disabled={isPending}
      >
        <Trash2 className="h-4 w-4 mr-1" />
        {t("delete")}
      </Button>
    </div>
  );
}
