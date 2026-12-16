import { useTranslations } from "next-intl";

/**
 * Label for an expense-by-category row. `getExpensesByCategory` names the row
 * with no category "Uncategorized" in English and gives it an empty
 * `categoryId`. Only that row is translated, so a real category with the same
 * name keeps it.
 */
export function useCategoryLabel() {
  const t = useTranslations("reports");
  return (row: { categoryId: string; category: string }) =>
    row.categoryId === "" ? t("uncategorized") : row.category;
}
