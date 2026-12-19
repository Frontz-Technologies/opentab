import { useTranslations } from "next-intl";

/**
 * Empty categoryId marks the no-category row; only that row is translated. A
 * real category named Uncategorized keeps its own name.
 */
export function useCategoryLabel() {
  const t = useTranslations("reports");
  return (row: { categoryId: string; category: string }) =>
    row.categoryId === "" ? t("uncategorized") : row.category;
}
