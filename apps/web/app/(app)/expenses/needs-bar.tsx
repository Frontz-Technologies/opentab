import { getTranslations } from "next-intl/server";
import type { ExpenseIssueFilter } from "@/lib/documents";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";

export type NeedsFilter = ExpenseIssueFilter;

export const NEEDS_FILTERS: readonly NeedsFilter[] = [
  "any",
  "receipt",
  "category",
  "vat",
];

interface NeedsBarProps {
  /** The chosen filter, or null for the plain list. */
  active: NeedsFilter | null;
  counts: Record<NeedsFilter, number>;
  /** Other list filters to keep when a chip is picked. */
  carry: { from?: string; to?: string };
}

/** Filter chips for expenses that still need a receipt, category or VAT. */
export async function NeedsBar({ active, counts, carry }: NeedsBarProps) {
  const t = await getTranslations("expenses.needs");

  const href = (needs?: NeedsFilter) => {
    const query = new URLSearchParams();
    if (needs) query.set("needs", needs);
    if (carry.from) query.set("from", carry.from);
    if (carry.to) query.set("to", carry.to);
    const qs = query.toString();
    return qs ? `/expenses?${qs}` : "/expenses";
  };
  const items = [
    { value: "none", label: t("all"), href: href() },
    {
      value: "any",
      label: `${t("label")} (${counts.any})`,
      href: href("any"),
    },
    {
      value: "receipt",
      label: `${t("receipt")} (${counts.receipt})`,
      href: href("receipt"),
    },
    {
      value: "category",
      label: `${t("category")} (${counts.category})`,
      href: href("category"),
    },
    { value: "vat", label: `${t("vat")} (${counts.vat})`, href: href("vat") },
  ];

  return (
    <div className="mb-6">
      <AnimatedFilterBar items={items} value={active ?? "none"} />
    </div>
  );
}
