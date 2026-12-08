import type { UIMessage } from "ai";
import { hasVisibleText } from "@/lib/visible-text";
import { AI_THREAD_LIMITS } from "./limits";
import type { MergeResult } from "./types";

type Part = UIMessage["parts"][number];
type ApprovalAnswer = { approved: boolean; reason?: string };

const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToolPart(part: unknown): part is Record<string, unknown> {
  return (
    isRecord(part) &&
    typeof part.type === "string" &&
    (part.type.startsWith("tool-") || part.type === "dynamic-tool")
  );
}

function stateOf(part: unknown): unknown {
  return isRecord(part) ? part.state : undefined;
}

function approvalOf(part: unknown): Record<string, unknown> | null {
  return isToolPart(part) && isRecord(part.approval) ? part.approval : null;
}

/** Zero-width space, joiners, word joiner, BOM, directional marks. */
const INVISIBLE = /[\u200B-\u200F\u2060\uFEFF]/g;

/** NUL cannot be stored in a PostgreSQL text column, and is never real text. */
function stripNul(text: string): string {
  return text.replaceAll("\u0000", "");
}

/**
 * Thread title: the first user text, whitespace collapsed, cut to the limit
 * by whole characters as the user sees them (an emoji is never split).
 */
export function deriveTitle(text: string): string {
  const collapsed = stripNul(text).replace(/\s+/g, " ").trim();
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(collapsed), (s) => s.segment)
    .slice(0, AI_THREAD_LIMITS.maxTitleChars)
    .join("");
}

/**
 * Drops what must not be stored: tool calls that never finished, and
 * assistant messages left with nothing to show. Streaming text is marked done.
 */
export function sanitizeForSave(messages: UIMessage[]): UIMessage[] {
  const result: UIMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      result.push(message);
      continue;
    }
    const parts = message.parts
      .filter(
        (part) =>
          !isToolPart(part) ||
          (stateOf(part) !== "input-streaming" &&
            stateOf(part) !== "input-available"),
      )
      .map((part) =>
        (part.type === "text" || part.type === "reasoning") &&
        stateOf(part) === "streaming"
          ? ({ ...part, state: "done" } as Part)
          : part,
      );
    if (parts.every((part) => part.type === "step-start")) continue;
    result.push({ ...message, parts });
  }
  return result;
}

function userTextOf(incoming: Record<string, unknown>): string | null {
  if (!Array.isArray(incoming.parts)) return null;
  let text = "";
  for (const part of incoming.parts) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string")
      text += part.text;
  }
  text = stripNul(text);
  // Spaces and invisible marks alone are an empty message; the text is kept as is.
  return hasVisibleText(text) ? text : null;
}

/** What the model is told about an approved call whose result was not saved. */
export const UNKNOWN_OUTCOME_TEXT =
  "The outcome of this call is not known. It may have been made. Look it up and ask the user before making it again.";

/**
 * An approved call still waiting for its result must never run late. It is
 * closed with an error that says the outcome is unknown, not that the user
 * said no or that nothing was done.
 */
function closeUnresolvedApprovals(message: UIMessage): UIMessage {
  const parts = message.parts.map((part) => {
    const approval = approvalOf(part);
    if (!approval || stateOf(part) !== "approval-responded") return part;
    return {
      ...part,
      state: "output-error",
      errorText: UNKNOWN_OUTCOME_TEXT,
    } as Part;
  });
  return { ...message, parts };
}

function answersOf(incoming: Record<string, unknown>) {
  const answers = new Map<string, ApprovalAnswer>();
  if (!Array.isArray(incoming.parts)) return answers;
  for (const part of incoming.parts) {
    const approval = approvalOf(part);
    if (
      !approval ||
      stateOf(part) !== "approval-responded" ||
      typeof approval.id !== "string" ||
      typeof approval.approved !== "boolean"
    )
      continue;
    answers.set(approval.id, {
      approved: approval.approved,
      ...(typeof approval.reason === "string"
        ? {
            reason: approval.reason.slice(
              0,
              AI_THREAD_LIMITS.maxApprovalReasonChars,
            ),
          }
        : {}),
    });
  }
  return answers;
}

function mergeUserMessage(
  stored: UIMessage[],
  incoming: Record<string, unknown>,
): MergeResult {
  const text = userTextOf(incoming);
  if (text === null) return { ok: false, code: "bad_message" };
  if (Array.from(text).length > AI_THREAD_LIMITS.maxUserTextChars)
    return { ok: false, code: "too_long" };
  const id = incoming.id as string;
  if (stored.some((message) => message.id === id))
    return { ok: false, code: "duplicate_id" };
  // One slot is kept free for the reply.
  if (stored.length + 2 > AI_THREAD_LIMITS.maxMessages)
    return { ok: false, code: "thread_full" };

  const last = stored.at(-1);
  if (
    last?.role === "assistant" &&
    last.parts.some((part) => approvalOf(part) && isPending(part))
  )
    return { ok: false, code: "approval_pending" };

  const base =
    last?.role === "assistant" ? closeUnresolvedApprovals(last) : last;
  return {
    ok: true,
    messages: [
      ...(base ? [...stored.slice(0, -1), base] : stored),
      { id, role: "user", parts: [{ type: "text", text }] },
    ],
  };
}

function isPending(part: unknown): boolean {
  return (
    stateOf(part) === "approval-requested" &&
    typeof approvalOf(part)?.id === "string"
  );
}

function mergeApprovalResponse(
  stored: UIMessage[],
  incoming: Record<string, unknown>,
): MergeResult {
  const last = stored.at(-1);
  if (last?.role !== "assistant" || last.id !== incoming.id)
    return { ok: false, code: "no_matching_approval" };

  const pending = last.parts.filter(isPending);
  const answers = answersOf(incoming);
  const pendingIds = new Set(
    pending.map((part) => approvalOf(part)!.id as string),
  );
  // Every stored request is answered, and nothing else is.
  if (
    pendingIds.size === 0 ||
    answers.size !== pendingIds.size ||
    [...answers.keys()].some((id) => !pendingIds.has(id))
  )
    return { ok: false, code: "no_matching_approval" };

  // Only the answer is taken from the browser; input, signature and every
  // other part stay as the server stored them.
  const parts = last.parts.map((part) => {
    if (!isPending(part)) return part;
    const approval = approvalOf(part)!;
    const answer = answers.get(approval.id as string)!;
    return {
      ...part,
      state: "approval-responded",
      approval: { ...approval, ...answer },
    } as Part;
  });
  return {
    ok: true,
    messages: [...stored.slice(0, -1), { ...last, parts }],
  };
}

/**
 * Applies one message from the browser to the stored history. The browser is
 * only trusted for the text of a new user message and the yes or no of an
 * approval the server issued; the returned list is built from stored data.
 */
export function mergeIncomingMessage(
  stored: UIMessage[],
  incoming: unknown,
): MergeResult {
  if (
    !isRecord(incoming) ||
    typeof incoming.id !== "string" ||
    !MESSAGE_ID.test(incoming.id)
  )
    return { ok: false, code: "bad_message" };
  if (incoming.role === "user") return mergeUserMessage(stored, incoming);
  if (incoming.role === "assistant")
    return mergeApprovalResponse(stored, incoming);
  return { ok: false, code: "bad_role" };
}

/**
 * Puts this turn's reply into the thread as it is now: replaces the message
 * with the same id, else inserts it right after the message it answers. Other
 * messages (from a second tab) are left as they are.
 */
export function placeReply(
  current: UIMessage[],
  reply: UIMessage,
  afterId: string,
): UIMessage[] {
  const own = current.findIndex((message) => message.id === reply.id);
  // A card waiting for an answer must stay the last message, where an
  // approval is accepted, even if another tab added messages meanwhile.
  const pending = reply.parts.some(isPending);
  if (own >= 0 && !pending)
    return current.map((m, i) => (i === own ? reply : m));
  if (own >= 0) return [...current.filter((_, i) => i !== own), reply];
  const after = current.findIndex((message) => message.id === afterId);
  if (after < 0 || pending) return [...current, reply];
  return [...current.slice(0, after + 1), reply, ...current.slice(after + 1)];
}

/**
 * A note we add to a kept reply. The text is plain English for the model; the
 * code in `providerMetadata.opentab.note` lets the chat show it translated
 * (`ai.threads.notes.<code>`).
 */
export function replyNote(code: "shortened" | "tooLong"): Part {
  return {
    type: "text",
    text:
      code === "shortened"
        ? "[Reply shortened because it was too long.]"
        : "[Reply too long to keep.]",
    providerMetadata: { opentab: { note: code } },
  };
}

/**
 * A reply over the hard limit is kept in a smaller form instead of being
 * dropped: long text is cut and finished tool results are replaced. Pending
 * approval cards are kept whole.
 */
export function shortenReply(reply: UIMessage): UIMessage {
  const limit = AI_THREAD_LIMITS.shortenedTextChars;
  let cut = false;
  const parts = reply.parts.map((part): Part => {
    if (part.type === "text" && Array.from(part.text).length > limit) {
      cut = true;
      return { ...part, text: Array.from(part.text).slice(0, limit).join("") };
    }
    if (isToolPart(part) && stateOf(part) === "output-available") {
      return { ...part, output: { truncated: true } } as Part;
    }
    return part;
  });
  if (cut) parts.push(replyNote("shortened"));
  return { ...reply, parts };
}
