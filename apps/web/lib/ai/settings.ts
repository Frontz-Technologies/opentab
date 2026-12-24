import "server-only";

import { eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { aiSettings } from "@opentab/db/schema";
import { db as sharedDb } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { decryptApiKey } from "./encryption";
import {
  getEnvAiApiKey,
  getEnvAiBaseUrl,
  getFeatureModel,
  type AiFeature,
} from "./features";
import { isPrivateBaseUrlAllowed, validateAiBaseUrl } from "./base-url";
import { nativeAddressFor } from "./presets";

// Server-only AI settings readers, kept out of the "use server" actions file so
// the decrypted API key reader is never exposed as a server action.

const log = createLogger("ai-settings");

// Boot warning: OPENROUTER_MODEL is no longer read, so tell operators which
// per-feature vars replace it.
if (
  process.env.OPENROUTER_MODEL &&
  !process.env.AI_MODEL_CHAT &&
  !process.env.AI_MODEL_EXTRACTION
) {
  log.warn(
    "OPENROUTER_MODEL is no longer read; use AI_MODEL_CHAT or AI_MODEL_EXTRACTION (or set per-org models in /settings/integrations/ai)",
  );
}

// A maker's own host with another path would be used as OpenAI-compatible and
// fail on every call, and the address is refused at use time.
const envBaseUrl = process.env.AI_BASE_URL;
const envNativeAddress = envBaseUrl ? nativeAddressFor(envBaseUrl) : null;
if (envNativeAddress) {
  log.error("AI_BASE_URL has the wrong path for this provider", {
    expected: envNativeAddress,
  });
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

/** The org's row. A capability passes its transaction; the worker the pool. */
export async function getAiSettingsRow(orgId: string, db: Db = sharedDb) {
  const [settings] = await db
    .select()
    .from(aiSettings)
    .where(eq(aiSettings.orgId, orgId))
    .limit(1);

  return settings ?? null;
}

type AiSettingsRow = Awaited<ReturnType<typeof getAiSettingsRow>>;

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

// A deployment key or base URL overrides the org's stored base URL, which is
// then neither used nor editable, so an org admin cannot aim the deployment key
// at a host of their choice.
export function isBaseUrlDeploymentControlled(): boolean {
  return Boolean(getEnvAiBaseUrl() || getEnvAiApiKey());
}

// Validates the endpoint again at use time (not only when saved), so a later
// env change or a stale row cannot route traffic to a rejected host.
async function resolveBaseUrl(
  orgId: string,
  storedBaseUrl: string | null | undefined,
): Promise<
  | { ok: true; baseUrl?: string }
  | { ok: false; reason: "base_url_rejected" | "base_url_timeout" }
> {
  const raw =
    getEnvAiBaseUrl() ??
    (isBaseUrlDeploymentControlled() ? undefined : storedBaseUrl);
  if (!raw) return { ok: true };

  const result = await validateAiBaseUrl(raw, {
    allowPrivate: isPrivateBaseUrlAllowed(),
    orgId,
  });
  if (!result.ok) {
    log.warn("AI base URL rejected at use time", {
      orgId,
      reason: result.reason,
    });
    return {
      ok: false,
      reason:
        result.reason === "timeout" ? "base_url_timeout" : "base_url_rejected",
    };
  }
  return { ok: true, baseUrl: result.url };
}

/**
 * True when the saved base URL would be refused now, e.g. private-address
 * opt-in turned off after saving. Deployment-controlled endpoints ignore it.
 */
export async function isStoredBaseUrlRejected(
  orgId: string,
  storedBaseUrl: string | null | undefined,
): Promise<boolean> {
  if (!storedBaseUrl || isBaseUrlDeploymentControlled()) return false;
  const result = await validateAiBaseUrl(storedBaseUrl, {
    allowPrivate: isPrivateBaseUrlAllowed(),
    orgId,
  });
  // "invalid" also covers a failed DNS lookup and "timeout" a slow one: neither
  // says the address is refused, so neither raises the notice.
  return (
    !result.ok && result.reason !== "invalid" && result.reason !== "timeout"
  );
}

const NOT_CONFIGURED = { ok: false, reason: "not_configured" } as const;

export type AiSecret = {
  apiKey: string;
  model: string;
  baseUrl?: string;
  /** An env key wins over the organisation's: that is the deployment's, and it is budgeted. */
  keySource: "deployment" | "org";
};

export type AiSecretResult =
  | { ok: true; secret: AiSecret }
  | {
      ok: false;
      reason: "not_configured" | "base_url_rejected" | "base_url_timeout";
    };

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
  /** The org's row, read by the caller (null: none); skips the read here. */
  preloaded?: AiSettingsRow | null,
): Promise<AiSecretResult> {
  const envApiKey = getEnvAiApiKey();
  const envModel = getFeatureModel(feature);

  const keySource = envApiKey ? "deployment" : "org";
  let apiKey: string | undefined = envApiKey;
  let dbRow: AiSettingsRow | null | undefined = preloaded;

  if (!apiKey) {
    if (dbRow === undefined) dbRow = await getAiSettingsRow(orgId);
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
  if (!endpoint.ok) return endpoint;

  return {
    ok: true,
    secret: endpoint.baseUrl
      ? { apiKey, model, baseUrl: endpoint.baseUrl, keySource }
      : { apiKey, model, keySource },
  };
}

export type ModelCapabilities = {
  text: boolean;
  image: boolean;
  file: boolean;
};

// Custom endpoints cannot report capabilities, so assume text and image (PDFs
// are sent as images) and no native file input.
export async function getModelCapabilities(
  model: string,
  baseUrl?: string | null,
  signal?: AbortSignal,
): Promise<ModelCapabilities> {
  if (baseUrl) return { text: true, image: true, file: false };
  const defaults: ModelCapabilities = { text: true, image: false, file: false };
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      next: { revalidate: 3600 },
      signal,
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
  } catch (err) {
    // A caller's deadline is not "unknown model": let it end the call.
    if (signal?.aborted) throw err;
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

// Gates chat on the same "Enable AI assistant" toggle as extraction. Env
// OPENROUTER_API_KEY overrides the per-org toggle, as in extraction.
export async function isAiChatEnabled(orgId: string): Promise<boolean> {
  if (getEnvAiApiKey()) return true;

  const settings = await getAiSettingsRow(orgId);
  if (!settings) return false;
  return settings.enabled && Boolean(settings.apiKeyEncrypted);
}
