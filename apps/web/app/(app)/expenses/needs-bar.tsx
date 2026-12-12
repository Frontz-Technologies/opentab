import { getTranslations } from "next-intl/server";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";

export type NeedsFilter = "receipt" | "category" | "vat" | "any";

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
}

/** Filter chips for expenses that still need a receipt, category or VAT. */
export async function NeedsBar({ active, counts }: NeedsBarProps) {
  const t = await getTranslations("expenses.needs");
  const tList = await getTranslations("expenses");

  const items = [
    { value: "none", label: tList("title"), href: "/expenses" },
    {
      value: "any",
      label: `${t("label")} (${counts.any})`,
      href: "/expenses?needs=any",
    },
    {
      value: "receipt",
      label: `${t("receipt")} (${counts.receipt})`,
      href: "/expenses?needs=receipt",
    },
    {
      value: "category",
      label: `${t("category")} (${counts.category})`,
      href: "/expenses?needs=category",
    },
    {
      value: "vat",
      label: `${t("vat")} (${counts.vat})`,
      href: "/expenses?needs=vat",
    },
  ];

  return (
    <div className="mb-6">
      <AnimatedFilterBar items={items} value={active ?? "none"} />
    </div>
  );
}
