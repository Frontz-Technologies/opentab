import "server-only";

import { eq } from "drizzle-orm";
import { aiSettings } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { decryptApiKey } from "./encryption";
import {
  getEnvAiApiKey,
  getEnvAiBaseUrl,
  getFeatureModel,
  type AiFeature,
} from "./features";
import { isPrivateBaseUrlAllowed, validateAiBaseUrl } from "./base-url";

// Server-only readers for the AI settings. They live outside the
// "use server" actions file so they are never exported as server actions
// (the secret reader returns the decrypted API key).

const log = createLogger("ai-settings");

// One-shot boot warning for operators upgrading from the older env
// surface. The old `OPENROUTER_MODEL` knob is no longer read — point
// them at the per-feature replacement so they don't sit confused with
// a stale env var that silently does nothing.
if (
  process.env.OPENROUTER_MODEL &&
  !process.env.AI_MODEL_CHAT &&
  !process.env.AI_MODEL_EXTRACTION
) {
  log.warn(
    "OPENROUTER_MODEL is no longer read; use AI_MODEL_CHAT or AI_MODEL_EXTRACTION (or set per-org models in /settings/integrations/ai)",
  );
}

export type AiSettingsPublic = {
  enabled: boolean;
  chatModel: string | null;
  extractionModel: string | null;
  apiKeyLast4: string | null;
  hasApiKey: boolean;
  receiptExtractionEnabled: boolean;
  apiKeyOverriddenByEnv: boolean;
  chatModelOverriddenByEnv: boolean;
  extractionModelOverriddenByEnv: boolean;
  baseUrl: string | null;
  baseUrlOverriddenByEnv: boolean;
};

export async function getAiSettingsRow(orgId: string) {
  const [settings] = await db
    .select()
    .from(aiSettings)
    .where(eq(aiSettings.orgId, orgId))
    .limit(1);

  return settings ?? null;
}

export async function getAiSettings(
  orgId: string,
): Promise<AiSettingsPublic | null> {
  const settings = await getAiSettingsRow(orgId);
  if (!settings) return null;

  return {
    enabled: settings.enabled,
    chatModel: settings.chatModel ?? null,
    extractionModel: settings.extractionModel ?? null,
    apiKeyLast4: settings.apiKeyLast4 ?? null,
    hasApiKey: Boolean(settings.apiKeyEncrypted),
    receiptExtractionEnabled: settings.receiptExtractionEnabled,
    apiKeyOverriddenByEnv: Boolean(getEnvAiApiKey()),
    chatModelOverriddenByEnv: Boolean(process.env.AI_MODEL_CHAT),
    extractionModelOverriddenByEnv: Boolean(process.env.AI_MODEL_EXTRACTION),
    baseUrl: settings.baseUrl ?? null,
    baseUrlOverriddenByEnv: isBaseUrlDeploymentControlled(),
  };
}

// A deployment-supplied key or base URL puts the endpoint in the operator's
// hands: the org's stored base URL is then neither used nor editable, so an
// org admin can never point the deployment key at a host of their choice.
export function isBaseUrlDeploymentControlled(): boolean {
  return Boolean(getEnvAiBaseUrl() || getEnvAiApiKey());
}

// Validates the endpoint again at use time (not only when saved), so a later
// env change or a stale row cannot route traffic to a rejected host.
async function resolveBaseUrl(
  orgId: string,
  storedBaseUrl: string | null | undefined,
): Promise<{ ok: true; baseUrl?: string } | { ok: false }> {
  const raw =
    getEnvAiBaseUrl() ??
    (isBaseUrlDeploymentControlled() ? undefined : storedBaseUrl);
  if (!raw) return { ok: true };

  const result = await validateAiBaseUrl(raw, {
    allowPrivate: isPrivateBaseUrlAllowed(),
  });
  if (!result.ok) {
    log.warn("AI base URL rejected at use time", {
      orgId,
      reason: result.reason,
    });
    return { ok: false };
  }
  return { ok: true, baseUrl: result.url };
}

/**
 * True when the org's saved base URL would be refused now (for example it was
 * saved while private addresses were allowed and the opt-in has since been
 * turned off). A deployment-controlled endpoint never uses the saved value.
 */
export async function isStoredBaseUrlRejected(
  storedBaseUrl: string | null | undefined,
): Promise<boolean> {
  if (!storedBaseUrl || isBaseUrlDeploymentControlled()) return false;
  const result = await validateAiBaseUrl(storedBaseUrl, {
    allowPrivate: isPrivateBaseUrlAllowed(),
  });
  // "invalid" also covers a failed DNS lookup, which says nothing about the
  // address being refused, so it does not raise the notice.
  return !result.ok && result.reason !== "invalid";
}

const NOT_CONFIGURED = { ok: false, reason: "not_configured" } as const;

export type AiSecret = { apiKey: string; model: string; baseUrl?: string };

export type AiSecretResult =
  | { ok: true; secret: AiSecret }
  | { ok: false; reason: "not_configured" | "base_url_rejected" };

export async function getAiSettingsSecret(
  orgId: string,
  feature: AiFeature,
): Promise<AiSecret | null> {
  const result = await getAiSettingsSecretResult(orgId, feature);
  return result.ok ? result.secret : null;
}

/** Like `getAiSettingsSecret`, but says why nothing was returned. */
export async function getAiSettingsSecretResult(
  orgId: string,
  feature: AiFeature,
): Promise<AiSecretResult> {
  const envApiKey = getEnvAiApiKey();
  const envModel = getFeatureModel(feature);

  let apiKey: string | undefined = envApiKey;
  let dbRow: Awaited<ReturnType<typeof getAiSettingsRow>> | undefined =
    undefined;

  if (!apiKey) {
    dbRow = await getAiSettingsRow(orgId);
    if (dbRow?.apiKeyEncrypted && dbRow?.apiKeyIv) {
      apiKey = decryptApiKey(dbRow.apiKeyEncrypted, dbRow.apiKeyIv);
    }
  }
  if (!apiKey) return NOT_CONFIGURED;

  let model: string | null = envModel;
  if (!model) {
    if (dbRow === undefined) dbRow = await getAiSettingsRow(orgId);
    model =
      feature === "chat"
        ? (dbRow?.chatModel ?? null)
        : (dbRow?.extractionModel ?? null);
  }
  if (!model) return NOT_CONFIGURED;

  const endpoint = await resolveBaseUrl(orgId, dbRow?.baseUrl);
  if (!endpoint.ok) return { ok: false, reason: "base_url_rejected" };

  return {
    ok: true,
    secret: endpoint.baseUrl
      ? { apiKey, model, baseUrl: endpoint.baseUrl }
      : { apiKey, model },
  };
}

export type ModelCapabilities = {
  text: boolean;
  image: boolean;
  file: boolean;
};

// `baseUrl` only tells us the endpoint is not the default; no request is made
// to it. Custom endpoints cannot report capabilities, so assume text and
// image (PDFs are sent as images) and no native file input.
export async function getModelCapabilities(
  model: string,
  baseUrl?: string | null,
): Promise<ModelCapabilities> {
  if (baseUrl) return { text: true, image: true, file: false };
  const defaults: ModelCapabilities = { text: true, image: false, file: false };
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      next: { revalidate: 3600 },
    });
    if (!res.ok) return defaults;
    const data = (await res.json()) as {
      data: Array<{
        id: string;
        architecture?: { input_modalities?: string[] };
      }>;
    };
    const found = data.data.find((m) => m.id === model);
    if (!found?.architecture?.input_modalities) return defaults;
    const modalities = found.architecture.input_modalities;
    return {
      text: modalities.includes("text"),
      image: modalities.includes("image"),
      file: modalities.includes("file"),
    };
  } catch {
    return defaults;
  }
}

export async function isReceiptExtractionEnabled(
  orgId: string,
): Promise<boolean> {
  if (getEnvAiApiKey()) return true;

  const settings = await getAiSettingsRow(orgId);
  if (!settings) return false;
  return (
    settings.enabled &&
    Boolean(settings.apiKeyEncrypted) &&
    settings.receiptExtractionEnabled
  );
}

// Mirrors `isReceiptExtractionEnabled` so the chat route gates on the
// same master "Enable AI assistant" toggle that the extraction surface
// honours. Without this, unchecking the toggle leaves chat working —
// confusing operators since the label promises to disable AI.
// `OPENROUTER_API_KEY` from env wins over the toggle (deployment-level
// configuration overrides per-org choices, same as extraction).
export async function isAiChatEnabled(orgId: string): Promise<boolean> {
  if (getEnvAiApiKey()) return true;

  const settings = await getAiSettingsRow(orgId);
  if (!settings) return false;
  return settings.enabled && Boolean(settings.apiKeyEncrypted);
}
