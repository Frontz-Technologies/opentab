import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { creditFormStart } from "@/lib/invoicing/client";
import { can } from "@/lib/permissions";
import type { SessionContext } from "@/lib/session";
import { creditBlock, creditLeft } from "../../invoices/sale-credit";
import { loadSale } from "../../invoices/sale-load";
import type { CreditInvoice } from "./sale-credit-details";
import { SaleCreditForm } from "./sale-credit-form";

const linkClass =
  "inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90";

/** The new credit note page read from `document`: the form over one invoice, or why it cannot be credited. */
export async function SaleCreditPage({
  session,
  invoiceId,
}: {
  session: SessionContext;
  invoiceId?: string;
}) {
  // Someone who may only write elsewhere does not make credit notes here.
  if (!can(session.role, "books.write")) redirect("/credit-notes");

  const t = await getTranslations("creditNotes");
  const header = (
    <PageHeader
      heading={t("addCreditNote")}
      userName={session.user.name}
      userEmail={session.user.email}
    />
  );

  if (!invoiceId) {
    return (
      <>
        {header}
        <div className="p-6 space-y-6">
          <p className="text-on-surface-variant">{t("chooseInvoice")}</p>
          <Link href="/invoices" className={linkClass}>
            {t("openInvoices")}
          </Link>
        </div>
      </>
    );
  }

  const sale = await loadSale(invoiceId);
  if (!sale) notFound();

  const block = creditBlock(sale);
  if (block) {
    const te = await getTranslations("saleErrors");
    const ti = await getTranslations("invoices");
    const text =
      block === "draft"
        ? t("creditDraft")
        : block === "void"
          ? te("creditTargetVoid")
          : block === "external"
            ? te("issuedElsewhere")
            : t("creditErrors.CREDIT_FULLY_CREDITED");
    return (
      <>
        {header}
        <div className="p-6 space-y-6">
          <p className="text-on-surface-variant">{text}</p>
          <Link href={`/invoices/${sale.id}`} className={linkClass}>
            {sale.number ?? ti("title")}
          </Link>
        </div>
      </>
    );
  }

  const invoice: CreditInvoice = {
    id: sale.id,
    number: sale.number,
    contactId: sale.contactId ?? "",
    clientName: sale.counterpartyName ?? sale.contactName ?? "",
    currencyCode: sale.currencyCode,
    exchangeRate: sale.exchangeRate,
    pricesIncludeTax: sale.pricesIncludeTax,
    total: sale.totals.payableTotal,
    credited: sale.credited,
    left: creditLeft(sale),
    foreign: sale.currencyCode !== session.org.defaultCurrency,
  };
  const today = todayFor(await contextForWeb());

  return (
    <>
      {header}
      <div className="p-6">
        <SaleCreditForm
          invoice={invoice}
          baseCurrency={session.org.defaultCurrency}
          start={creditFormStart(sale)}
          today={today}
        />
      </div>
    </>
  );
}
