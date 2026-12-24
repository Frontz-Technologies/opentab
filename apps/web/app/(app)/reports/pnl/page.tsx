import { getSession } from "@/lib/session";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { getCountryProvider } from "@/lib/country";
import { ReportsTabs } from "../reports-tabs";
import { unwrapResult } from "@/components/forms/unwrap-result";
import { resolveReportPeriod } from "../actions";
import { PnlClient } from "./pnl-client";

export default async function PnlPage() {
  const session = (await getSession())!;
  const t = await getTranslations("reports");
  const tNav = await getTranslations("nav");
  const provider = getCountryProvider(session.org.countryCode);

  // Default to the current month in the user's time zone
  const { start: startDate, end: endDate } = unwrapResult(
    await resolveReportPeriod("month"),
  );

  return (
    <>
      <PageHeader
        headingPrefix={tNav("reports")}
        heading={t("pnl")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="w-full px-8 py-8 max-w-7xl mx-auto">
        <ReportsTabs active="pnl" provider={provider} />
        <PnlClient
          defaultStart={startDate}
          defaultEnd={endDate}
          currency={session.org.defaultCurrency}
        />
      </main>
    </>
  );
}
