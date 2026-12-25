import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertCircle, ArrowLeft, Download, History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { MoneyDisplay } from "@/components/ui/money-display";
import { MoneyWithBase } from "@/components/ui/money-with-base";
import { NumberDisplay } from "@/components/ui/number-display";
import { saleState } from "@/lib/invoicing/sale-row";
import { SALE_COLORS } from "../sale-list";
import type { SaleDetail } from "../sale-load";
import { SaleCreditSection } from "./sale-credit-section";

/** The `invoices` text of each notice the detail names; a word not here is not shown. */
export const NOTICE_KEYS = {
  counterparty_tax_id_missing: "noTaxIdNotice",
  valid_at_tax_authority: "validAtAuthority",
  maybe_valid_at_tax_authority: "maybeValidAtAuthority",
  credit_amount_unknown: "creditAmountUnknown",
  credit_partly_unlinked: "creditPartlyUnlinked",
} as const;

const STATE_KEYS = {
  draft: "statusDraft",
  published: "statusPublished",
  sent: "statusSent",
  paid: "statusPaid",
  cancelled: "statusCancelled",
} as const;

const COPY_KEYS: Record<string, string> = {
  confirmed: "mydataConfirmed",
  pending: "mydataPending",
  submitted: "mydataPending",
  retry_scheduled: "mydataPending",
  cancelling: "mydataPending",
  cancelled: "mydataCancelled",
  stated: "mydataStated",
};

const card = "bg-surface-container rounded-xl p-6";
const alert =
  "rounded-lg bg-error/10 px-3 py-2 text-xs text-error flex items-start gap-2";

/** An invoice read from `document`: the client, lines, totals, payments, credit notes and the state at the tax authority. */
export function SaleDetailView({
  sale,
  baseCurrency,
  sendsToTaxAuthority,
  qr,
}: {
  sale: SaleDetail;
  baseCurrency: string;
  sendsToTaxAuthority: boolean;
  qr: ReactNode;
}) {
  const t = useTranslations("invoices");
  const cur = sale.currencyCode;
  const draft = sale.status === "draft";
  const external = sale.issuer === "external";
  const preview = sale.contactPreview;
  const taxId = preview?.counterpartyTaxId ?? sale.counterpartyTaxId;
  const details = preview?.counterpartyDetails ?? sale.counterpartyDetails;
  const copy =
    sale.submissions.find((s) => s.integration === "mydata" && s.current) ??
    sale.submissions.find((s) => s.integration === "mydata");
  const copyWord = copy
    ? copy.unclear && copy.status !== "confirmed" && copy.status !== "stated"
      ? "unclear"
      : copy.status
    : sale.sentAt && sale.status === "issued"
      ? "pending"
      : null;
  const copyKey =
    copyWord === "unclear"
      ? "mydataUnclear"
      : (COPY_KEYS[copyWord ?? ""] ?? "mydataFailed");
  const state = saleState(sale);
  const link = buttonVariants({ variant: "outline", size: "sm" });
  const notices = sale.notices.flatMap((n) =>
    n in NOTICE_KEYS ? [NOTICE_KEYS[n as keyof typeof NOTICE_KEYS]] : [],
  );
  const th = "px-2 py-2 font-label text-sm text-on-surface/60";
  const sum = (label: string, node: ReactNode) => (
    <div className="flex justify-between text-on-surface/60">
      <span>{label}</span>
      <span className="font-mono">{node}</span>
    </div>
  );

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/invoices"
            className="text-on-surface/50 hover:text-on-surface transition-colors"
          >
            <ArrowLeft className="h-6 w-6" />
          </Link>
          <h1 className="font-headline text-2xl font-bold text-on-surface">
            {sale.number ?? t("draftHeading")}
          </h1>
          <Badge className={SALE_COLORS[state]} variant="outline">
            {t(STATE_KEYS[state])}
          </Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          {!external && (
            <a
              href={`/api/invoices/${sale.id}/pdf`}
              target="_blank"
              rel="noreferrer"
              className={link}
            >
              <Download className="h-4 w-4 mr-1" />
              {t("downloadPdf")}
            </a>
          )}
          <a
            href={`/api/invoices/${sale.id}/activity.csv`}
            target="_blank"
            rel="noreferrer"
            className={link}
          >
            <History className="h-4 w-4 mr-1" />
            {t("downloadActivityCsv")}
          </a>
        </div>
      </div>

      {external && (
        <p className="text-sm text-on-surface/60">{t("issuedElsewhereNote")}</p>
      )}
      {notices.map((key) => (
        <div key={key} role="alert" className={alert}>
          <AlertCircle className="h-4 w-4" />
          <span>{t(key)}</span>
        </div>
      ))}

      <div className={`${card} grid grid-cols-1 sm:grid-cols-2 gap-6`}>
        <div>
          <h3 className="font-label text-sm text-on-surface/60 mb-1">
            {t("client")}
          </h3>
          <p className="text-on-surface font-medium">
            {draft
              ? sale.contactName
              : (sale.counterpartyName ?? sale.contactName)}
          </p>
          {sale.contactEmail && (
            <p className="text-on-surface/60 text-sm break-all">
              {sale.contactEmail}
            </p>
          )}
          {taxId && (
            <p className="text-on-surface/60 text-sm font-mono">{taxId}</p>
          )}
          {details && (
            <p className="text-on-surface/60 text-sm">
              {Object.values(details).filter(Boolean).join(", ")}
            </p>
          )}
        </div>
        <div className="space-y-2 text-sm">
          {(
            [
              [t("issueDate"), sale.issueDate],
              [t("dueDate"), sale.dueDate],
              [t("currency"), cur],
            ] as const
          ).map(
            ([label, value]) =>
              value && (
                <div key={label}>
                  <span className="font-label text-on-surface/60">
                    {label}:
                  </span>{" "}
                  <span className="text-on-surface whitespace-nowrap">
                    {value}
                  </span>
                </div>
              ),
          )}
        </div>
      </div>

      <div className={`${card} overflow-x-auto`}>
        <h3 className="font-headline text-lg font-semibold text-on-surface mb-4">
          {t("lineItems")}
        </h3>
        <table className="w-full">
          <thead>
            <tr className="border-b border-on-surface/10">
              <th className={`text-left ${th}`}>{t("itemName")}</th>
              <th className={`text-right ${th}`}>{t("quantity")}</th>
              <th className={`text-right ${th}`}>{t("unitPrice")}</th>
              <th className={`text-right ${th}`}>{t("taxRate")}</th>
              <th className={`text-right ${th}`}>{t("lineTotal")}</th>
            </tr>
          </thead>
          <tbody>
            {sale.lines.map((l) => (
              <tr key={l.id} className="border-b border-on-surface/5">
                <td className="px-2 py-3">
                  <p className="text-on-surface text-sm font-medium">
                    {l.name}
                  </p>
                  {l.description && (
                    <p className="text-on-surface/50 text-xs">
                      {l.description}
                    </p>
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
            {sum(
              t("subtotal"),
              <MoneyDisplay
                amount={sale.totals.taxExclusiveTotal}
                currencyCode={cur}
              />,
            )}
            {sum(
              t("taxAmount"),
              <MoneyDisplay amount={sale.totals.vatTotal} currencyCode={cur} />,
            )}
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

      {sale.payments.length > 0 && (
        <div className={card}>
          <h3 className="font-headline text-lg font-semibold text-on-surface mb-4">
            {t("paymentsTitle")}
          </h3>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-on-surface/10">
                <th className={`text-left ${th}`}>{t("paymentDate")}</th>
                <th className={`text-right ${th}`}>{t("paymentAmount")}</th>
                <th className={`text-left ${th}`} />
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
                    <MoneyDisplay
                      amount={p.amount}
                      currencyCode={p.currencyCode}
                    />
                  </td>
                  <td className="px-2 py-2 no-underline">
                    {p.voidedAt && t("paymentCancelled")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <SaleCreditSection sale={sale} />

      {(sale.notes || sale.terms) && (
        <div className={`${card} space-y-4`}>
          {(
            [
              [t("notes"), sale.notes],
              [t("terms"), sale.terms],
            ] as const
          ).map(
            ([label, value]) =>
              value && (
                <div key={label}>
                  <h3 className="font-label text-sm text-on-surface/60 mb-1">
                    {label}
                  </h3>
                  <p className="text-on-surface text-sm whitespace-pre-wrap">
                    {value}
                  </p>
                </div>
              ),
          )}
        </div>
      )}

      {!sendsToTaxAuthority &&
        copy?.status === "confirmed" &&
        copy.externalId && (
          <p className="text-sm text-on-surface/60">
            {t("mydataReported")}{" "}
            <span className="font-mono text-on-surface">{copy.externalId}</span>
          </p>
        )}

      {sale.status === "void" && copy?.unclear && (
        <div role="alert" className={alert}>
          <AlertCircle className="h-4 w-4" />
          <span>{t("cancelledMaybeSent")}</span>
        </div>
      )}

      {sendsToTaxAuthority && copyWord && (
        <div className={`${card} space-y-4`}>
          <div className="flex items-center justify-between">
            <h3 className="font-headline text-lg font-semibold text-on-surface">
              myDATA
            </h3>
            <Badge variant="outline">{t(copyKey)}</Badge>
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
    </div>
  );
}
