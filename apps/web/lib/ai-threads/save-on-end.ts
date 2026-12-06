// Server-only: the `onEnd` callback of a chat stream that saves the thread.
import type { UIMessage } from "ai";
import { createLogger } from "@/lib/logging";
import { sanitizeForSave } from "./messages";
import { saveThread } from "./store";

const log = createLogger("ai-threads");

/**
 * Builds the callback for `toUIMessageStream({ onEnd })`. It runs for every
 * ending (finished, failed, stopped) and never throws: a failed save is
 * logged, and the reply the user already saw is not affected.
 */
export function saveOnEnd(orgId: string, userId: string, threadId: string) {
  return async ({ messages }: { messages: UIMessage[] }): Promise<void> => {
    try {
      const saved = await saveThread(
        orgId,
        userId,
        threadId,
        sanitizeForSave(messages),
      );
      if (saved !== "saved") {
        log.warn("AI chat thread not saved", { orgId, result: saved });
      }
    } catch (error) {
      log.error("AI chat thread save failed", {
        orgId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
