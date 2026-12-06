import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { DocumentFilterInput } from "@/lib/entities";

const fieldClass =
  "h-8 rounded-lg border border-on-surface/20 bg-surface px-2 text-sm text-on-surface";

/**
 * Plain GET form: the direction (All tab only) and the date range. No client
 * JavaScript, so it works as a link and with the keyboard.
 */
export async function DocumentsFilters({
  filters,
}: {
  filters: DocumentFilterInput;
}) {
  const t = await getTranslations("documents.filters");
  const hasFilter = filters.direction || filters.from || filters.to;
  return (
    <form
      method="get"
      className="mb-6 flex flex-wrap items-end gap-3"
      aria-label={t("apply")}
    >
      <input type="hidden" name="tab" value={filters.tab} />
      {filters.tab === "all" ? (
        <select
          name="direction"
          defaultValue={filters.direction ?? ""}
          aria-label={t("all")}
          className={fieldClass}
        >
          <option value="">{t("all")}</option>
          <option value="issued">{t("issued")}</option>
          <option value="received">{t("received")}</option>
        </select>
      ) : null}
      <label className="flex flex-col gap-1 text-xs text-on-surface/60">
        {t("from")}
        <input
          type="date"
          name="from"
          defaultValue={filters.from ?? ""}
          className={fieldClass}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-on-surface/60">
        {t("to")}
        <input
          type="date"
          name="to"
          defaultValue={filters.to ?? ""}
          className={fieldClass}
        />
      </label>
      <Button type="submit" size="sm">
        {t("apply")}
      </Button>
      {hasFilter ? (
        <Link
          href={`/documents?tab=${filters.tab}`}
          className="text-sm text-on-surface/60 underline-offset-4 hover:underline"
        >
          {t("clear")}
        </Link>
      ) : null}
    </form>
  );
}
