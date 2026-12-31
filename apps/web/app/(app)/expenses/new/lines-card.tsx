"use client";

import { useTranslations } from "next-intl";
import { CARD } from "@/app/(app)/documents/sale-detail-parts";
import { ReceiptNoticeBox } from "@/components/expenses/receipt-notice";
import { LineItemsBuilder } from "@/components/invoicing/line-items-builder";
import { Checkbox } from "@/components/ui/checkbox";
import type { LineFormErrors, saleFormFigures } from "@/lib/entities";
import { receiptNoticeOf } from "@/lib/expenses/receipt-notice";
import type { otherTaxFigures } from "@/lib/invoicing/client";
import type { BillFields } from "./form-values";
import { OtherTaxes } from "./other-taxes";
import type { BillReceipt } from "./use-bill-receipt";

interface Props {
  fields: BillFields;
  patch: (change: Partial<BillFields>) => void;
  receipt: BillReceipt;
  defaultTaxRate: string;
  totals: ReturnType<typeof saleFormFigures>["totals"];
  lineErrors: LineFormErrors | null;
  itemRequired: boolean;
  onInclusive: (inclusive: boolean) => void;
  /** Null when the bill has no tax beside VAT. */
  otherTaxes: ReturnType<typeof otherTaxFigures>;
}

/** Where the form differs from the amounts printed on the read document. */
function Notice({ fields, receipt }: Pick<Props, "fields" | "receipt">) {
  const p = receipt.printed;
  // Hidden once the currency is changed: the printed amounts are in the document's own.
  const sameCurrency =
    !p?.currency ||
    p.currency.toUpperCase() === fields.currencyCode.toUpperCase();
  if (!p || !sameCurrency) return null;
  const notice = receiptNoticeOf({
    currency: fields.currencyCode,
    items: fields.items,
    usesInclusiveTax: fields.usesInclusiveTax,
    totalAmount: p.totalAmount,
    vatAmount: p.vatAmount,
    linesRead: p.linesRead,
    refusedDismissed: p.refusedDismissed,
  });
  if (!notice) return null;
  return (
    <ReceiptNoticeBox
      notice={notice}
      currencyCode={fields.currencyCode}
      onDismissRefused={receipt.dismissRefused}
    />
  );
}

/** The lines of an expense whose amounts are computed from them. */
export function LinesCard(props: Props) {
  const { fields, patch, receipt, defaultTaxRate, totals } = props;
  const t = useTranslations("expenses");
  return (
    <div className={CARD}>
      <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
        <div className="flex items-center gap-2">
          <h2 className="font-headline text-lg font-semibold text-on-surface">
            {t("lineItems")} <span className="text-tertiary">*</span>
          </h2>
          {fields.items.length === 0 && (
            <p
              role={props.itemRequired ? "alert" : undefined}
              tabIndex={props.itemRequired ? -1 : undefined}
              data-invalid={props.itemRequired ? "" : undefined}
              className={
                props.itemRequired
                  ? "text-sm text-error outline-none"
                  : "text-sm text-on-surface/50"
              }
            >
              {t("itemRequired")}
            </p>
          )}
        </div>
        <label
          htmlFor="usesInclusiveTax"
          className="flex items-center gap-2 text-sm text-on-surface-variant"
        >
          <Checkbox
            id="usesInclusiveTax"
            checked={fields.usesInclusiveTax}
            onCheckedChange={(v) => props.onInclusive(v === true)}
          />
          {t("inclusiveTax")}
        </label>
      </div>
      <Notice fields={fields} receipt={receipt} />
      <LineItemsBuilder
        items={fields.items}
        onChange={(items) => patch({ items })}
        products={[]}
        defaultTaxRate={defaultTaxRate}
        usesInclusiveTax={fields.usesInclusiveTax}
        currencyCode={fields.currencyCode}
        priceDecimals={6}
        previewIds={receipt.previewLines}
        onItemEdit={receipt.releaseLine}
        showDescription={false}
        lineErrors={props.lineErrors}
        // Stored amounts stay on screen until a line is edited.
        recalcOnMount={false}
        footerTotals={{
          subtotal: Number(totals.subtotal),
          tax: Number(totals.taxAmount),
          total: Number(totals.total),
        }}
        emptyRateHint={{
          message: (id) =>
            receipt.printed?.unratedIds.has(id)
              ? t("rateMissing")
              : t("rateEmpty"),
          useLabel: t("rateUseDefault", { rate: defaultTaxRate }),
          noVatLabel: t("rateNone"),
        }}
      />
      {props.otherTaxes && (
        <OtherTaxes
          figures={props.otherTaxes}
          currencyCode={fields.currencyCode}
        />
      )}
    </div>
  );
}
