import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { ConnectedAppsList } from "@/components/settings/connected-apps-list";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { canUseMcp, isMcpEnabled, listConnections } from "@/lib/mcp";
import { disconnectApp } from "./actions";

export default async function ConnectedAppsPage() {
  if (!isMcpEnabled()) notFound();
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canUseMcp(session.role)) notFound();

  const t = await getTranslations("settingsConnectedApps");
  const tInt = await getTranslations("settingsIntegrations");
  const locale = await getLocale();
  const connections = await listConnections(db, session.user.id);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });

  return (
    <>
      <PageHeader
        headingPrefix={tInt("title")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main>
        <div className="max-w-2xl space-y-4">
          <p className="text-sm text-on-surface/60">{t("description")}</p>
          <ConnectedAppsList
            apps={connections.map((c) => ({
              clientId: c.clientId,
              name: c.name,
              host: c.host,
              grantedAt: date.format(c.grantedAt),
            }))}
            labels={{
              empty: t("empty"),
              since: t("since"),
              disconnect: t("disconnect"),
              disconnecting: t("disconnecting"),
              error: t("error"),
            }}
            onDisconnect={disconnectApp}
          />
        </div>
      </main>
    </>
  );
}
