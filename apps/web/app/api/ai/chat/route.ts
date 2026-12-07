import { createHmac } from "node:crypto";
import {
  convertToModelMessages,
  createIdGenerator,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
} from "ai";
import { getAiSettingsSecret, isAiChatEnabled } from "@/lib/ai/settings";
import { isFeatureEnabled } from "@/lib/ai";
import { AI_STREAM_FAILURE_TEXT } from "@/lib/ai-shared";
import { createChatModel } from "@/lib/ai/provider";
import { aiRateLimiter } from "@/lib/ai/rate-limiter";
import { getSystemPrompt } from "@/lib/ai/system-prompt";
import { createTools } from "@/lib/ai/tools";
import { dropUnknownToolParts } from "@/lib/ai/drop-unknown-tool-parts";
import { getToolContext } from "@/lib/tool-catalogue";
import { prepareTurn, saveOnEnd } from "@/lib/ai-threads";
import { getSession } from "@/lib/session";
import { createLogger } from "@/lib/logging";

const log = createLogger("ai-chat");

const generateMessageId = createIdGenerator({ prefix: "msg", size: 16 });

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

async function readBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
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

  // Set up before the turn is saved: a failure here must leave the thread
  // as it was, so the user's retry (or approval) still works.
  const model = await createChatModel(
    settings.apiKey,
    settings.model,
    settings.baseUrl,
  );
  // Read once per turn: the tools and the prompt share the user's "today".
  const toolContext = await getToolContext(session);
  const system = await getSystemPrompt(session, toolContext.timeZone);

  const turn = await prepareTurn(orgId, session.user.id, await readBody(req));
  if (!turn.ok) {
    log.warn("AI chat request refused", { orgId, status: turn.status });
    return new Response(turn.message, { status: turn.status });
  }

  const tools = createTools(toolContext, {
    role: session.role,
    countryCode: session.org.countryCode,
  });
  // Saved threads can hold results of tools this version no longer offers.
  const history = dropUnknownToolParts(
    turn.messages,
    new Set(Object.keys(tools)),
  );
  const messages = await convertToModelMessages(history, {
    tools,
    ignoreIncompleteToolCalls: true,
  });

  const result = streamText({
    model,
    system,
    messages,
    tools,
    stopWhen: isStepCount(5),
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

  const uiStream = result.toUIMessageStream({
    originalMessages: turn.messages,
    generateMessageId,
    onEnd: saveOnEnd(
      orgId,
      session.user.id,
      turn.threadId,
      turn.messages.at(-1)!.id,
    ),
    onError: (error) => {
      log.error("AI chat stream error", {
        orgId,
        error: error instanceof Error ? error.message : String(error),
      });
      return AI_STREAM_FAILURE_TEXT;
    },
  });
  // The server reads its own copy to the end, so the reply is saved even
  // when the browser goes away half-way.
  const [toBrowser, toServer] = uiStream.tee();
  void toServer.pipeTo(new WritableStream()).catch(() => undefined);

  return createUIMessageStreamResponse({ stream: toBrowser });
}
