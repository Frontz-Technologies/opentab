import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { ConnectedAppsList } from "@/components/settings/connected-apps-list";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { isMcpEnabled, listConnections } from "@/lib/mcp";
import { contextForWeb } from "@/lib/capabilities";
import { disconnectApp } from "./actions";

export default async function ConnectedAppsPage() {
  if (!isMcpEnabled()) notFound();
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("settingsConnectedApps");
  const tInt = await getTranslations("settingsIntegrations");
  const locale = await getLocale();
  const connections = await listConnections(db, session.user.id);
  const ctx = await contextForWeb();
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: ctx.org.timeZone,
  });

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
              detail: t(c.hostVerified ? "since" : "sinceUnverified", {
                host: c.host,
                date: date.format(c.grantedAt),
              }),
            }))}
            labels={{
              empty: t("empty"),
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
