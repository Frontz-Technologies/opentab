import { createHmac } from "node:crypto";
import {
  convertToModelMessages,
  isStepCount,
  streamText,
  validateUIMessages,
  type UIMessage,
} from "ai";
import { getAiSettingsSecret, isAiChatEnabled } from "@/lib/ai/settings";
import { isFeatureEnabled } from "@/lib/ai";
import { AI_STREAM_FAILURE_TEXT } from "@/lib/ai-shared";
import { chatProviderOptions, createChatModel } from "@/lib/ai/provider";
import { aiRateLimiter } from "@/lib/ai/rate-limiter";
import { getSystemPrompt } from "@/lib/ai/system-prompt";
import { createTools } from "@/lib/ai/tools";
import { getToolContext, todayInZone } from "@/lib/tool-catalogue";
import { getSession } from "@/lib/session";
import { createLogger } from "@/lib/logging";

const log = createLogger("ai-chat");

/**
 * Chat history comes from the browser, so a client could forge an approved
 * tool part. The SDK signs each approval request with this secret and checks
 * the signature when the approval comes back.
 */
function getToolApprovalSecret(): string {
  const authSecret = process.env.BETTER_AUTH_SECRET;
  if (!authSecret) {
    throw new Error("BETTER_AUTH_SECRET is required to sign tool approvals");
  }
  return createHmac("sha256", authSecret)
    .update("opentab:ai-tool-approval")
    .digest("hex");
}

async function readMessages(req: Request): Promise<UIMessage[] | null> {
  try {
    const body = (await req.json()) as { messages?: unknown };
    return await validateUIMessages<UIMessage>({ messages: body.messages });
  } catch (error) {
    log.warn("AI chat request with invalid messages", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!isFeatureEnabled("chat")) {
    return new Response("Not Found", { status: 404 });
  }

  const session = await getSession();
  if (!session) {
    return new Response("Unauthorized", { status: 401 });
  }

  const orgId = session.org.id;

  // Master "Enable AI assistant" toggle gate — mirrors the extraction
  // surface's `isReceiptExtractionEnabled` check so unchecking the
  // toggle disables chat too. Env API key bypasses (deployment-level
  // config wins).
  if (!(await isAiChatEnabled(orgId))) {
    log.warn("AI chat request while disabled", { orgId });
    return new Response("AI not configured", { status: 400 });
  }

  const settings = await getAiSettingsSecret(orgId, "chat");
  if (!settings) {
    log.warn("AI chat request with no config", { orgId });
    return new Response("AI not configured", { status: 400 });
  }

  const rateLimit = aiRateLimiter.check(orgId);
  if (!rateLimit.allowed) {
    log.warn("AI rate limit exceeded", {
      orgId,
      remaining: rateLimit.remaining,
    });
    return new Response("AI rate limit exceeded", { status: 429 });
  }

  log.info("AI chat request", {
    orgId,
    model: settings.model,
    remaining: rateLimit.remaining,
  });

  const done = log.time("ai-chat-stream");

  const uiMessages = await readMessages(req);
  if (!uiMessages) {
    return new Response("Invalid messages", { status: 400 });
  }

  const toolContext = await getToolContext(session);
  const tools = createTools(orgId, {
    role: session.role,
    countryCode: session.org.countryCode,
    today: todayInZone(toolContext.now(), toolContext.timeZone),
  });
  const messages = await convertToModelMessages(uiMessages, { tools });
  const model = await createChatModel(
    settings.apiKey,
    settings.model,
    settings.baseUrl,
  );
  const system = await getSystemPrompt(session);

  const result = streamText({
    model,
    system,
    messages,
    tools,
    stopWhen: isStepCount(5),
    providerOptions: chatProviderOptions(settings.baseUrl),
    // A client disconnect cancels the upstream call.
    abortSignal: req.signal,
    toolApproval: {
      createDraftExpense: "user-approval",
      createDraftInvoice: "user-approval",
    },
    experimental_toolApprovalSecret: getToolApprovalSecret(),
  });

  done("AI chat stream initiated", {
    orgId,
    messageCount: messages.length,
  });

  return result.toUIMessageStreamResponse({
    originalMessages: uiMessages,
    onError: (error) => {
      log.error("AI chat stream error", {
        orgId,
        error: error instanceof Error ? error.message : String(error),
      });
      return AI_STREAM_FAILURE_TEXT;
    },
  });
}
