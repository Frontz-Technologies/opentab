import { notFound } from "next/navigation";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { can } from "@/lib/permissions";
import { enabledIntegrations, getCountryProvider } from "@/lib/country";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { COUNTRY_INTEGRATION_SUBMISSION_STATUS } from "@opentab/db/schema";
import type { SessionContext } from "@/lib/session";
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
  const hasMydata = getCountryProvider(
    session.org.countryCode,
  ).integrations.some((i) => i.kind === "mydata");
  const sends =
    isDirectSubmissionEnabled() &&
    hasMydata &&
    (await enabledIntegrations((await contextForWeb()).db, session.org)).some(
      (i) => i.kind === "mydata",
    );
  const copy = sale.submissions.find(
    (s) => s.integration === "mydata" && s.current,
  );
  return (
    <SaleDetailView
      sale={sale}
      baseCurrency={session.org.defaultCurrency}
      canWrite={can(session.role, "books.write")}
      today={todayFor(await contextForWeb())}
      sendsToTaxAuthority={sends}
      qr={
        <MydataQr
          qrUrl={copy?.qrUrl ?? null}
          status={
            copy?.status === "confirmed"
              ? COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED
              : null
          }
        />
      }
    />
  );
}
