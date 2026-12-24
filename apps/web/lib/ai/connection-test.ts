import "server-only";

import { generateText, tool } from "ai";
import { z } from "zod";
import type { Db } from "@opentab/db";
import { decryptApiKey } from "./encryption";
import { getEnvAiApiKey, getFeatureModel } from "./features";
import { AI_PRESETS } from "./presets";
import {
  classifyAiConnectionError,
  type AiConnectionErrorCode,
} from "./connection-error";
import { createAiProvider } from "./provider";
import {
  isBaseUrlDeploymentControlled,
  resolveBaseUrl,
  type AiSettingsRow,
} from "./settings";
import type { AiBaseUrlRejection } from "./base-url";
import { createLogger } from "@/lib/logging";

const log = createLogger("ai-connection-test");

const TEST_TIMEOUT_MS = 20_000;
const TEST_OUTPUT_TOKENS = 2000;

/** What the form has typed but not saved; a field left out means "as saved". */
export type AiTestInput = {
  apiKey?: string;
  baseUrl?: string | null;
  chatModel?: string | null;
  extractionModel?: string | null;
};

export type AiTestTarget = {
  apiKey: string;
  keySource: "deployment" | "org";
  baseUrl?: string;
  chatModel: string | null;
  extractionModel: string | null;
};

export type AiTestSetupFailure =
  "no_api_key" | "no_model" | "key_needed" | "base_url_rejected" | "timeout";

/** Why a test could not start; a refused address says which rule it broke. */
export type AiTestRefusal = {
  reason: AiTestSetupFailure;
  rejection?: AiBaseUrlRejection;
};

type AiTestOutcome = { ok: true } | { ok: false; code: AiConnectionErrorCode };

export type AiTestRun = {
  chat: AiTestOutcome | null;
  extraction: AiTestOutcome | null;
};

const normalise = (url: string | null | undefined) =>
  !url || url === AI_PRESETS[0].baseUrl ? null : url;

/** The typed address, or the saved one; the deployment's address wins. */
async function pickEndpoint(
  orgId: string,
  row: AiSettingsRow | null,
  typed: AiTestInput,
): Promise<
  | { ok: true; baseUrl?: string; moved: boolean }
  | ({ ok: false } & AiTestRefusal)
> {
  const fixed = isBaseUrlDeploymentControlled();
  const typedUrl = fixed ? undefined : typed.baseUrl;
  const endpoint = await resolveBaseUrl(
    orgId,
    typedUrl !== undefined ? typedUrl : row?.baseUrl,
  );
  if (!endpoint.ok) {
    const timedOut = endpoint.reason === "base_url_timeout";
    return {
      ok: false,
      reason: timedOut ? "timeout" : "base_url_rejected",
      rejection: endpoint.rejection,
    };
  }
  const moved =
    !fixed && normalise(endpoint.baseUrl) !== normalise(row?.baseUrl);
  return { ok: true, baseUrl: endpoint.baseUrl, moved };
}

/** Typed models first, then the saved ones; the deployment's model wins. */
function pickModels(row: AiSettingsRow | null, typed: AiTestInput) {
  const pick = (
    env: string | null,
    typedValue: string | null | undefined,
    saved: string | null | undefined,
  ) => env ?? (typedValue !== undefined ? typedValue : saved) ?? null;
  return {
    chatModel:
      pick(getFeatureModel("chat"), typed.chatModel, row?.chatModel) || null,
    extractionModel:
      pick(
        getFeatureModel("extraction"),
        typed.extractionModel,
        row?.extractionModel,
      ) || null,
  };
}

/**
 * What to test: typed values first, then the saved ones, with the deployment's
 * key, models and address winning as in use. Nothing is written. A saved key
 * is never sent to an address other than its own.
 */
export async function resolveTestTarget(
  orgId: string,
  row: AiSettingsRow | null,
  typed: AiTestInput,
): Promise<
  { ok: true; target: AiTestTarget } | ({ ok: false } & AiTestRefusal)
> {
  const envKey = getEnvAiApiKey();
  const ownKey = envKey ? undefined : typed.apiKey || undefined;
  const saved = row?.apiKeyEncrypted && row.apiKeyIv ? row : null;
  if (!envKey && !ownKey && !saved) return { ok: false, reason: "no_api_key" };

  const endpoint = await pickEndpoint(orgId, row, typed);
  if (!endpoint.ok) return endpoint;
  if (!envKey && !ownKey && endpoint.moved) {
    return { ok: false, reason: "key_needed" };
  }

  const models = pickModels(row, typed);
  if (!models.chatModel && !models.extractionModel) {
    return { ok: false, reason: "no_model" };
  }
  const apiKey =
    envKey ??
    ownKey ??
    decryptApiKey(saved!.apiKeyEncrypted!, saved!.apiKeyIv!);
  return {
    ok: true,
    target: {
      apiKey,
      keySource: envKey ? "deployment" : "org",
      ...(endpoint.baseUrl ? { baseUrl: endpoint.baseUrl } : {}),
      ...models,
    },
  };
}

const probeTool = () =>
  tool({
    description: "Records a greeting.",
    inputSchema: z.object({ greeting: z.string() }),
  });

async function probe(
  orgId: string,
  target: AiTestTarget,
  model: string,
  withTool: boolean,
): Promise<AiTestOutcome> {
  try {
    const result = await generateText({
      model: createAiProvider(target.apiKey, model, target.baseUrl, {
        orgId,
        feature: "connection_test",
        keySource: target.keySource,
      }),
      prompt: withTool ? "Call the record_greeting tool with hello." : "Hi",
      // A model that thinks first needs room to reach the tool call.
      maxOutputTokens: TEST_OUTPUT_TOKENS,
      // One paid request per model, not three after a 429.
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      ...(withTool
        ? {
            tools: { record_greeting: probeTool() },
            toolChoice: "required" as const,
          }
        : {}),
    });
    if (withTool && result.toolCalls.length === 0) {
      // Cut at the limit is not the model's failing.
      const cut = result.finishReason === "length";
      return { ok: false, code: cut ? "output_limit" : "no_tools" };
    }
    return { ok: true };
  } catch (error) {
    // The raw message can echo the endpoint's answer: only a code leaves.
    const code = classifyAiConnectionError(error);
    log.error("AI connection test error", {
      orgId,
      errorCode: code,
      model,
      host: target.baseUrl ? new URL(target.baseUrl).host : "default",
    });
    return { ok: false, code };
  }
}

/**
 * One small real request per model, through the same factory and pinned fetch
 * as the assistant: the chat model with a tiny tool call, the extraction model
 * as plain text. A model named twice is tested once.
 */
export async function runAiConnectionTest(
  orgId: string,
  target: AiTestTarget,
): Promise<AiTestRun> {
  const same = target.extractionModel === target.chatModel;
  // Both models at once: a test is two slow requests, not one after the other.
  const [chat, extraction] = await Promise.all([
    target.chatModel ? probe(orgId, target, target.chatModel, true) : null,
    target.extractionModel && !same
      ? probe(orgId, target, target.extractionModel, false)
      : null,
  ]);
  return { chat, extraction };
}
