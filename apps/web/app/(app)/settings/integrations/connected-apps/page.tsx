import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { ConnectedAppsList } from "@/components/settings/connected-apps-list";
import { getSession } from "@/lib/session";
import {
  isMcpEnabled,
  listConnections,
  MCP_WRITE_SCOPE,
  OFFERED_SCOPES,
} from "@/lib/mcp";
import { inOrg } from "@/lib/tenancy";
import { contextForWeb } from "@/lib/web-context";
import { disconnectApp } from "./actions";

export default async function ConnectedAppsPage() {
  if (!isMcpEnabled()) notFound();
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("settingsConnectedApps");
  const tInt = await getTranslations("settingsIntegrations");
  const locale = await getLocale();
  const connections = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    (db) => listConnections(db, session.user.id),
    { readOnly: true },
  );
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
              permission: c.canSuggest ? t("maySuggest") : t("readOnly"),
            }))}
            labels={{
              empty: t("empty"),
              disconnect: t("disconnect"),
              disconnecting: t("disconnecting"),
              error: t("error"),
              // Only once an app can be asked for the write scope.
              changeHint: OFFERED_SCOPES.includes(MCP_WRITE_SCOPE)
                ? t("changeHint")
                : undefined,
            }}
            onDisconnect={disconnectApp}
          />
        </div>
      </main>
    </>
  );
}
