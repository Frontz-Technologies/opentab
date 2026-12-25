import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { MoneyDisplay } from "@/components/ui/money-display";
import { MoneyWithBase } from "@/components/ui/money-with-base";
import { NumberDisplay } from "@/components/ui/number-display";
import type { SaleDetail } from "../sale-load";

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

/** The lines and the totals. */
export function SaleLines({
  sale,
  baseCurrency,
}: {
  sale: SaleDetail;
  baseCurrency: string;
}) {
  const t = useTranslations("invoices");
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
              </td>
              <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                <NumberDisplay value={l.quantity} /> {l.unitCode}
              </td>
              <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                <MoneyDisplay amount={l.unitPrice} currencyCode={cur} />
              </td>
              <td className="px-2 py-3 text-right text-sm font-mono text-on-surface/60">
                {l.taxes[0]?.rate != null && (
                  <>
                    <NumberDisplay value={l.taxes[0].rate} />%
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
        </div>
      </div>
    </div>
  );
}

/** The payments; a cancelled one is struck through and named. */
export function SalePayments({ sale }: { sale: SaleDetail }) {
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
            <tr
              key={p.paymentId}
              className={`border-b border-on-surface/5 ${p.voidedAt ? "text-on-surface/40 line-through" : ""}`}
            >
              <td className="px-2 py-2">{p.paidOn}</td>
              <td className="px-2 py-2 text-right font-mono">
                <MoneyDisplay amount={p.amount} currencyCode={p.currencyCode} />
              </td>
              <td className="px-2 py-2 no-underline">
                {p.voidedAt && t("paymentCancelled")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Copy = SaleDetail["submissions"][number];

/** The attempt that says what the tax authority holds, and the word for it. */
function copyOf(sale: SaleDetail): {
  copy: Copy | undefined;
  word: string | null;
} {
  const mine = sale.submissions.filter((s) => s.integration === "mydata");
  const copy = mine.find((s) => s.current) ?? mine[0];
  if (!copy) {
    const waiting = sale.sentAt && sale.status === "issued";
    return { copy, word: waiting ? "pending" : null };
  }
  const settled = copy.status === "confirmed" || copy.status === "stated";
  return { copy, word: copy.unclear && !settled ? "unclear" : copy.status };
}

/** The state at the tax authority, from the attempt that counts; Pending while the job has no attempt yet. */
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
      {sale.status === "void" && copy?.unclear && (
        <div role="alert" className={ALERT}>
          <AlertCircle className="h-4 w-4" />
          <span>{t("cancelledMaybeSent")}</span>
        </div>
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
          {copy?.status === "confirmed" && qr}
        </div>
      )}
    </>
  );
}
