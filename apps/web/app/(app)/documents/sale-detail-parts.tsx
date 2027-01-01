import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { MoneyDisplay } from "@/components/ui/money-display";
import { MoneyWithBase } from "@/components/ui/money-with-base";
import { NumberDisplay } from "@/components/ui/number-display";
import type { SaleDetail } from "@/app/(app)/invoices/sale-load";
import { copyOf } from "@/app/(app)/invoices/sale-copy";
import { retryErrorKey } from "@/app/(app)/invoices/[id]/send-error-keys";
import { vatExemptionByCode } from "@/lib/books/client";
import type { UnitCode } from "@/lib/books/client";
import { storedErrorsText } from "@opentab/country-kit";
import { VoidPaymentButton } from "./void-payment-button";

export const CARD = "bg-surface-container rounded-xl p-6";
export const ALERT =
  "rounded-lg bg-error/10 px-3 py-2 text-xs text-error flex items-start gap-2";
const TH = "px-2 py-2 font-label text-sm text-on-surface/60";

const COPY_KEYS: Record<string, string> = {
  confirmed: "mydataConfirmed",
  pending: "mydataPending",
  submitted: "mydataPending",
  retry_scheduled: "mydataPending",
  cancelling: "mydataPending",
  cancelled: "mydataCancelled",
  stated: "mydataStated",
};

/** The rate of the VAT on a line; the taxes come in no set order, and withholding has a rate too. */
const vatRate = (l: SaleDetail["lines"][number]) =>
  l.taxes.find((x) => x.taxType.toLowerCase() === "vat")?.rate;

const amount = (v: string) => Number(v) !== 0;

/** Why a line has no VAT, under its description: the name of the reason, then the text; a code that is not in the list as stored. */
function LineExemption({ line }: { line: SaleDetail["lines"][number] }) {
  const t = useTranslations("vatExemption");
  const tax = line.taxes.find((x) => x.taxType.toLowerCase() === "vat");
  if (!tax) return null;
  const known = vatExemptionByCode(tax.exemptionReasonCode);
  const text = [
    known ? t(`reason.${known.id}`) : tax.exemptionReasonCode,
    tax.exemptionReasonText,
  ]
    .filter(Boolean)
    .join(", ");
  if (!text) return null;
  return <p className="text-on-surface/50 text-xs">{text}</p>;
}

/** The lines and the totals. */
export function SaleLines({
  sale,
  baseCurrency,
}: {
  sale: SaleDetail;
  baseCurrency: string;
}) {
  const t = useTranslations("invoices");
  const units = useTranslations("products.unitCodes");
  const cur = sale.currencyCode;
  const sum = (label: string, amount: string) => (
    <div className="flex justify-between text-on-surface/60">
      <span>{label}</span>
      <span className="font-mono">
        <MoneyDisplay amount={amount} currencyCode={cur} />
      </span>
    </div>
  );
  return (
    <div className={`${CARD} overflow-x-auto`}>
      <h3 className="font-headline text-lg font-semibold text-on-surface mb-4">
        {t("lineItems")}
      </h3>
      <table className="w-full">
        <thead>
          <tr className="border-b border-on-surface/10">
            <th className={`text-left ${TH}`}>{t("itemName")}</th>
            <th className={`text-right ${TH}`}>{t("quantity")}</th>
            <th className={`text-right ${TH}`}>{t("unitPrice")}</th>
            <th className={`text-right ${TH}`}>{t("taxRate")}</th>
            <th className={`text-right ${TH}`}>{t("lineTotal")}</th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((l) => (
            <tr key={l.id} className="border-b border-on-surface/5">
              <td className="px-2 py-3">
                <p className="text-on-surface text-sm font-medium">{l.name}</p>
                {l.description && (
                  <p className="text-on-surface/50 text-xs">{l.description}</p>
                )}
                <LineExemption line={l} />
              </td>
              <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                <NumberDisplay value={l.quantity} />{" "}
                {l.unitCode && units(l.unitCode as UnitCode)}
              </td>
              <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                <MoneyDisplay
                  amount={l.unitPrice}
                  currencyCode={cur}
                  unitPrice
                />
              </td>
              <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                {vatRate(l) != null && (
                  <>
                    <NumberDisplay value={vatRate(l)!} />%
                  </>
                )}
              </td>
              <td className="px-2 py-3 text-right text-sm font-mono text-on-surface font-medium">
                <MoneyDisplay amount={l.netAmount} currencyCode={cur} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex justify-end mt-4">
        <div className="w-64 space-y-1 text-sm">
          {sum(t("subtotal"), sale.totals.taxExclusiveTotal)}
          {sum(t("taxAmount"), sale.totals.vatTotal)}
          {amount(sale.totals.withholdingTotal) &&
            sum(t("withholdingLabel"), sale.totals.withholdingTotal)}
          {amount(sale.totals.otherTaxTotal) &&
            sum(t("otherTaxLabel"), sale.totals.otherTaxTotal)}
          <div className="flex justify-between text-on-surface font-semibold border-t border-on-surface/10 pt-1">
            <span>{t("totalAmount")}</span>
            <MoneyWithBase
              amount={sale.totals.taxInclusiveTotal}
              currencyCode={cur}
              exchangeRate={sale.exchangeRate}
              baseCurrency={baseCurrency}
              className="font-mono"
            />
          </div>
          {sale.totals.payableTotal !== sale.totals.taxInclusiveTotal &&
            sum(t("payableLabel"), sale.totals.payableTotal)}
          {amount(sale.totals.paidTotal) &&
            sum(t("paidLabel"), sale.totals.paidTotal)}
          {sale.openBalance !== null &&
            (amount(sale.totals.paidTotal) ||
              sale.openBalance !== sale.totals.payableTotal) && (
              <div className="flex justify-between text-on-surface font-semibold">
                <span>{t("openBalanceLabel")}</span>
                <span className="font-mono">
                  <MoneyDisplay amount={sale.openBalance} currencyCode={cur} />
                </span>
              </div>
            )}
        </div>
      </div>
    </div>
  );
}

const struck = (p: { voidedAt: string | null }) =>
  p.voidedAt ? "text-on-surface/40 line-through" : "";

/** Where a payment of an expense came from; the words of a file as plain text. */
function PaymentSource({
  payment,
}: {
  payment: SaleDetail["payments"][number];
}) {
  const t = useTranslations("expenses.proof");
  const { origin, proof, voidedAt } = payment;
  const from =
    origin === "record" ? "record" : origin === "file" ? "file" : "manual";
  return (
    <span
      data-testid="payment-source"
      className="mt-1 block text-xs text-on-surface/60 [overflow-wrap:anywhere]"
    >
      {t(from)}
      {proof && <span className="block">{t("quote", { quote: proof })}</span>}
      {voidedAt && from !== "manual" && (
        <span className="block">{t("undone")}</span>
      )}
    </span>
  );
}

/** The payments; a cancelled one is struck through and named. */
export function SalePayments({
  sale,
  canWrite = false,
  kind,
}: {
  sale: SaleDetail;
  canWrite?: boolean;
  kind?: "bill";
}) {
  const t = useTranslations("invoices");
  if (sale.payments.length === 0) return null;
  return (
    <div className={CARD}>
      <h3 className="font-headline text-lg font-semibold text-on-surface mb-4">
        {t("paymentsTitle")}
      </h3>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-on-surface/10">
            <th className={`text-left ${TH}`}>{t("paymentDate")}</th>
            <th className={`text-right ${TH}`}>{t("paymentAmount")}</th>
            <th className={`text-left ${TH}`} />
          </tr>
        </thead>
        <tbody>
          {sale.payments.map((p) => (
            <tr key={p.paymentId} className="border-b border-on-surface/5">
              <td className={`px-2 py-2 ${struck(p)}`}>
                {p.paidOn}
                {kind === "bill" && <PaymentSource payment={p} />}
              </td>
              <td className={`px-2 py-2 text-right font-mono ${struck(p)}`}>
                <MoneyDisplay amount={p.amount} currencyCode={p.currencyCode} />
              </td>
              <td className="px-2 py-2 text-on-surface/40">
                {p.voidedAt
                  ? t("paymentCancelled")
                  : canWrite && (
                      <VoidPaymentButton
                        paymentId={p.paymentId}
                        kind={kind}
                        automatic={kind === "bill" && p.origin !== "manual"}
                      />
                    )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Why the last send failed: the error code, or our own refusal before sending. */
function CopyError({
  errorCode,
  refusal,
}: {
  errorCode: string | null | undefined;
  refusal: string | null | undefined;
}) {
  const t = useTranslations("invoices");
  if (errorCode) {
    const key = retryErrorKey(errorCode);
    return (
      <p className="text-sm text-on-surface/60">
        {key ? t(key) : t("mydataFailedTooltip", { error: errorCode })}
      </p>
    );
  }
  if (refusal) {
    return (
      <p className="text-sm text-on-surface/60">
        {storedErrorsText(refusal, t)}
      </p>
    );
  }
  return null;
}

/** The state at the tax authority, from the attempt that counts; Pending while a send job waits and has no attempt yet. */
export function SaleCopy({
  sale,
  sendsToTaxAuthority,
  qr,
}: {
  sale: SaleDetail;
  sendsToTaxAuthority: boolean;
  qr: ReactNode;
}) {
  const t = useTranslations("invoices");
  const { copy, word } = copyOf(sale);
  const key =
    word === "unclear"
      ? "mydataUnclear"
      : (COPY_KEYS[word ?? ""] ?? "mydataFailed");
  const reported = !sendsToTaxAuthority && copy?.status === "confirmed";

  return (
    <>
      {reported && copy?.externalId && (
        <p className="text-sm text-on-surface/60">
          {t("mydataReported")}{" "}
          <span className="font-mono text-on-surface">{copy.externalId}</span>
        </p>
      )}
      {sendsToTaxAuthority && word && (
        <div className={`${CARD} space-y-4`}>
          <div className="flex items-center justify-between">
            <h3 className="font-headline text-lg font-semibold text-on-surface">
              myDATA
            </h3>
            <Badge variant="outline">{t(key)}</Badge>
          </div>
          {copy?.externalId && (
            <div>
              <span className="font-label text-sm text-on-surface/60">
                MARK:
              </span>{" "}
              <span className="text-on-surface text-sm font-mono">
                {copy.externalId}
              </span>
            </div>
          )}
          {key === "mydataFailed" && (
            <CopyError errorCode={copy?.errorCode} refusal={copy?.refusal} />
          )}
          {sale.typeCode && (
            <p className="text-sm text-on-surface/60">
              {t("mydataDocumentType")}: {sale.typeCode}
            </p>
          )}
          {copy?.status === "confirmed" && qr}
        </div>
      )}
    </>
  );
}
