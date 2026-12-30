import { getTranslations } from "next-intl/server";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";
import type { BillNeedFilter } from "@/lib/expenses/bill-chips";
import { billHref, NEEDS_FILTERS, type BillListParams } from "./bill-params";

interface NeedsBarProps {
  params: BillListParams;
  counts: Record<BillNeedFilter, number>;
}

const LABELS: Record<BillNeedFilter, string> = {
  any: "label",
  receipt: "receipt",
  category: "category",
  vat: "vat",
};

/** Filter chips for expenses that still need a receipt, category or VAT. */
export async function NeedsBar({ params, counts }: NeedsBarProps) {
  const t = await getTranslations("expenses.needs");
  const { page: _page, needs: active, ...rest } = params;
  const items = [
    { value: "none", label: t("all"), href: billHref(rest) },
    ...NEEDS_FILTERS.map((needs) => ({
      value: needs,
      label: `${t(LABELS[needs])} (${counts[needs]})`,
      href: billHref({ ...rest, needs }),
    })),
  ];

  return (
    <div className="mb-4">
      <AnimatedFilterBar
        items={items}
        value={active ?? "none"}
        className="flex-wrap overflow-visible rounded-3xl"
      />
    </div>
  );
}
