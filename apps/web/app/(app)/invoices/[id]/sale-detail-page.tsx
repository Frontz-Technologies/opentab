import { notFound } from "next/navigation";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { can } from "@/lib/permissions";
import { enabledIntegrations, getCountryProvider } from "@/lib/country";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { COUNTRY_INTEGRATION_SUBMISSION_STATUS } from "@opentab/db/schema";
import type { SessionContext } from "@/lib/session";
import { loadSale } from "../sale-load";
import { MydataQr } from "./mydata-qr";
import { SaleDetailView } from "./sale-detail-view";

/** The invoice page read from `document`; 404 for an id the capability does not give back. */
export async function SaleDetailPage({
  id,
  session,
}: {
  id: string;
  session: SessionContext;
}) {
  const sale = await loadSale(id);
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
