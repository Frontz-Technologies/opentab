import { can } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { MyDataSettingsForm } from "./mydata-settings-form";
import { getMyDataCredentialsStatus, getMyDataSyncStatus } from "./actions";
import { SyncStatusCard } from "./sync-status-card";
import { MarkPaidPanel } from "./mark-paid-panel";
import { BulkHistory } from "./bulk-history";
import { getRecentBulkBatches } from "./sync-actions";
import { db } from "@/lib/db";
import { getToolContext, todayInZone } from "@/lib/tool-catalogue";

export default async function MyDataIntegrationPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const { getCountryProvider, enabledIntegrations } =
    await import("@/lib/country");
  const provider = getCountryProvider(session.org.countryCode);
  if (!provider.integrations.some((i) => i.kind === "mydata")) {
    redirect("/settings/integrations");
  }

  const t = await getTranslations("integrations.mydata");
  const tInt = await getTranslations("settingsIntegrations");
  const tCommon = await getTranslations("common");
  // Connected means enabled (active credential), not just a stored row: an
  // inactive credential shows the setup form and no sync status or controls.
  const stored = await getMyDataCredentialsStatus();
  const enabled = (await enabledIntegrations(db, session.org)).some(
    (i) => i.kind === "mydata",
  );
  const credentials = enabled ? stored : null;
  const status = await getMyDataSyncStatus();
  const canManage = can(session.role, "settings.manage");
  const today = canManage
    ? todayInZone(new Date(), (await getToolContext(session)).timeZone)
    : "";

  const recent = credentials && canManage ? await getRecentBulkBatches() : null;
  const batches = recent?.ok ? recent.batches : [];

  return (
    <>
      <PageHeader
        headingPrefix={tInt("title")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="px-6 py-6">
        <p className="text-on-surface/60 text-sm mb-8">{t("description")}</p>
        {credentials && (
          <div className="mb-6">
            <SyncStatusCard
              status={status}
              environment={credentials.environment}
              canManage={canManage}
            />
          </div>
        )}
        {credentials && canManage && (
          <div className="mb-6">
            <MarkPaidPanel
              today={today}
              currency={session.org.defaultCurrency}
            />
          </div>
        )}
        {credentials && canManage && (
          <div className="mb-6">
            <BulkHistory
              batches={batches}
              currency={session.org.defaultCurrency}
            />
          </div>
        )}
        {!canManage && (
          <p
            role="status"
            className="rounded-2xl bg-surface-container-low p-6 text-sm text-on-surface-variant"
          >
            {tCommon("noPermission")}
          </p>
        )}
        {canManage && (
          <MyDataSettingsForm
            credentials={stored}
            enabled={enabled}
            savedStartDate={status.startDate}
          />
        )}
      </main>
    </>
  );
}
