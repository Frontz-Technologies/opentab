import { can } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { AiSettingsForm } from "@/components/settings/ai-settings-form";
import { AiPrivacyNotice } from "@/components/settings/ai-privacy-notice";
import { getSession } from "@/lib/session";
import { getAiSettings } from "@/lib/ai/settings";
import {
  AI_PRESETS,
  findPresetByUrl,
  getEnvAiApiKey,
  getEnvAiBaseUrl,
  isStoredBaseUrlRejected,
  modelCapabilities,
} from "@/lib/ai";
import { inOrg } from "@/lib/tenancy";

export default async function AiIntegrationPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  if (!can(session.role, "settings.manage")) {
    redirect("/settings/integrations");
  }

  const t = await getTranslations("settingsAi");
  const tInt = await getTranslations("settingsIntegrations");
  const settings = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    (db) => getAiSettings(session.org.id, db),
    { readOnly: true },
  );

  // Chat needs tools; extraction needs pictures and files. Skip an unset model.
  const chatModel = process.env.AI_MODEL_CHAT || settings?.chatModel || null;
  const extractionModel =
    process.env.AI_MODEL_EXTRACTION || settings?.extractionModel || null;
  // A deployment key or base URL fixes the endpoint; otherwise it is the
  // org's own value. No value means the default provider.
  const keyFromEnv = Boolean(getEnvAiApiKey());
  const deploymentBaseUrl = getEnvAiBaseUrl() ?? null;
  const baseUrlFromEnv = keyFromEnv || deploymentBaseUrl !== null;
  const effectiveBaseUrl = baseUrlFromEnv
    ? deploymentBaseUrl
    : (settings?.baseUrl ?? null);
  const capabilities = {
    chat: chatModel
      ? await modelCapabilities(chatModel, effectiveBaseUrl)
      : null,
    extraction: extractionModel
      ? await modelCapabilities(extractionModel, effectiveBaseUrl)
      : null,
  };

  return (
    <>
      <PageHeader
        headingPrefix={tInt("title")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main>
        <p className="mb-8 text-sm text-on-surface/60">{t("description")}</p>
        <AiSettingsForm
          initialData={
            settings ?? {
              enabled: false,
              chatModel: null,
              extractionModel: null,
              apiKeyLast4: null,
              hasApiKey: false,
              receiptExtractionEnabled: true,
              apiKeyOverriddenByEnv: keyFromEnv,
              chatModelOverriddenByEnv: Boolean(process.env.AI_MODEL_CHAT),
              extractionModelOverriddenByEnv: Boolean(
                process.env.AI_MODEL_EXTRACTION,
              ),
              baseUrl: null,
              baseUrlOverriddenByEnv: baseUrlFromEnv,
            }
          }
          initialCapabilities={capabilities}
          presets={AI_PRESETS}
          initialPresetId={findPresetByUrl(effectiveBaseUrl).id}
          deploymentBaseUrl={deploymentBaseUrl}
          baseUrlRejected={await isStoredBaseUrlRejected(
            session.org.id,
            settings?.baseUrl,
          )}
        />
        <AiPrivacyNotice keyFromEnv={keyFromEnv} showEuHint={!baseUrlFromEnv} />
      </main>
    </>
  );
}
