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
import { createLogger } from "@/lib/logging";

const log = createLogger("ai-connection-test");

const TEST_TIMEOUT_MS = 20_000;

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

export type AiTestOutcome =
  { ok: true } | { ok: false; code: AiConnectionErrorCode };

export type AiTestRun = {
  chat: AiTestOutcome | null;
  extraction: AiTestOutcome | null;
};

const normalise = (url: string | null | undefined) =>
  !url || url === AI_PRESETS[0].baseUrl ? null : url;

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
  { ok: true; target: AiTestTarget } | { ok: false; reason: AiTestSetupFailure }
> {
  const envKey = getEnvAiApiKey();
  const typedKey = envKey ? undefined : typed.apiKey || undefined;
  const savedKey = row?.apiKeyEncrypted && row.apiKeyIv ? row : null;
  if (!envKey && !typedKey && !savedKey) {
    return { ok: false, reason: "no_api_key" };
  }

  const wanted =
    typed.baseUrl !== undefined && !isBaseUrlDeploymentControlled()
      ? typed.baseUrl
      : row?.baseUrl;
  const endpoint = await resolveBaseUrl(orgId, wanted);
  if (!endpoint.ok) {
    return {
      ok: false,
      reason:
        endpoint.reason === "base_url_timeout"
          ? "timeout"
          : "base_url_rejected",
    };
  }
  const moved =
    normalise(endpoint.baseUrl) !== normalise(row?.baseUrl) &&
    !isBaseUrlDeploymentControlled();
  if (!envKey && !typedKey && moved) return { ok: false, reason: "key_needed" };

  const apiKey =
    envKey ??
    typedKey ??
    decryptApiKey(savedKey!.apiKeyEncrypted!, savedKey!.apiKeyIv!);
  const chatModel =
    (getFeatureModel("chat") ??
      (typed.chatModel !== undefined ? typed.chatModel : row?.chatModel)) ||
    null;
  const extractionModel =
    (getFeatureModel("extraction") ??
      (typed.extractionModel !== undefined
        ? typed.extractionModel
        : row?.extractionModel)) ||
    null;
  if (!chatModel && !extractionModel) return { ok: false, reason: "no_model" };

  return {
    ok: true,
    target: {
      apiKey,
      keySource: envKey ? "deployment" : "org",
      ...(endpoint.baseUrl ? { baseUrl: endpoint.baseUrl } : {}),
      chatModel,
      extractionModel,
    },
  };
}

const probeTool = tool({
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
      // OpenAI's Responses format refuses fewer than 16.
      maxOutputTokens: 64,
      abortSignal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      ...(withTool
        ? {
            tools: { record_greeting: probeTool },
            toolChoice: "required" as const,
          }
        : {}),
    });
    if (withTool && result.toolCalls.length === 0) {
      return { ok: false, code: "no_tools" };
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
  const chat = target.chatModel
    ? await probe(orgId, target, target.chatModel, true)
    : null;
  const same = target.extractionModel === target.chatModel;
  const extraction =
    target.extractionModel && !same
      ? await probe(orgId, target, target.extractionModel, false)
      : null;
  return { chat, extraction };
}
