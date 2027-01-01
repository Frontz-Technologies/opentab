import type { ComponentProps } from "react";
import { can } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { MydataLoginState } from "@/lib/country";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { MyDataSettingsForm } from "./mydata-settings-form";
import { getMyDataCredentialsStatus } from "./actions";
import { SyncStatusCard } from "./sync-status-card";
import { MarkPaidPanel } from "./mark-paid-panel";
import { BulkHistory } from "./bulk-history";
import { getRecentBulkBatches } from "./sync-actions";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { getSyncStatus } from "@/lib/country/providers/gr/integrations/mydata";

type LoginProblem =
  "unreadableLogin" | "undecryptableLogin" | "unreadableLoginMember";

/** The sync status, or why the stored login does not work: never both. */
function SyncSection({
  login,
  say,
  ...card
}: ComponentProps<typeof SyncStatusCard> & {
  login: MydataLoginState;
  say: (key: LoginProblem) => string;
}) {
  if (login === "readable") {
    return (
      <div className="mb-6">
        <SyncStatusCard {...card} />
      </div>
    );
  }
  return (
    <p
      role="alert"
      className="rounded-2xl bg-error/10 p-4 text-sm text-error mb-6"
    >
      {say(card.canManage ? `${login}Login` : "unreadableLoginMember")}
    </p>
  );
}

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
  const tCommon = await getTranslations("common");
  // Connected means enabled (active credential), not just a stored row: an
  // inactive credential shows the setup form and no sync status or controls.
  const result = await getMyDataCredentialsStatus();
  // Only `data: null` (no row) means not connected. A failed read must not show
  // the setup form: saving it would replace the stored login.
  if (!result.ok)
    throw new Error(`Could not read the myDATA login: ${result.error.code}`);
  const stored = result.data;
  const enabled = stored?.enabled ?? false;
  const credentials = enabled ? stored : null;
  const status = await getSyncStatus(session.org.id);
  const sendingOn = isDirectSubmissionEnabled();
  const canManage = can(session.role, "settings.manage");
  const today = canManage ? todayFor(await contextForWeb()) : "";

  const recent = credentials && canManage ? await getRecentBulkBatches() : null;
  const batches = recent?.ok ? recent.data.batches : [];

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
        {!sendingOn && (
          <p
            role="status"
            className="rounded-2xl bg-surface-container-low p-4 text-sm text-on-surface-variant mb-6"
          >
            {t("sendingOff")}
          </p>
        )}
        {credentials && (
          <SyncSection
            login={credentials.login}
            say={(key) => t(key)}
            status={status}
            environment={credentials.environment}
            canManage={canManage}
            today={today}
          />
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
            sendingOn={sendingOn}
            today={today}
          />
        )}
      </main>
    </>
  );
}
