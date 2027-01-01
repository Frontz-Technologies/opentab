import { inOrg } from "@/lib/tenancy";
import { can } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Bot, Coins, Mail, Plug, RefreshCw, Search } from "lucide-react";
import { isMcpEnabled, listConnections } from "@/lib/mcp";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { IntegrationCard } from "@/components/settings/integration-card";
import {
  enabledIntegrations,
  getCountryProvider,
  mydataLoginState,
} from "@/lib/country";
import { getAiSettings } from "@/lib/ai/settings";
import { getEnvAiApiKey } from "@/lib/ai";
import { getMailboxAccountView } from "@/lib/mailbox";
import { integrationDescription } from "./integration-description";
import { mailboxCardState } from "./mailbox/card-state";

export default async function IntegrationsPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("settingsIntegrations");
  const tFx = await getTranslations("settingsFx");
  const tBusinessLookup = await getTranslations("settingsBusinessLookup");
  const tMailbox = await getTranslations("settings.mailbox");
  const tNav = await getTranslations("nav");
  const isOwnerOrAdmin = can(session.role, "settings.manage");

  const provider = getCountryProvider(session.org.countryCode);
  const configurableIntegrations = provider.integrations.filter(
    (i) => i.settingsPage,
  );

  // The card shows "connected" when the deployment env supplies a key
  // (any feature gets a usable secret) or the per-org row is enabled.
  const aiKeyFromEnv = isOwnerOrAdmin && Boolean(getEnvAiApiKey());

  const orgId = session.org.id;
  const { configuredByKind, loginLost, aiSettings, mailbox, connectedApps } =
    await inOrg(
      { orgId, userId: session.user.id },
      async (db) => {
        const configuredByKind = new Set(
          configurableIntegrations.length > 0
            ? (await enabledIntegrations(db, session.org)).map((i) => i.kind)
            : [],
        );
        // A stored myDATA login that cannot be read is not shown as connected.
        const loginLost =
          configuredByKind.has("mydata") &&
          (await mydataLoginState(db, orgId)) !== "readable";
        if (loginLost) configuredByKind.delete("mydata");
        return {
          configuredByKind,
          loginLost,
          aiSettings: isOwnerOrAdmin ? await getAiSettings(orgId, db) : null,
          mailbox: isOwnerOrAdmin
            ? await getMailboxAccountView(orgId, db)
            : null,
          connectedApps: isMcpEnabled()
            ? await listConnections(db, session.user.id)
            : [],
        };
      },
      { readOnly: true },
    );
  const mailboxState = mailboxCardState(mailbox);

  const statusLabels = {
    connected: t("connected"),
    notConfigured: t("notConfigured"),
  };

  return (
    <>
      <PageHeader
        headingPrefix={tNav("settings")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main>
        <p className="text-sm text-on-surface/60 mb-8">{t("description")}</p>
        <div className="@container space-y-3">
          {configurableIntegrations.map((integration) => (
            <IntegrationCard
              key={integration.kind}
              icon={RefreshCw}
              name={integration.label}
              description={integrationDescription(t, integration) ?? ""}
              href={`/settings/integrations/${integration.settingsPage!.slug}`}
              status={
                configuredByKind.has(integration.kind)
                  ? "connected"
                  : "not_configured"
              }
              statusLabels={
                loginLost && integration.kind === "mydata"
                  ? { ...statusLabels, notConfigured: t("loginProblem") }
                  : statusLabels
              }
            />
          ))}
          {isOwnerOrAdmin && (
            <IntegrationCard
              icon={Bot}
              name={t("aiName")}
              description={t("aiDescription")}
              href="/settings/integrations/ai"
              status={
                aiKeyFromEnv || aiSettings?.enabled
                  ? "connected"
                  : "not_configured"
              }
              statusLabels={statusLabels}
            />
          )}
          {isOwnerOrAdmin && (
            <IntegrationCard
              icon={Mail}
              name={tMailbox("title")}
              description={tMailbox("cardDescription")}
              href="/settings/integrations/mailbox"
              status={
                mailboxState === "reading" ? "connected" : "not_configured"
              }
              statusLabels={{
                connected: tMailbox("card.reading"),
                notConfigured: tMailbox(
                  {
                    not_connected: "card.notConnected",
                    paused: "card.paused",
                    needs_attention: "card.needsAttention",
                    reading: "card.reading",
                  }[mailboxState],
                ),
              }}
            />
          )}
          {isMcpEnabled() && (
            <IntegrationCard
              icon={Plug}
              name={t("connectedAppsName")}
              description={t("connectedAppsDescription")}
              href="/settings/integrations/connected-apps"
              status={connectedApps.length > 0 ? "connected" : "not_configured"}
              statusLabels={statusLabels}
            />
          )}
          <IntegrationCard
            icon={Coins}
            name={tFx("title")}
            description={tFx("comingSoon")}
            href="/settings/integrations/fx"
            status="connected"
            statusLabels={statusLabels}
          />
          <IntegrationCard
            icon={Search}
            name={tBusinessLookup("title")}
            description={tBusinessLookup("cardDescription")}
            href="/settings/integrations/business-lookup"
            status="connected"
            statusLabels={statusLabels}
          />
        </div>
      </main>
    </>
  );
}
