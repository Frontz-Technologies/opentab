"use server";

import { generateText } from "ai";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { aiSettings } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { encryptApiKey } from "@/lib/ai/encryption";
import { createAiProvider } from "@/lib/ai/provider";
import { createLogger } from "@/lib/logging";
import {
  AI_PRESETS,
  classifyAiConnectionError,
  getAiSettingsRow,
  getAiSettingsSecretResult,
  getEnvAiApiKey,
  getModelCapabilities,
  isBaseUrlDeploymentControlled,
  isPrivateBaseUrlAllowed,
  validateAiBaseUrl,
  type AiBaseUrlRejection,
  type ModelCapabilities,
} from "@/lib/ai";
import { updateAiSettingsSchema } from "@/lib/entities";

const log = createLogger("ai-settings");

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
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const orgId = principal.orgId;
  log.info("AI settings update started", { orgId });

  const parsed = updateAiSettingsSchema.safeParse(input);
  if (!parsed.success) {
    log.warn("AI settings validation failed", { orgId });
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const existing = await getAiSettingsRow(orgId);
  const next = parsed.data;

  // Env-overridden columns are read-only: keep the DB value, not the client's.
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

  // A stored key must never go to a different baseUrl; require a new one.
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
    // Defence-in-depth: scope the UPDATE by orgId too, so future callers stay
    // org-scoped.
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

  revalidatePath("/settings/integrations/ai");
  return { success: true, keyCleared };
}

export async function deleteApiKey(orgId: string) {
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };
  // Reject a caller-supplied orgId that differs from the session org.
  if (orgId !== principal.orgId)
    return { success: false as const, error: FORBIDDEN };

  await db
    .update(aiSettings)
    .set({
      apiKeyEncrypted: null,
      apiKeyIv: null,
      apiKeyLast4: null,
      updatedAt: new Date(),
    })
    .where(eq(aiSettings.orgId, principal.orgId));

  log.info("API key deleted", { orgId: principal.orgId });

  revalidatePath("/settings/integrations/ai");
  return { success: true };
}

export async function testAiConnection(orgId: string) {
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };
  if (principal.orgId !== orgId)
    return { success: false as const, error: FORBIDDEN };

  // Probe extraction first (OCR needs a working key); fall back to chat.
  const extraction = await getAiSettingsSecretResult(orgId, "extraction");
  const found = extraction.ok
    ? extraction
    : await getAiSettingsSecretResult(orgId, "chat");
  if (!found.ok) {
    const rejected =
      found.reason === "base_url_rejected" ||
      (!extraction.ok && extraction.reason === "base_url_rejected");
    return {
      success: false,
      errorCode: rejected
        ? ("base_url_rejected" as const)
        : ("no_api_key" as const),
    };
  }
  const settings = found.secret;

  const done = log.time("ai-connection-test");
  try {
    const model = createAiProvider(
      settings.apiKey,
      settings.model,
      settings.baseUrl,
      { orgId, feature: "connection_test", keySource: settings.keySource },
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

// Capability lookup for the settings form. It reads no secrets, but it is
// still limited to settings admins like the other actions in this file.
export async function checkModelCapabilities(
  model: string,
  baseUrl?: string | null,
): Promise<
  | { success: true; capabilities: ModelCapabilities }
  | { success: false; error: typeof FORBIDDEN }
> {
  if (!(await authorize("settings.manage"))) {
    return { success: false, error: FORBIDDEN };
  }
  return {
    success: true,
    capabilities: await getModelCapabilities(model, baseUrl),
  };
}
