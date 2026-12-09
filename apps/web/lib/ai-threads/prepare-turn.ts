// Server-only: loads the stored thread for a chat request and applies the one
// message the browser sent. The history the model sees is always ours.
import { validateUIMessages, type UIMessage } from "ai";
import { chatRequestSchema } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { describeError } from "./describe-error";
import { AI_THREAD_LIMITS } from "./limits";
import { deriveTitle, mergeIncomingMessage } from "./messages";
import { createThread, loadThreadVersioned, saveThread } from "./store";
import type { MergeFailure, PreparedTurn } from "./types";

const log = createLogger("ai-threads");

/** Response text for each refusal. 413 texts are codes the chat UI maps. */
const FAILURE: Record<MergeFailure, PreparedTurn & { ok: false }> = {
  bad_message: { ok: false, status: 400, message: "Invalid message" },
  bad_role: { ok: false, status: 400, message: "Invalid message" },
  duplicate_id: { ok: false, status: 400, message: "Duplicate message" },
  approval_pending: { ok: false, status: 400, message: "Approval pending" },
  no_matching_approval: {
    ok: false,
    status: 400,
    message: "No matching approval",
  },
  too_long: { ok: false, status: 413, message: "message_too_long" },
  thread_full: { ok: false, status: 413, message: "thread_full" },
};

const NOT_FOUND: PreparedTurn = {
  ok: false,
  status: 404,
  message: "Not Found",
};

function firstUserText(message: UIMessage | undefined): string {
  return (message?.parts ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

/**
 * Turns a chat request body into the full, validated history to answer from.
 * The new message (or approval answer) is saved before the model runs, so a
 * stream that dies half-way still leaves the user's message and an answered
 * approval on record.
 */
export async function prepareTurn(
  orgId: string,
  userId: string,
  body: unknown,
): Promise<PreparedTurn> {
  const request = chatRequestSchema.safeParse(body);
  if (!request.success) {
    return { ok: false, status: 400, message: "Invalid request" };
  }
  const { id, message } = request.data;

  const existing = await loadThreadVersioned(orgId, userId, id);
  const merged = mergeIncomingMessage(existing?.messages ?? [], message);
  if (!merged.ok) {
    // An approval for a thread this user does not have looks like any other
    // unknown thread.
    if (!existing && merged.code === "no_matching_approval") return NOT_FOUND;
    return FAILURE[merged.code];
  }

  let messages: UIMessage[];
  try {
    messages = await validateUIMessages<UIMessage>({
      messages: merged.messages,
    });
  } catch (error) {
    log.warn("Stored AI thread failed validation", {
      orgId,
      // The message of a validation error can quote stored tool output.
      error: describeError(error),
    });
    return { ok: false, status: 400, message: "Invalid thread" };
  }

  if (!existing) {
    // Someone else's id, or one we cannot read, looks the same as no thread.
    const created = await createThread(
      orgId,
      userId,
      id,
      deriveTitle(firstUserText(merged.messages[0])),
    );
    if (!created) return NOT_FOUND;
  }

  // The caps refuse a new message, never the reply to an accepted one.
  const grew = merged.messages.length > (existing?.messages.length ?? 0);
  if (
    grew &&
    Buffer.byteLength(JSON.stringify(messages), "utf8") >
      AI_THREAD_LIMITS.maxJsonBytes - AI_THREAD_LIMITS.replyHeadroomBytes
  ) {
    return FAILURE.thread_full;
  }

  // Only one request may build on the state it read: a double click or a
  // second tab must not answer the same approval twice.
  const saved = await saveThread(
    orgId,
    userId,
    id,
    messages,
    existing?.version ?? "[]",
  );
  if (saved === "conflict") {
    return { ok: false, status: 409, message: "Conflict" };
  }
  if (saved === "not_found") return NOT_FOUND;
  if (saved === "too_large") return FAILURE.thread_full;
  return { ok: true, threadId: id, messages };
}
