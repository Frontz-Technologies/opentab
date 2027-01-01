import { notFound } from "next/navigation";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { can } from "@/lib/permissions";
import { enabledIntegrations, getCountryProvider } from "@/lib/country";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { COUNTRY_INTEGRATION_SUBMISSION_STATUS } from "@opentab/db/schema";
import type { SessionContext } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { loadSale } from "../sale-load";
import type { SaleKind } from "../sale-screen";
import { MydataQr } from "./mydata-qr";
import { SaleDetailView } from "./sale-detail-view";

/** The invoice or credit note page read from `document`; 404 for an id the capability does not give back. */
export async function SaleDetailPage({
  id,
  session,
  kind = "invoice",
}: {
  id: string;
  session: SessionContext;
  kind?: SaleKind;
}) {
  const sale = await loadSale(id, kind);
  if (!sale) notFound();
  const quote = kind === "quote";
  const hasMydata = getCountryProvider(
    session.org.countryCode,
  ).integrations.some((i) => i.kind === "mydata");
  const sends =
    !quote &&
    isDirectSubmissionEnabled() &&
    hasMydata &&
    (
      await inOrg(
        { orgId: session.org.id, userId: session.user.id },
        (db) => enabledIntegrations(db, session.org),
        { readOnly: true },
      )
    ).some((i) => i.kind === "mydata");
  const copy = quote
    ? undefined
    : sale.submissions.find((s) => s.integration === "mydata" && s.current);
  return (
    <SaleDetailView
      sale={sale}
      baseCurrency={session.org.defaultCurrency}
      canWrite={can(session.role, "books.write")}
      today={todayFor(await contextForWeb())}
      sendsToTaxAuthority={sends}
      qr={
        quote ? null : (
          <MydataQr
            qrUrl={copy?.qrUrl ?? null}
            status={
              copy?.status === "confirmed"
                ? COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED
                : null
            }
          />
        )
      }
    />
  );
}
