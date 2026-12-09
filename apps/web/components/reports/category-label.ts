import { useTranslations } from "next-intl";

/**
 * The report queries name a row with no category "Uncategorized" in SQL and
 * give it an empty `categoryId`. Show the translated label for that row only,
 * so a real category with that name is left alone.
 */
export function useCategoryLabel() {
  const t = useTranslations("reports");
  return (row: { categoryId: string; category: string }) =>
    row.categoryId === "" ? t("uncategorized") : row.category;
}
