import { TOOL_APPROVAL } from "@/lib/ai/tool-approval";
import { createHmac } from "node:crypto";
import {
  convertToModelMessages,
  createIdGenerator,
  createUIMessageStreamResponse,
  InvalidToolInputError,
  streamText,
} from "ai";
import { getAiSettingsSecret, getAiSetupState } from "@/lib/ai/settings";
import {
  dropStaleReasoning,
  dropUnknownToolParts,
  isFeatureEnabled,
} from "@/lib/ai";
import {
  AI_BUDGET_EXCEEDED_TEXT,
  AI_CONFIG_TEXT,
  AI_CONTACT_GONE_TEXT,
  AI_DEMO_UNAVAILABLE_TEXT,
  AI_INPUT_REFUSED_TEXT,
  AI_NOT_SET_UP_CODE,
  AI_STREAM_FAILURE_TEXT,
} from "@/lib/ai-shared";
import { ContactNotFoundError } from "@/lib/security";
import { findAiLimitError } from "@/lib/ai-usage";
import { createChatModel } from "@/lib/ai/provider";
import { chatRateLimit, type RateLimitResult } from "@/lib/rate-limit";
import { getSystemPrompt } from "@/lib/ai/system-prompt";
import { chatStepOptions } from "@/lib/ai/chat-steps";
import { createTools } from "@/lib/ai/tools";
import { describeError, prepareTurn, saveOnEnd } from "@/lib/ai-threads";
import {
  contextForAgent,
  forThread,
  todayFor,
  withdrawOpen,
  withProposalOutcomes,
} from "@/lib/capabilities";
import { getSession } from "@/lib/session";
import { createLogger } from "@/lib/logging";

const log = createLogger("ai-chat");

const generateMessageId = createIdGenerator({ prefix: "msg", size: 16 });

/**
 * Signs tool approval requests and verifies the signature on return. History is
 * stored server-side (prepareTurn); the signature is a second guard on an
 * approved tool part.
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

/**
 * The text a failed stream or tool sends to the browser, and what is logged
 * for it. Two errors are not failures: an input the model was told to correct,
 * and a contact deleted between the card and the approval.
 */
function streamErrorText(error: unknown, orgId: string): string {
  // The model reads why the input was refused and corrects it: not a failure.
  // The message quotes the input, so it is not logged.
  if (InvalidToolInputError.isInstance(error)) {
    log.info("AI tool input refused", { orgId, tool: error.toolName });
    return AI_INPUT_REFUSED_TEXT;
  }
  // The contact was deleted between the card and the approval: the card
  // says so, and nothing was saved.
  if (
    error instanceof ContactNotFoundError ||
    (error as { cause?: unknown })?.cause instanceof ContactNotFoundError
  ) {
    log.info("AI tool refused: contact gone", { orgId });
    return AI_CONTACT_GONE_TEXT;
  }
  log.error("AI chat stream error", {
    orgId,
    error: describeError(error),
  });
  const limit = findAiLimitError(error);
  if (limit?.code === "ai_budget_exceeded") {
    return AI_BUDGET_EXCEEDED_TEXT;
  }
  if (limit?.code === "ai_demo_unavailable") {
    return AI_DEMO_UNAVAILABLE_TEXT;
  }
  if (limit) return AI_CONFIG_TEXT;
  return AI_STREAM_FAILURE_TEXT;
}

async function readBody(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

function bodyThreadId(body: unknown): string | null {
  const id = (body as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : null;
}

function rateLimitRefusal(
  limit: Extract<RateLimitResult, { ok: false }>,
  orgId: string,
): Response {
  const headers = { "retry-after": String(limit.retryAfterSec) };
  if (limit.unavailable) {
    return new Response("Try again later", { status: 503, headers });
  }
  log.warn("AI rate limit exceeded", { orgId });
  return new Response("AI rate limit exceeded", { status: 429, headers });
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

  // The same rule as the layout, so the panel shows its setup card and not
  // an error. The code is for the panel; it is not shown as text.
  const setup = await getAiSetupState(orgId);
  if (setup !== "ready") {
    log.warn("AI chat request before setup", { orgId, state: setup });
    return Response.json(
      { code: AI_NOT_SET_UP_CODE, state: setup },
      { status: 400 },
    );
  }

  const settings = await getAiSettingsSecret(orgId, "chat");
  if (!settings) {
    log.warn("AI chat request with no config", { orgId });
    return new Response("AI not configured", { status: 400 });
  }

  const rateLimit = await chatRateLimit.consume(orgId);
  if (!rateLimit.ok) return rateLimitRefusal(rateLimit, orgId);

  log.info("AI chat request", {
    orgId,
    model: settings.model,
    remaining: rateLimit.remaining,
  });

  const done = log.time("ai-chat-stream");

  // Set up before the turn is saved: a failure here must leave the thread
  // as it was, so the user's retry (or approval) still works.
  const toolContext = await contextForAgent({ threadId: null });
  const today = todayFor(toolContext);
  const body = await readBody(req);
  // The id only reaches an ai_usage row if the turn below accepts it.
  const threadId = bodyThreadId(body);
  const model = await createChatModel(
    settings.apiKey,
    settings.model,
    settings.baseUrl,
    { orgId, feature: "chat", keySource: settings.keySource, threadId },
  );
  const system = await getSystemPrompt(session, today);

  let turn: Awaited<ReturnType<typeof prepareTurn>>;
  try {
    turn = await prepareTurn(orgId, session.user.id, body);
  } catch (error) {
    // The message of a database error can quote the conversation.
    log.error("AI chat turn could not be prepared", {
      orgId,
      error: describeError(error),
    });
    return new Response("Internal Server Error", { status: 500 });
  }
  if (!turn.ok) {
    log.warn("AI chat request refused", { orgId, status: turn.status });
    return new Response(turn.message, { status: turn.status });
  }

  const threadContext = forThread(toolContext, turn.threadId);
  // A new message means the person moved on from the cards still open here.
  if (turn.messages.at(-1)?.role === "user") {
    try {
      await withdrawOpen(threadContext, turn.threadId);
    } catch (error) {
      // A card still open could be approved after this turn answered: stop.
      log.error("AI chat could not withdraw the open cards", {
        orgId,
        error: describeError(error),
      });
      return new Response("Service Unavailable", { status: 503 });
    }
  }
  const tools = createTools(threadContext, { role: session.role });
  // Saved threads can hold results of tools this version no longer offers.
  // Reasoning from before the last question may come from another provider.
  const history = await withProposalOutcomes(
    dropStaleReasoning(
      dropUnknownToolParts(turn.messages, new Set(Object.keys(tools))),
    ),
    threadContext,
  );
  const messages = await convertToModelMessages(history, {
    tools,
    ignoreIncompleteToolCalls: true,
  });

  // Only an approved call has a tool to finish. A refusal can be stopped.
  const runsApprovedTool = turn.messages
    .at(-1)
    ?.parts.some(
      (part) =>
        "approval" in part &&
        part.state === "approval-responded" &&
        part.approval.approved === true,
    );

  const result = streamText({
    model,
    system,
    messages,
    tools,
    ...chatStepOptions(),
    // Client disconnect cancels the upstream call, except when answering an
    // approval: the tool must finish and save its result.
    abortSignal: runsApprovedTool ? undefined : req.signal,
    toolApproval: TOOL_APPROVAL,
    experimental_toolApprovalSecret: getToolApprovalSecret(),
    // The stream's own `onError` below logs; the SDK default would print the
    // full error, whose message can quote the conversation.
    onError: () => undefined,
  });

  done("AI chat stream initiated", {
    orgId,
    messageCount: messages.length,
  });

  const save = saveOnEnd(
    orgId,
    session.user.id,
    turn.threadId,
    turn.messages.at(-1)!.id,
  );
  const uiStream = result.toUIMessageStream({
    originalMessages: turn.messages,
    generateMessageId,
    onEnd: save,
    onError: (error) => streamErrorText(error, orgId),
  });
  // Server reads its own copy to the end, so the saved thread keeps the reply
  // even if the browser stops reading.
  const [toBrowser, toServer] = uiStream.tee();
  void toServer.pipeTo(new WritableStream()).catch(() => undefined);

  return createUIMessageStreamResponse({ stream: toBrowser });
}
