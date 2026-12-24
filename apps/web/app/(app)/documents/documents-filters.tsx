"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { useTranslations } from "next-intl";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";
import { DatePicker } from "@/components/ui/date-picker";

interface DocumentsFiltersProps {
  tab: "all" | "todo";
  direction?: "issued" | "received";
  from?: string;
  to?: string;
}

/** `YYYY-MM-DD` to a local Date, so the picker shows the same day. */
function toDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Direction (All tab only) and date range, kept in the URL. */
export function DocumentsFilters({
  tab,
  direction,
  from,
  to,
}: DocumentsFiltersProps) {
  const t = useTranslations("documents.filters");
  const router = useRouter();

  const href = (next: { direction?: string; from?: string; to?: string }) => {
    const params = new URLSearchParams({ tab });
    const merged = { direction, from, to, ...next };
    for (const [key, value] of Object.entries(merged)) {
      if (value) params.set(key, value);
    }
    return `/documents?${params.toString()}`;
  };
  const setDate = (key: "from" | "to") => (date: Date | undefined) =>
    router.push(href({ [key]: date ? format(date, "yyyy-MM-dd") : "" }));

  const directionItems = [
    { value: "all", label: t("all"), href: href({ direction: "" }) },
    {
      value: "issued",
      label: t("issued"),
      href: href({ direction: "issued" }),
    },
    {
      value: "received",
      label: t("received"),
      href: href({ direction: "received" }),
    },
  ];

  return (
    <div className="mb-6 flex flex-wrap items-end gap-3">
      {tab === "all" ? (
        <AnimatedFilterBar items={directionItems} value={direction ?? "all"} />
      ) : null}
      <div className="flex flex-col gap-1 text-xs text-on-surface/60">
        {t("from")}
        <DatePicker
          value={toDate(from)}
          onChange={setDate("from")}
          ariaLabel={t("from")}
          clearable
        />
      </div>
      <div className="flex flex-col gap-1 text-xs text-on-surface/60">
        {t("to")}
        <DatePicker
          value={toDate(to)}
          onChange={setDate("to")}
          ariaLabel={t("to")}
          clearable
        />
      </div>
      {from || to || direction ? (
        <Link
          href={`/documents?tab=${tab}`}
          className="pb-2 text-sm text-on-surface/60 underline-offset-4 hover:underline"
        >
          {t("clear")}
        </Link>
      ) : null}
    </div>
  );
}
