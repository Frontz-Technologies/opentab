import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { oauthClient } from "@opentab/db/schema";
import { inUser } from "@/lib/tenancy";
import { getSession } from "@/lib/session";
import { describeConsent, isMcpEnabled, MCP_WRITE_SCOPE } from "@/lib/mcp";
import { ConsentClient } from "./consent-client";

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Consent screen for an outside app (MCP client); 404 unless FEATURE_MCP on.
 * Reached only via the authorize redirect, which signs the request; a tampered
 * address fails server-side.
 */
export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  if (!isMcpEnabled()) notFound();
  const params = await searchParams;
  const session = await getSession();
  if (!session) redirect("/login");

  const clientId = first(params.client_id);
  const [client] = clientId
    ? await inUser(
        session.user.id,
        (db) =>
          db
            .select({
              name: oauthClient.name,
              redirectUris: oauthClient.redirectUris,
              disabled: oauthClient.disabled,
            })
            .from(oauthClient)
            .where(eq(oauthClient.clientId, clientId))
            .limit(1),
        { readOnly: true },
      )
    : [];

  const view = describeConsent(
    {
      clientId,
      redirectUri: first(params.redirect_uri),
      scope: first(params.scope),
    },
    client,
    session.role,
    session.user.isDemo === true,
  );

  const t = await getTranslations("mcpConsent");
  if (view.kind !== "ok") {
    const key = view.kind === "forbidden" ? "forbidden" : "invalid";
    return (
      <div className="bg-surface-container-low rounded-2xl p-6 sm:p-8">
        <h1 className="font-headline text-2xl font-bold text-on-surface mb-2">
          {t(`${key}Title`)}
        </h1>
        <p className="text-on-surface-variant">{t(`${key}Body`)}</p>
      </div>
    );
  }

  return (
    <ConsentClient
      clientName={view.clientName}
      clientHost={view.clientHost}
      redirectHost={view.redirectHost}
      canSuggest={view.canSuggest}
      scopes={view.scopes.filter((s) => s !== MCP_WRITE_SCOPE)}
      writeScope={
        view.scopes.includes(MCP_WRITE_SCOPE) ? MCP_WRITE_SCOPE : undefined
      }
    />
  );
}
