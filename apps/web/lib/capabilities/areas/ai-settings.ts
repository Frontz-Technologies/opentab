import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { generateText } from "ai";
import { aiSettings } from "@opentab/db/schema";
import {
  AI_PRESETS,
  classifyAiConnectionError,
  createAiProvider,
  encryptApiKey,
  getAiSettingsRow,
  getAiSettingsSecretResult,
  getEnvAiApiKey,
  modelCapabilities,
  isBaseUrlDeploymentControlled,
  isPrivateBaseUrlAllowed,
  validateAiBaseUrl,
  type AiBaseUrlRejection,
} from "@/lib/ai";
import { checkModelSchema, updateAiSettingsSchema } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { lockOrgWork } from "@/lib/tenancy";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { CapabilityError, reasonError } from "../core/errors";

const log = createLogger("ai-settings");

const aiSettingsEntity = defineEntity({
  name: "ai_settings",
  title: "AI settings",
  description: "The organisation's AI provider, models and API key.",
  singleton: true,
});

const flag = z.enum(["yes", "no", "unknown"]);

const NO_KEY = { apiKeyEncrypted: null, apiKeyIv: null, apiKeyLast4: null };

const BASE_URL_CODES: Record<AiBaseUrlRejection, string> = {
  invalid: "baseUrlErrorInvalid",
  scheme: "baseUrlErrorScheme",
  credentials: "baseUrlErrorCredentials",
  private: "baseUrlErrorPrivate",
  timeout: "baseUrlErrorTimeout",
  native_path: "baseUrlErrorNativePath",
};

/**
 * The base URL the caller asks for, checked (this looks the host up, so it
 * runs in `prepare`, before the transaction): undefined keeps the stored one,
 * null is the default.
 */
async function requestedBaseUrl(
  requested: string | null | undefined,
  orgId: string,
) {
  if (isBaseUrlDeploymentControlled() || requested === undefined) {
    return undefined;
  }
  if (!requested) return null;
  const result = await validateAiBaseUrl(requested, {
    allowPrivate: isPrivateBaseUrlAllowed(),
    orgId,
  });
  if (!result.ok) {
    throw new CapabilityError("invalid_input", "The base URL is not allowed.", {
      issues: [{ path: "baseUrl", message: BASE_URL_CODES[result.reason] }],
    });
  }
  // The default endpoint is stored as "no base URL".
  return result.url === AI_PRESETS[0].baseUrl ? null : result.url;
}

function encryptedKey(apiKey: string | undefined) {
  if (!apiKey || getEnvAiApiKey()) return null;
  try {
    return encryptApiKey(apiKey);
  } catch {
    throw reasonError(
      "unavailable",
      "No encryption key is set up.",
      "encryption_key",
    );
  }
}

/** The key columns to write: the new key, none after an endpoint change. */
function keyColumns(
  entered: ReturnType<typeof encryptApiKey> | null,
  cleared: boolean,
) {
  if (entered) {
    return {
      apiKeyEncrypted: entered.encrypted,
      apiKeyIv: entered.iv,
      apiKeyLast4: entered.last4,
    };
  }
  return cleared ? NO_KEY : {};
}

const updateAiSettings = defineCapability({
  name: "update_ai_settings",
  secretInput: true,
  entity: "ai_settings",
  operation: "update",
  effect: "write",
  title: "Update AI settings",
  description:
    "Changes the AI switch, models, endpoint or API key. Send only the fields to change.",
  input: updateAiSettingsSchema,
  output: z.object({ keyCleared: z.boolean() }),
  // The input holds an API key: web only. The output never holds it.
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web"],
  // The endpoint address check (a DNS lookup) runs before the transaction.
  prepare: (next, orgId) => requestedBaseUrl(next.baseUrl, orgId),
  // The assistant panel in the app layout shows its setup card from this.
  revalidate: () => ["/settings/integrations/ai", { path: "/", layout: true }],
  handler: async (ctx, next, url) => {
    const orgId = ctx.principal.orgId;
    // The encryption needs no lock and no row.
    const entered = encryptedKey(next.apiKey);
    // One save at a time per organisation: the row is read, the key decision
    // made and the write done under this lock, also when there is no row yet.
    await lockOrgWork(ctx.db, "ai-settings", orgId);
    const row = await getAiSettingsRow(orgId, ctx.db);
    const baseUrl = url === undefined ? (row?.baseUrl ?? null) : url;
    // A stored key never goes to a different endpoint: a new one is needed.
    const keyCleared =
      !getEnvAiApiKey() &&
      !entered &&
      Boolean(row?.apiKeyEncrypted) &&
      baseUrl !== (row?.baseUrl ?? null);
    // Only what was sent is written; the deployment's fixed columns are not.
    const values = {
      enabled: next.enabled,
      receiptExtractionEnabled: next.receiptExtractionEnabled,
      chatModel: process.env.AI_MODEL_CHAT ? undefined : next.chatModel,
      extractionModel: process.env.AI_MODEL_EXTRACTION
        ? undefined
        : next.extractionModel,
      ...(url !== undefined || keyCleared ? { baseUrl } : {}),
      ...keyColumns(entered, keyCleared),
    };
    if (row) {
      await ctx.db
        .update(aiSettings)
        .set({ ...values, updatedAt: ctx.now() })
        .where(and(eq(aiSettings.id, row.id), eq(aiSettings.orgId, orgId)));
    } else {
      await ctx.db.insert(aiSettings).values({ orgId, ...values });
    }
    return { keyCleared };
  },
});

const deleteApiKey = defineCapability({
  name: "delete_ai_api_key",
  entity: "ai_settings",
  operation: "act",
  action: "delete_api_key",
  target: "entity",
  effect: "write",
  title: "Delete the AI API key",
  description: "Removes the stored API key. The other AI settings stay.",
  input: z.object({}).strict(),
  output: z.object({ deleted: z.boolean() }),
  risk: "R3",
  permission: "settings.manage",
  surfaces: ["web"],
  // The assistant panel in the app layout shows its setup card from this.
  revalidate: () => ["/settings/integrations/ai", { path: "/", layout: true }],
  handler: async (ctx) => {
    const rows = await ctx.db
      .update(aiSettings)
      .set({ ...NO_KEY, updatedAt: ctx.now() })
      .where(eq(aiSettings.orgId, ctx.principal.orgId))
      .returning({ id: aiSettings.id });
    return { deleted: rows.length > 0 };
  },
});

const testConnection = defineCapability({
  name: "test_ai_connection",
  entity: "ai_settings",
  operation: "act",
  action: "test_connection",
  target: "entity",
  effect: "read",
  title: "Test the AI connection",
  description: "Sends a tiny request to the configured AI endpoint.",
  input: z.object({}).strict(),
  output: z.object({ connected: z.literal(true) }),
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  db: "none",
  handler: async (ctx) => {
    const orgId = ctx.principal.orgId;
    const row = await ctx.inOrg((db) => getAiSettingsRow(orgId, db));
    // Probe extraction first (OCR needs a working key); fall back to chat.
    const extraction = await getAiSettingsSecretResult(
      orgId,
      "extraction",
      row,
    );
    // A name that was too slow once is not tried again for the chat model.
    const timedOut = () =>
      reasonError(
        "external_failed",
        "The AI endpoint could not be looked up in time.",
        "timeout",
      );
    if (!extraction.ok && extraction.reason === "base_url_timeout") {
      throw timedOut();
    }
    const found = extraction.ok
      ? extraction
      : await getAiSettingsSecretResult(orgId, "chat", row);
    if (!found.ok) {
      if (found.reason === "base_url_timeout") throw timedOut();
      const rejected =
        found.reason === "base_url_rejected" ||
        (!extraction.ok && extraction.reason === "base_url_rejected");
      throw reasonError(
        "invalid_state",
        "AI is not set up.",
        rejected ? "base_url_rejected" : "no_api_key",
      );
    }
    const { apiKey, model, baseUrl, keySource } = found.secret;
    try {
      await generateText({
        model: createAiProvider(apiKey, model, baseUrl, {
          orgId,
          feature: "connection_test",
          keySource,
        }),
        prompt: "Hi",
        // OpenAI's Responses format refuses fewer than 16.
        maxOutputTokens: 16,
      });
      return { connected: true as const };
    } catch (error) {
      // The raw message can echo the endpoint's answer: only a code leaves.
      const code = classifyAiConnectionError(error);
      log.error("AI connection test error", {
        orgId,
        errorCode: code,
        host: baseUrl ? new URL(baseUrl).host : "default",
      });
      throw reasonError(
        "external_failed",
        "The AI endpoint did not accept the test.",
        code,
      );
    }
  },
});

const checkModel = defineCapability({
  name: "check_model_capabilities",
  entity: "ai_settings",
  operation: "act",
  action: "check_model",
  target: "entity",
  effect: "read",
  title: "Check a model's capabilities",
  description: "Says whether a model takes tools, images and files.",
  input: checkModelSchema,
  output: z.object({
    tools: flag,
    image: flag,
    file: flag,
  }),
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  db: "none",
  handler: (_ctx, { model, baseUrl }) => modelCapabilities(model, baseUrl),
});

export const aiSettingsArea = {
  entities: [aiSettingsEntity],
  capabilities: [updateAiSettings, deleteApiKey, testConnection, checkModel],
};
