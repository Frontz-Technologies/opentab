import type { ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertCircle, ArrowLeft, Download, History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { saleState } from "@/lib/invoicing";
import { SALE_SCREENS, saleKindOf } from "../sale-screen";
import { SALE_COLORS, STATE_KEYS } from "../sale-state";
import type { SaleDetail } from "../sale-load";
import { SaleActionsBar } from "./sale-actions-bar";
import { SaleCopyActions } from "./sale-copy-actions";
import { SaleCreditSection } from "./sale-credit-section";
import {
  ALERT,
  CARD,
  SaleCopy,
  SaleLines,
  SalePayments,
} from "@/components/documents/sale-detail-parts";
import { CreditSource } from "../../credit-notes/[id]/credit-source";
import { QuoteActionsBar } from "../../quotes/[id]/quote-actions-bar";

/** The notice text of each notice the detail names; a word not here is not shown. */
export const NOTICE_KEYS = {
  counterparty_tax_id_missing: "noTaxIdNotice",
  valid_at_tax_authority: "validAtAuthority",
  maybe_valid_at_tax_authority: "maybeValidAtAuthority",
  credit_amount_unknown: "creditAmountUnknown",
  credit_partly_unlinked: "creditPartlyUnlinked",
} as const;

/** The stored address, field by field in reading order: the database keeps the keys in its own order. */
const ADDRESS_FIELDS = [
  "addressLine1",
  "addressLine2",
  "city",
  "postalCode",
  "region",
] as const;

/** The client and the dates; a draft shows the contact as it is today, an issued sale what it was issued to. A quote shows its valid-until day where an invoice shows its due date. */
function SaleParties({ sale }: { sale: SaleDetail }) {
  const t = useTranslations("invoices");
  const tQuotes = useTranslations("quotes");
  const draft = sale.status === "draft";
  const preview = sale.contactPreview;
  const taxId = preview?.counterpartyTaxId ?? sale.counterpartyTaxId;
  const details = preview?.counterpartyDetails ?? sale.counterpartyDetails;
  const quote = sale.kind === "quote";
  const dates = [
    [t("issueDate"), sale.issueDate],
    [
      quote ? tQuotes("validUntil") : t("dueDate"),
      quote ? sale.validUntil : sale.dueDate,
    ],
    [t("currency"), sale.currencyCode],
  ] as const;
  return (
    <div className={`${CARD} grid grid-cols-1 sm:grid-cols-2 gap-6`}>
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
            {ADDRESS_FIELDS.map((f) => details[f])
              .filter(Boolean)
              .join(", ")}
          </p>
        )}
      </div>
      <div className="space-y-2 text-sm">
        {dates.map(
          ([label, value]) =>
            value && (
              <div key={label}>
                <span className="font-label text-on-surface/60">{label}:</span>{" "}
                <span className="text-on-surface whitespace-nowrap">
                  {value}
                </span>
              </div>
            ),
        )}
      </div>
    </div>
  );
}

/** An invoice or credit note read from `document`: the client, lines, totals, payments, credit notes and the state at the tax authority. */
export function SaleDetailView({
  sale,
  baseCurrency,
  sendsToTaxAuthority,
  qr,
  canWrite = false,
  today = "",
}: {
  sale: SaleDetail;
  baseCurrency: string;
  sendsToTaxAuthority: boolean;
  qr: ReactNode;
  /** The signed-in role may change books; the server refuses anyway. */
  canWrite?: boolean;
  /** The organisation's day. */
  today?: string;
}) {
  const t = useTranslations("invoices");
  const tSaleErrors = useTranslations("saleErrors");
  const screen = SALE_SCREENS[saleKindOf(sale.kind)];
  const tk = useTranslations(screen.texts);
  const external = sale.issuer === "external";
  const quote = sale.kind === "quote";
  const state = saleState(sale);
  const link = buttonVariants({ variant: "outline", size: "sm" });
  const notices = sale.notices.flatMap((n) =>
    n in NOTICE_KEYS ? [NOTICE_KEYS[n as keyof typeof NOTICE_KEYS]] : [],
  );
  // An issued invoice keeps the tax ID it was issued with, whatever the client has now.
  const noTaxId = (key: string) =>
    key === "noTaxIdNotice" && sale.status !== "draft"
      ? "issuedNoTaxIdNotice"
      : key;
  const notes = [
    [t("notes"), sale.notes],
    [t("terms"), sale.terms],
  ] as const;

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href={screen.path}
            className="text-on-surface/50 hover:text-on-surface transition-colors"
          >
            <ArrowLeft className="h-6 w-6" />
          </Link>
          <h1 className="font-headline text-2xl font-bold text-on-surface">
            {sale.number ?? tk("draftHeading")}
          </h1>
          <Badge className={SALE_COLORS[state]} variant="outline">
            {tk(STATE_KEYS[state])}
          </Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          {quote ? (
            <QuoteActionsBar sale={sale} canWrite={canWrite} />
          ) : (
            <>
              <SaleActionsBar
                sale={sale}
                canWrite={canWrite}
                baseCurrency={baseCurrency}
                today={today}
                sendsToTaxAuthority={sendsToTaxAuthority}
              />
              {(!external || sale.origin === "import") && (
                <a
                  href={`${screen.api}/${sale.id}/pdf`}
                  target="_blank"
                  rel="noreferrer"
                  className={link}
                >
                  <Download className="h-4 w-4 mr-1" />
                  {t("downloadPdf")}
                </a>
              )}
              <a
                href={`${screen.api}/${sale.id}/activity.csv`}
                target="_blank"
                rel="noreferrer"
                className={link}
              >
                <History className="h-4 w-4 mr-1" />
                {t("downloadActivityCsv")}
              </a>
            </>
          )}
        </div>
      </div>

      {external && (
        <p className="text-sm text-on-surface/60">
          {sale.kind === "credit_note"
            ? tSaleErrors("issuedElsewhere")
            : t("issuedElsewhereNote")}
        </p>
      )}
      {notices.map(noTaxId).map((key) => (
        <div key={key} role="alert" className={ALERT}>
          <AlertCircle className="h-4 w-4" />
          <span>{tk(key)}</span>
        </div>
      ))}

      <SaleParties sale={sale} />
      {sale.kind === "credit_note" && <CreditSource sale={sale} />}
      <SaleLines sale={sale} baseCurrency={baseCurrency} />
      {!quote && <SalePayments sale={sale} canWrite={canWrite} />}
      {!quote && <SaleCreditSection sale={sale} />}

      {(sale.notes || sale.terms) && (
        <div className={`${CARD} space-y-4`}>
          {notes.map(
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

      {!quote && (
        <SaleCopy
          sale={sale}
          sendsToTaxAuthority={sendsToTaxAuthority}
          qr={qr}
        />
      )}
      {!quote && canWrite && <SaleCopyActions sale={sale} />}
    </div>
  );
}
