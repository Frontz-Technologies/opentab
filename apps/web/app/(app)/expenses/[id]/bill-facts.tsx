import { getTranslations } from "next-intl/server";
import { CARD, ALERT } from "@/app/(app)/documents/sale-detail-parts";
import { MoneyDisplay } from "@/components/ui/money-display";
import { Money } from "@/lib/books";
import {
  CategoryPicker,
  type CategoryOption,
} from "../../documents/category-picker";
import type { BillDetail } from "./bill-load";
import { LockedNote } from "../new/locked-note";

/** What the reader of the page should know before the figures. */
export async function BillNotices({
  bill,
  locked,
  mismatch,
}: {
  bill: BillDetail;
  /** The total comes from a received record. */
  locked: boolean;
  mismatch: boolean;
}) {
  const t = await getTranslations("expenses");
  // Paid more than is owed after its credits: the rest is owed back.
  const back = new Money(bill.totals.paidTotal)
    .plus(bill.credited)
    .minus(bill.totals.payableTotal);
  const known = bill.notices.filter((n) => t.has(`notice.${n}`));
  return (
    <>
      {bill.status === "void" && (
        <p role="status" className={ALERT}>
          {t("voidedNote")}
        </p>
      )}
      {known.map((n) => (
        <p key={n} role="status" className={ALERT}>
          {t(`notice.${n}`)}
        </p>
      ))}
      {bill.status !== "void" &&
        back.gt(0) &&
        new Money(bill.credited).gt(0) && (
          <p role="status" className={ALERT}>
            {t.rich("toComeBack", {
              amount: () => (
                <MoneyDisplay
                  amount={back.toFixed(2)}
                  currencyCode={bill.currencyCode}
                />
              ),
            })}
          </p>
        )}
      {locked && bill.status !== "void" && <LockedNote mismatch={mismatch} />}
    </>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div>
      <span className="font-label text-sm text-on-surface/60">{label}:</span>{" "}
      <span className="text-on-surface text-sm">{value}</span>
    </div>
  );
}

/** Supplier, date, category, the supplier's number and where it came from. */
export async function BillFacts({
  bill,
  categories,
}: {
  bill: BillDetail;
  /** For a role that may change the category; absent: it is only shown. */
  categories?: CategoryOption[];
}) {
  const t = await getTranslations("expenses");
  const supplier = bill.contactName ?? bill.counterpartyName;
  return (
    <div className={`${CARD} space-y-4`}>
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="font-label text-sm text-on-surface/60 mb-1">
            {t("supplier")}
          </h3>
          <p className="text-on-surface font-medium">
            {supplier ?? t("noSupplier")}
          </p>
          {bill.counterpartyTaxId && (
            <p className="text-on-surface/60 text-sm font-mono">
              {bill.counterpartyTaxId}
            </p>
          )}
        </div>
        <div className="space-y-2">
          <Fact label={t("expenseDate")} value={bill.issueDate} />
          <Fact label={t("supplierInvoiceNumber")} value={bill.number} />
          <Fact
            label={t("source")}
            value={
              t.has(`origin.${bill.origin}`)
                ? t(`origin.${bill.origin}`)
                : bill.origin
            }
          />
          {categories ? (
            <div className="space-y-1">
              <p className="font-label text-sm text-on-surface/60">
                {t("category")}
              </p>
              <CategoryPicker
                key={bill.categoryId}
                expenseId={bill.id}
                kind={bill.kind as "bill" | "supplier_credit"}
                categories={categories}
                current={bill.categoryId ?? ""}
              />
            </div>
          ) : (
            <Fact label={t("category")} value={bill.categoryName} />
          )}
        </div>
      </div>
    </div>
  );
}
