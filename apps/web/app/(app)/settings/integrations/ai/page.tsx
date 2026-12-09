import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { AiSettingsForm } from "@/components/settings/ai-settings-form";
import { AiPrivacyNotice } from "@/components/settings/ai-privacy-notice";
import { getSession } from "@/lib/session";
import { getAiSettings, getModelCapabilities } from "@/lib/ai/settings";
import {
  AI_PRESETS,
  findPresetByUrl,
  getEnvAiApiKey,
  getEnvAiBaseUrl,
  isStoredBaseUrlRejected,
} from "@/lib/ai";

export default async function AiIntegrationPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  if (session.role !== "owner" && session.role !== "admin") {
    redirect("/settings/integrations");
  }

  const t = await getTranslations("settingsAi");
  const tInt = await getTranslations("settingsIntegrations");
  const settings = await getAiSettings(session.org.id);

  // Capabilities are checked against the extraction model since that's
  // the surface that needs vision/file capability detection (receipt
  // OCR). Skip the lookup when no extraction model is configured.
  const extractionModel =
    process.env.AI_MODEL_EXTRACTION ?? settings?.extractionModel ?? null;
  // A deployment key or base URL fixes the endpoint; otherwise it is the
  // org's own value. No value means the default provider.
  const keyFromEnv = Boolean(getEnvAiApiKey());
  const deploymentBaseUrl = getEnvAiBaseUrl() ?? null;
  const baseUrlFromEnv = keyFromEnv || deploymentBaseUrl !== null;
  const effectiveBaseUrl = baseUrlFromEnv
    ? deploymentBaseUrl
    : (settings?.baseUrl ?? null);
  const capabilities = extractionModel
    ? await getModelCapabilities(extractionModel, effectiveBaseUrl)
    : null;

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
          orgId={session.org.id}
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
          baseUrlRejected={await isStoredBaseUrlRejected(settings?.baseUrl)}
        />
        <AiPrivacyNotice keyFromEnv={keyFromEnv} showEuHint={!baseUrlFromEnv} />
      </main>
    </>
  );
}
