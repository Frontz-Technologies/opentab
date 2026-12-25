import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { aiSettings } from "@opentab/db/schema";
import {
  AI_PRESETS,
  encryptApiKey,
  getAiSettingsRow,
  getEnvAiApiKey,
  modelCapabilities,
  isBaseUrlDeploymentControlled,
  isPrivateBaseUrlAllowed,
  resolveTestTarget,
  runAiConnectionTest,
  validateAiBaseUrl,
  type AiBaseUrlRejection,
} from "@/lib/ai";
import {
  checkModelSchema,
  testAiConnectionSchema,
  updateAiSettingsSchema,
} from "@/lib/entities";
import { aiConnectionTestRateLimit } from "@/lib/rate-limit";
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
  not_found: "baseUrlErrorNotFound",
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

const testOutcome = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), code: z.string() }),
]);

const SETUP_FAILURE_CODES = {
  no_api_key: "invalid_state",
  no_model: "invalid_state",
  key_needed: "invalid_state",
  base_url_rejected: "invalid_state",
  timeout: "external_failed",
} as const;

const testConnection = defineCapability({
  name: "test_ai_connection",
  secretInput: true,
  entity: "ai_settings",
  operation: "act",
  action: "test_connection",
  target: "entity",
  effect: "read",
  title: "Test the AI connection",
  description:
    "Sends one tiny request to the chat model (with a tool call) and one to the extraction model. Stores nothing.",
  input: testAiConnectionSchema,
  output: z.object({
    chat: testOutcome.nullable(),
    extraction: testOutcome.nullable(),
  }),
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  db: "none",
  handler: async (ctx, input) => {
    const orgId = ctx.principal.orgId;
    // Each test calls a paid provider; a store that is down refuses too.
    const limit = await aiConnectionTestRateLimit.consume(orgId);
    if (!limit.ok) {
      throw reasonError(
        "unavailable",
        "Too many tests. Try again later.",
        limit.unavailable ? "rate_limit_unavailable" : "rate_limited",
      );
    }
    const row = await ctx.inOrg((db) => getAiSettingsRow(orgId, db));
    const resolved = await resolveTestTarget(orgId, row, input);
    if (!resolved.ok) {
      throw new CapabilityError(
        SETUP_FAILURE_CODES[resolved.reason],
        "The AI connection cannot be tested yet.",
        {
          issues: [
            { path: "reason", message: resolved.reason },
            // The same fixed words as a refused save, so the form shows them.
            ...(resolved.rejection
              ? [
                  {
                    path: "baseUrl",
                    message: BASE_URL_CODES[resolved.rejection],
                  },
                ]
              : []),
          ],
        },
      );
    }
    return runAiConnectionTest(orgId, resolved.target);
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
