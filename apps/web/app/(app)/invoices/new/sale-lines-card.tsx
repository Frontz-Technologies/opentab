"use client";

import { useTranslations } from "next-intl";
import type { Product } from "@opentab/db/schema";
import { Checkbox } from "@/components/ui/checkbox";
import {
  LineItemsBuilder,
  type LineItem,
} from "@/components/invoicing/line-items-builder";
import { saleFormFigures } from "@/lib/entities";
import type { LineFormErrors } from "@/lib/entities/document-amounts";

/** The hint that a sale needs a line: grey at first, an error after a save attempt. */
function ItemRequiredHint({ attempted }: { attempted: boolean }) {
  const t = useTranslations("invoices");
  return (
    <p
      role={attempted ? "alert" : undefined}
      tabIndex={attempted ? -1 : undefined}
      data-invalid={attempted ? "" : undefined}
      className={
        attempted
          ? "text-sm text-error outline-none"
          : "text-sm text-on-surface/50"
      }
    >
      {t("itemRequired")}
    </p>
  );
}

interface SaleLinesCardProps {
  items: LineItem[];
  onChange: (items: LineItem[]) => void;
  products: Product[];
  defaultTaxRate: string;
  inclusive: boolean;
  onInclusive: (v: boolean) => void;
  currencyCode: string;
  totals: ReturnType<typeof saleFormFigures>["totals"];
  lineErrors: LineFormErrors | null;
  attempted: boolean;
}

/** The card with the line items of the sale form: the title, the hint when there is no line, the tax-included toggle and the builder. */
export function SaleLinesCard({
  items,
  onChange,
  products,
  defaultTaxRate,
  inclusive,
  onInclusive,
  currencyCode,
  totals,
  lineErrors,
  attempted,
}: SaleLinesCardProps) {
  const t = useTranslations("invoices");

  return (
    <div className="bg-surface-container rounded-xl p-6">
      <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
        <div className="flex items-center gap-2">
          <h2 className="font-headline text-lg font-semibold text-on-surface">
            {t("lineItems")} <span className="text-tertiary">*</span>
          </h2>
          {items.length === 0 && <ItemRequiredHint attempted={attempted} />}
        </div>
        <label
          htmlFor="usesInclusiveTax"
          className="flex items-center gap-2 text-sm text-on-surface-variant"
        >
          <Checkbox
            id="usesInclusiveTax"
            checked={inclusive}
            onCheckedChange={(v) => onInclusive(v === true)}
          />
          {t("inclusiveTax")}
        </label>
      </div>
      <LineItemsBuilder
        items={items}
        onChange={onChange}
        products={products}
        defaultTaxRate={defaultTaxRate}
        usesInclusiveTax={inclusive}
        currencyCode={currencyCode}
        footerTotals={{
          subtotal: Number(totals.subtotal),
          tax: Number(totals.taxAmount),
          total: Number(totals.total),
        }}
        lineErrors={lineErrors}
      />
    </div>
  );
}
