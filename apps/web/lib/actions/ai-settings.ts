"use server";

import { generateText } from "ai";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { aiSettings } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { encryptApiKey, decryptApiKey } from "@/lib/ai/encryption";
import { createAiProvider } from "@/lib/ai/provider";
import { createLogger } from "@/lib/logging";
import {
  AI_PRESETS,
  classifyAiConnectionError,
  getEnvAiApiKey,
  getEnvAiBaseUrl,
  getFeatureModel,
  isPrivateBaseUrlAllowed,
  validateAiBaseUrl,
  type AiBaseUrlRejection,
  type AiFeature,
} from "@/lib/ai";
import { updateAiSettingsSchema } from "@/lib/entities";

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

function assertSettingsAdmin(role: string) {
  if (role !== "owner" && role !== "admin") {
    throw new Error("Forbidden");
  }
}

async function getAiSettingsRow(orgId: string) {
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
function isBaseUrlDeploymentControlled(): boolean {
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

export async function getAiSettingsSecret(
  orgId: string,
  feature: AiFeature,
): Promise<{ apiKey: string; model: string; baseUrl?: string } | null> {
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
  if (!apiKey) return null;

  let model: string | null = envModel;
  if (!model) {
    if (dbRow === undefined) dbRow = await getAiSettingsRow(orgId);
    model =
      feature === "chat"
        ? (dbRow?.chatModel ?? null)
        : (dbRow?.extractionModel ?? null);
  }
  if (!model) return null;

  const endpoint = await resolveBaseUrl(orgId, dbRow?.baseUrl);
  if (!endpoint.ok) return null;

  return endpoint.baseUrl
    ? { apiKey, model, baseUrl: endpoint.baseUrl }
    : { apiKey, model };
}

type StoredKey = {
  apiKeyEncrypted: string | null;
  apiKeyIv: string | null;
  apiKeyLast4: string | null;
};

// Key columns to store: unchanged when the deployment supplies the key, new
// when one was entered, empty when the endpoint changed, else the old ones.
function nextKeyColumns(
  existing: Awaited<ReturnType<typeof getAiSettingsRow>>,
  entered: ReturnType<typeof encryptApiKey> | null,
  overriddenByEnv: boolean,
  cleared: boolean,
): StoredKey {
  const old: StoredKey = {
    apiKeyEncrypted: existing?.apiKeyEncrypted ?? null,
    apiKeyIv: existing?.apiKeyIv ?? null,
    apiKeyLast4: existing?.apiKeyLast4 ?? null,
  };
  if (overriddenByEnv) return old;
  if (entered) {
    return {
      apiKeyEncrypted: entered.encrypted,
      apiKeyIv: entered.iv,
      apiKeyLast4: entered.last4,
    };
  }
  if (cleared) {
    return { apiKeyEncrypted: null, apiKeyIv: null, apiKeyLast4: null };
  }
  return old;
}

const BASE_URL_ERROR_CODES: Record<AiBaseUrlRejection, string> = {
  invalid: "baseUrlErrorInvalid",
  scheme: "baseUrlErrorScheme",
  credentials: "baseUrlErrorCredentials",
  private: "baseUrlErrorPrivate",
};

// Decides the base URL to store. Returns a message code (a `settingsAi` key,
// translated by the form) instead of English text when the URL is rejected.
async function resolveSavedBaseUrl(
  requested: string | null | undefined,
  current: string | null,
): Promise<{ ok: true; baseUrl: string | null } | { ok: false; code: string }> {
  if (isBaseUrlDeploymentControlled() || requested === undefined) {
    return { ok: true, baseUrl: current };
  }
  if (!requested) return { ok: true, baseUrl: null };

  const result = await validateAiBaseUrl(requested, {
    allowPrivate: isPrivateBaseUrlAllowed(),
  });
  if (!result.ok) {
    return { ok: false, code: BASE_URL_ERROR_CODES[result.reason] };
  }
  // The default endpoint is stored as "no base URL" so it keeps today's path.
  const isDefault = result.url === AI_PRESETS[0].baseUrl;
  return { ok: true, baseUrl: isDefault ? null : result.url };
}

function hostOf(url: string | null): string | null {
  return url ? new URL(url).host : null;
}

export async function updateAiSettings(input: unknown) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  assertSettingsAdmin(session.role);

  const orgId = session.org.id;
  log.info("AI settings update started", { orgId });

  const parsed = updateAiSettingsSchema.safeParse(input);
  if (!parsed.success) {
    log.warn("AI settings validation failed", { orgId });
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const existing = await getAiSettingsRow(orgId);
  const next = parsed.data;

  // Env-overridden columns are read-only at the API surface — preserve
  // the existing DB value rather than letting the client overwrite a
  // value that's hidden behind a "Set by deployment" pill in the UI.
  const apiKeyOverridden = Boolean(getEnvAiApiKey());
  const chatOverridden = Boolean(process.env.AI_MODEL_CHAT);
  const extractionOverridden = Boolean(process.env.AI_MODEL_EXTRACTION);

  let encryptedKey: ReturnType<typeof encryptApiKey> | null = null;
  if (next.apiKey && !apiKeyOverridden) {
    try {
      encryptedKey = encryptApiKey(next.apiKey);
    } catch {
      log.error("encryption key not configured", { orgId });
      return {
        success: false,
        error: {
          _: [
            "AI_ENCRYPTION_KEY is not configured. Add it to your docker/.env file: AI_ENCRYPTION_KEY=$(openssl rand -hex 32)",
          ],
        },
      };
    }
  }

  const nextChatModel = chatOverridden
    ? (existing?.chatModel ?? null)
    : (next.chatModel ?? null);
  const nextExtractionModel = extractionOverridden
    ? (existing?.extractionModel ?? null)
    : (next.extractionModel ?? null);
  const urlChange = await resolveSavedBaseUrl(
    next.baseUrl,
    existing?.baseUrl ?? null,
  );
  if (!urlChange.ok) {
    return { success: false, error: { baseUrl: [urlChange.code] } };
  }
  const nextBaseUrl = urlChange.baseUrl;

  // A key issued for one provider must never be sent to another host the
  // admin typed in: when the endpoint changes without a new key, drop the
  // stored key and make them enter one for the new endpoint.
  const keyCleared =
    !apiKeyOverridden &&
    !encryptedKey &&
    Boolean(existing?.apiKeyEncrypted) &&
    nextBaseUrl !== (existing?.baseUrl ?? null);
  const nextKey = nextKeyColumns(
    existing,
    encryptedKey,
    apiKeyOverridden,
    keyCleared,
  );

  if (existing) {
    // Defence-in-depth: pair the id check with orgId on the UPDATE
    // WHERE. `existing` was just fetched by orgId via
    // getAiSettingsRow, but the mutation itself should carry orgId so
    // any future caller-shape change keeps the org scope.
    await db
      .update(aiSettings)
      .set({
        enabled: next.enabled,
        chatModel: nextChatModel,
        extractionModel: nextExtractionModel,
        receiptExtractionEnabled: next.receiptExtractionEnabled,
        baseUrl: nextBaseUrl,
        ...nextKey,
        updatedAt: new Date(),
      })
      .where(and(eq(aiSettings.id, existing.id), eq(aiSettings.orgId, orgId)));
  } else {
    await db.insert(aiSettings).values({
      orgId,
      enabled: next.enabled,
      chatModel: nextChatModel,
      extractionModel: nextExtractionModel,
      receiptExtractionEnabled: next.receiptExtractionEnabled,
      baseUrl: nextBaseUrl,
      ...nextKey,
    });
  }

  log.info("AI settings updated", {
    orgId,
    enabled: next.enabled,
    chatModel: nextChatModel,
    extractionModel: nextExtractionModel,
    receiptExtractionEnabled: next.receiptExtractionEnabled,
    apiKeyChanged: !!encryptedKey,
    baseUrlHost: hostOf(nextBaseUrl),
    keyCleared,
  });

  revalidatePath("/settings/ai");
  return { success: true, keyCleared };
}

export async function deleteApiKey(orgId: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  assertSettingsAdmin(session.role);
  // Explicit cross-org guard. Reject the call up front when the
  // caller-supplied orgId does not match the session org so the
  // intent is obvious to readers and the DB sees a single,
  // clearly-scoped UPDATE.
  if (orgId !== session.org.id) throw new Error("Forbidden");

  await db
    .update(aiSettings)
    .set({
      apiKeyEncrypted: null,
      apiKeyIv: null,
      apiKeyLast4: null,
      updatedAt: new Date(),
    })
    .where(eq(aiSettings.orgId, session.org.id));

  log.info("API key deleted", { orgId: session.org.id });

  revalidatePath("/settings/ai");
  return { success: true };
}

export async function testAiConnection(orgId: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  assertSettingsAdmin(session.role);
  if (session.org.id !== orgId) throw new Error("Forbidden");

  // Test against the extraction feature — that's the surface most likely
  // to need a working key (PDF/receipt OCR). If chat is the only feature
  // configured, fall back to that.
  const settings =
    (await getAiSettingsSecret(orgId, "extraction")) ??
    (await getAiSettingsSecret(orgId, "chat"));
  if (!settings?.apiKey) {
    return { success: false, errorCode: "no_api_key" as const };
  }

  const done = log.time("ai-connection-test");
  try {
    const model = createAiProvider(
      settings.apiKey,
      settings.model,
      settings.baseUrl,
    );
    await generateText({
      model,
      prompt: "Hi",
      maxOutputTokens: 5,
    });

    done("AI connection test succeeded", { orgId });
    return { success: true };
  } catch (error) {
    done("AI connection test failed", { orgId });
    // The raw message can echo the endpoint's response or internal host
    // details, so only a code reaches the client and the log.
    const errorCode = classifyAiConnectionError(error);
    log.error("AI connection test error", {
      orgId,
      errorCode,
      host: hostOf(settings.baseUrl ?? null) ?? "default",
    });
    return { success: false, errorCode };
  }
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
