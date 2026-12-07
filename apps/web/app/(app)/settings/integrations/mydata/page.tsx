import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { MyDataSettingsForm } from "./mydata-settings-form";
import { getMyDataCredentialsStatus, getMyDataSyncStatus } from "./actions";
import { SyncStatusCard } from "./sync-status-card";
import { MarkPaidPanel } from "./mark-paid-panel";
import { BulkHistory } from "./bulk-history";
import { listBulkBatches } from "@/lib/country/providers/gr/integrations/mydata";
import { getToolContext, todayInZone } from "@/lib/tool-catalogue";

export default async function MyDataIntegrationPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const { getCountryProvider } = await import("@/lib/country");
  const provider = getCountryProvider(session.org.countryCode);
  if (!provider.integrations.some((i) => i.kind === "mydata")) {
    redirect("/settings/integrations");
  }

  const t = await getTranslations("integrations.mydata");
  const tInt = await getTranslations("settingsIntegrations");
  const credentials = await getMyDataCredentialsStatus();
  const status = credentials ? await getMyDataSyncStatus() : null;
  const canManage = session.role === "owner" || session.role === "admin";
  const today = canManage
    ? todayInZone(new Date(), (await getToolContext(session)).timeZone)
    : "";

  const batches =
    credentials && canManage
      ? (await listBulkBatches(session.org.id)).map((b) => ({
          ...b,
          createdAt: b.createdAt.toISOString(),
        }))
      : [];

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
        {credentials && status && (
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
        <MyDataSettingsForm credentials={credentials} />
      </main>
    </>
  );
}
