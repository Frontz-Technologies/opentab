// Server-only: the `onEnd` callback of a chat stream that saves the thread.
import type { UIMessage } from "ai";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { inOrg } from "@/lib/tenancy";
import { AI_THREAD_LIMITS } from "./limits";
import { describeError } from "./describe-error";
import {
  placeReply,
  replyNote,
  sanitizeForSave,
  shortenReply,
} from "./messages";
import { loadThreadVersioned, saveThread } from "./store";

const log = createLogger("ai-threads");

const ATTEMPTS = 5;

/**
 * onEnd callback for toUIMessageStream; runs on every ending and never throws
 * (save failures are logged). Writes only this turn's reply, so a second tab's
 * messages stay. Always stored, shortened only past the hard limit. A deleted
 * thread stays deleted.
 * @param afterId id of the message this turn answers
 */
export function saveOnEnd(
  orgId: string,
  userId: string,
  threadId: string,
  afterId: string,
) {
  return async ({
    responseMessage,
  }: {
    responseMessage: UIMessage;
  }): Promise<void> => {
    try {
      const [reply] = sanitizeForSave([responseMessage]);
      if (!reply) return;
      let result: string = "conflict";
      for (
        let attempt = 0;
        attempt < ATTEMPTS && result === "conflict";
        attempt++
      ) {
        // One scope per attempt, so a retry reads what is stored now.
        result = await inOrg({ orgId, userId }, (db) =>
          trySave(db, orgId, userId, threadId, reply, afterId),
        );
      }
      if (result !== "saved") {
        log.warn("AI chat thread not saved", { orgId, result });
      }
    } catch (error) {
      log.error("AI chat thread save failed", {
        orgId,
        error: describeError(error),
      });
    }
  };
}

async function trySave(
  db: Db,
  orgId: string,
  userId: string,
  threadId: string,
  reply: UIMessage,
  afterId: string,
): Promise<string> {
  const current = await loadThreadVersioned(orgId, userId, threadId, db);
  if (!current) return "not_found";
  let messages = placeReply(current.messages, reply, afterId);
  if (
    Buffer.byteLength(JSON.stringify(messages), "utf8") >
    AI_THREAD_LIMITS.hardMaxJsonBytes
  ) {
    messages = placeReply(current.messages, shortenReply(reply), afterId);
  }
  if (
    Buffer.byteLength(JSON.stringify(messages), "utf8") >
    AI_THREAD_LIMITS.hardMaxJsonBytes
  ) {
    // Last resort: keep a marker, so the turn is not silently empty.
    const marker: UIMessage = {
      id: reply.id,
      role: "assistant",
      parts: [replyNote("tooLong")],
    };
    messages = placeReply(current.messages, marker, afterId);
  }
  return saveThread(orgId, userId, threadId, messages, current.version, db);
}
